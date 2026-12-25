import type { TranscriptRowLocator } from "@traycer/protocol/persistence/chat-transcript/locate-row";
import {
  coldJumpOrdinal,
  hostLocatorForJumpTarget,
  resolveRequestJumpTarget,
  skeletonOrdinalOf,
} from "@/components/epic-canvas/renderers/chat-tile-jump-logic";
import type {
  ChatSessionState,
  ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import type { ChatTranscriptJumpTarget } from "@/stores/chats/chat-transcript-jump-store";
import {
  isOrdinalSeated,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import type { Readable } from "./directory/plane";
import type { ChatLine } from "./sessions";

// The host has thirty seconds to answer a range, and an answer overtaken by a
// live change is asked for once more.
const rowTimeoutMs = 60_000;
const earlierRows = 24;

/** The oldest row loaded without a hole between it and the newest one. */
export function firstLoadedOrdinal(window: TranscriptWindow): number {
  let first = window.rowCount;
  const spans = [...window.spans].sort((a, b) => b.fromOrdinal - a.fromOrdinal);
  for (const span of spans) {
    if (span.fromOrdinal + span.rowIds.length < first) break;
    first = Math.min(first, span.fromOrdinal);
  }
  return first;
}

/** Resolves with `read`'s first non-null answer, or null when time runs out. */
export function until<T>(
  handle: ChatSessionStoreHandle,
  read: (state: ChatSessionState) => T | null,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<T | null> {
  return new Promise((resolve) => {
    const settle = (value: T | null) => {
      clearTimeout(timer);
      stop();
      signal.removeEventListener("abort", abandon);
      resolve(value);
    };
    const abandon = () => settle(null);
    const look = (state: ChatSessionState) => {
      const value = read(state);
      if (value !== null) settle(value);
    };
    const timer = setTimeout(abandon, timeoutMs);
    const stop = handle.store.subscribe(look);
    signal.addEventListener("abort", abandon);
    if (signal.aborted) abandon();
    else look(handle.store.getState());
  });
}

export type EarlierState = "loading" | "failed" | null;

export interface RowReader {
  /** How the last read of older rows went. */
  readonly earlier: Readable<EarlierState>;
  loadEarlier(): Promise<void>;
  loadThrough(rowOrMessageId: string): Promise<boolean>;
  locate(target: ChatTranscriptJumpTarget): Promise<string | null>;
  close(): void;
}

export function createRowReader(
  handle: ChatSessionStoreHandle,
  line: ChatLine,
): RowReader {
  const lifetime = new AbortController();
  // The row last asked for stays loaded until the next one replaces it, so it
  // cannot be evicted while the list is still on its way there.
  let release: (() => void) | null = null;

  function load(ordinal: number): Promise<string | null> {
    const next = handle.store.getState().holdTranscriptOrdinal(ordinal);
    release?.();
    release = next;
    return seated(ordinal, ordinal + 1);
  }

  /** The id of row `from` once `[from, to)` is loaded, or null out of time. */
  function seated(from: number, to: number): Promise<string | null> {
    return until(
      handle,
      ({ transcriptWindow: window }) => {
        for (let ordinal = from; ordinal < to; ordinal++)
          if (!isOrdinalSeated(window, ordinal)) return null;
        return window.skeleton[from]?.rowId ?? null;
      },
      lifetime.signal,
      rowTimeoutMs,
    );
  }

  async function ask(target: TranscriptRowLocator): Promise<number | null> {
    // A transcript rebuilt while the host answered renumbers its rows.
    for (let attempt = 0; attempt < 3; attempt++) {
      const answer = await line.locateRow(handle.epicId, handle.chatId, target);
      if (!answer.found || lifetime.signal.aborted) return null;
      const { epoch } = handle.store.getState().transcriptWindow;
      if (answer.epoch === epoch) return answer.ordinal;
    }
    return null;
  }

  function settledRequestBlock(requestId: string): string | null {
    const state = handle.store.getState();
    const blocks = [
      ...state.messages.flatMap((message) =>
        message.role === "assistant" ? message.blocks : [],
      ),
      ...(state.liveAssistantMessage?.blocks ?? []),
    ];
    const block = blocks.find(
      (item) => "request" in item && item.request?.requestId === requestId,
    );
    return block?.blockId ?? null;
  }

  async function ordinalOf(
    wanted: ChatTranscriptJumpTarget,
  ): Promise<number | null> {
    const state = handle.store.getState();
    const window = state.transcriptWindow;
    if (wanted.kind === "end") return window.rowCount - 1;
    const target =
      wanted.kind === "request"
        ? resolveRequestJumpTarget(
            [],
            wanted,
            state.pendingRequests.find(({ id }) => id === wanted.requestId)
              ?.blockId ?? settledRequestBlock(wanted.requestId),
          )
        : wanted;
    const known = coldJumpOrdinal(window, target, null);
    if (known !== null) return known;
    const locator = hostLocatorForJumpTarget({
      target,
      transcriptWindow: window,
      messages: [],
      pendingInterviewBlockId: null,
    });
    return locator === null ? null : ask(locator);
  }

  async function loaded(): Promise<boolean> {
    const ready = await until(
      handle,
      (state) => (state.snapshotLoaded ? true : null),
      lifetime.signal,
      rowTimeoutMs,
    );
    return ready === true;
  }

  let earlier: EarlierState = null;
  const earlierListeners = new Set<() => void>();
  function showEarlier(next: EarlierState): void {
    earlier = next;
    for (const listener of [...earlierListeners]) listener();
  }

  async function readEarlier(): Promise<boolean> {
    const { transcriptWindow } = handle.store.getState();
    const first = firstLoadedOrdinal(transcriptWindow);
    if (first === 0) return true;
    // Asking for the page as if it were on screen reads it in one answer.
    // The list reports the rows it shows again as soon as they change.
    const from = Math.max(0, first - earlierRows);
    handle.store
      .getState()
      .reportVisibleTranscriptRange({ fromOrdinal: from, toOrdinal: first });
    return (await seated(from, first)) !== null;
  }

  return {
    earlier: {
      get: () => earlier,
      subscribe(listener) {
        const entry = () => listener();
        earlierListeners.add(entry);
        return () => void earlierListeners.delete(entry);
      },
    },
    async loadEarlier() {
      if (earlier === "loading") return;
      showEarlier("loading");
      showEarlier((await readEarlier()) ? null : "failed");
    },
    async loadThrough(id) {
      if (!(await loaded())) return false;
      const { transcriptWindow } = handle.store.getState();
      const ordinal =
        skeletonOrdinalOf(transcriptWindow, id) ??
        (await ask({ kind: "message", messageId: id }));
      return ordinal !== null && (await load(ordinal)) !== null;
    },
    async locate(target) {
      if (!(await loaded())) return null;
      const ordinal = await ordinalOf(target);
      return ordinal === null || ordinal < 0 ? null : load(ordinal);
    },
    close() {
      lifetime.abort();
      earlierListeners.clear();
      release?.();
      release = null;
    },
  };
}
