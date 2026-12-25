import { vi } from "vitest";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import {
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";

/** A chat with its two views, for the suites of the background load. */

type Index = "detailed" | "focused";

export const SCREEN_PX = 320;

export const idle = new Map<number, IdleRequestCallback>();
let idleIds = 0;
const handles: ChatSessionStoreHandle[] = [];

/** Before each case: fake timers, and an idle queue the case runs. */
export function installIdleQueue(): void {
  vi.useFakeTimers();
  idle.clear();
  vi.stubGlobal("requestIdleCallback", (run: IdleRequestCallback) => {
    idleIds += 1;
    idle.set(idleIds, run);
    return idleIds;
  });
  vi.stubGlobal("cancelIdleCallback", (id: number) => {
    idle.delete(id);
  });
}

/** After each case. */
export function removeIdleQueue(): void {
  for (const handle of handles.splice(0)) handle.dispose();
  vi.unstubAllGlobals();
  vi.useRealTimers();
}

/** Lets every timer fire and the thread go idle. */
export function settle(): void {
  vi.advanceTimersByTime(10_000);
  const due = [...idle.values()];
  idle.clear();
  for (const run of due) {
    run({ didTimeout: false, timeRemaining: () => 50 });
  }
}

function chatStore(): ChatSessionStoreHandle {
  const handle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    epicId: "epic-1",
    chatId: "chat-1",
    hostId: "host-A",
    userId: null,
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: () => ({
      sendAction: () => undefined,
      sameTurnSteeringProtocolSupported: () => true,
      draftBlobBridgeSupported: () => true,
      requestTranscriptRange: () => undefined,
      requestResnapshot: () => undefined,
      heldRecordsLine: () => null,
      close: () => undefined,
    }),
  });
  handles.push(handle);
  return handle;
}

/** A window of `rowCount` rows, holding the rows from `heldFrom` on. */
export function windowFrom(input: {
  readonly rowCount: number;
  readonly heldFrom: number;
  readonly byteLength: number;
}): TranscriptWindow {
  const ids = Array.from({ length: input.rowCount }, (_, at) => `row-${at}`);
  const skeleton: RowSkeletonEntry[] = ids.map((id) => ({
    ...skeletonEntry(id),
    byteLength: input.byteLength,
  }));
  return windowOf({
    rowCount: input.rowCount,
    spans:
      input.heldFrom < input.rowCount
        ? [span(input.heldFrom, ids.slice(input.heldFrom))]
        : [],
    skeleton,
    skeletonComplete: true,
    invalidated: false,
  });
}

/** Big enough that every row counts the most a row can. */
export const TALL_ROW_BYTES = 100_000;

export const COMPLETE = windowFrom({
  rowCount: 4,
  heldFrom: 0,
  byteLength: TALL_ROW_BYTES,
});

export function focused(window: TranscriptWindow): TranscriptWindow {
  return { ...window, focused: { ruleVersion: 1 } };
}

/**
 * A chat showing `onScreen`, with the view `index` behind it in its own
 * session, or `"one-session"` when the host serves that view from the same one.
 */
export function chat(input: {
  readonly onScreen: TranscriptWindow;
  readonly index: Index;
  readonly behind: TranscriptWindow | "one-session";
}) {
  const screenStore = chatStore().store;
  const behindStore =
    input.behind === "one-session" ? screenStore : chatStore().store;
  const releases: (() => void)[] = [];
  // Writes to the store, as the real hold does, so that store's listeners run
  // while the row is still being held.
  const writeHeld = (next: (held: readonly number[]) => number[]): void => {
    behindStore.setState((state) => ({
      heldReadOrdinals: next(state.heldReadOrdinals),
    }));
  };
  const hold = vi.fn((ordinal: number) => {
    writeHeld((held) => [...held, ordinal]);
    const release = vi.fn(() => {
      writeHeld((held) => held.filter((at) => at !== ordinal));
    });
    releases.push(release);
    return release;
  });
  if (input.behind !== "one-session") {
    behindStore.setState({ transcriptWindow: input.behind });
  }
  screenStore.setState({ transcriptWindow: input.onScreen });
  behindStore.setState({ holdTranscriptOrdinal: hold });
  const listeners = new Set<() => void>();
  let behindReady = false;
  const open = vi.fn((_index: Index) => undefined);
  const transcripts = {
    storeOf: (index: Index) =>
      index === input.index ? behindStore : screenStore,
    open,
    ready: (index: Index) => index !== input.index || behindReady,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return {
    screenStore,
    behindStore,
    transcripts,
    open,
    hold,
    releases,
    becomeReady: () => {
      behindReady = true;
      for (const listener of listeners) listener();
    },
  };
}

/** Focused on screen, showing `window`, with Detailed behind it. */
export function background(window: TranscriptWindow) {
  return chat({ onScreen: window, index: "detailed", behind: COMPLETE });
}
