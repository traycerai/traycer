import type { StoreApi } from "zustand";
import { placeholderRowHeight } from "@/components/chat/chat-transcript-placeholder-height";
import { courierHidesUnloadedRow } from "@/components/courier/courier-transcript-projection";
import { whenIdle } from "@/lib/when-idle";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import type { ChatTranscriptViews } from "@/stores/chats/chat-transcript-views";
import {
  EAGER_TAIL_ROW_COUNT,
  isRowLeftOut,
  isTailHydrated,
  transcriptIndexOf,
  type TranscriptIndex,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";

/**
 * The most one row counts towards a screen. A row can draw shorter than its
 * bytes suggest, a long turn with its steps closed above all, and a row too
 * few would show as a grey one.
 */
const SCREEN_ROW_MAX_PX = 160;

/** What the background load needs of a chat. */
export interface BackgroundTranscriptSession {
  /** The chat's session with the window of the view on screen. */
  readonly store: StoreApi<ChatSessionState>;
  /** Absent on a published copy, which has one window. */
  readonly transcripts: ChatTranscriptViews | undefined;
}

/**
 * The last rows that fill one screen, oldest first. A row the Focused view
 * draws nothing for until it loads shows no placeholder either, so it neither
 * counts nor is named.
 */
export function lastScreenOrdinals(
  window: TranscriptWindow,
  screenHeightPx: number,
): readonly number[] {
  const ordinals: number[] = [];
  let height = 0;
  for (
    let ordinal = window.rowCount - 1;
    ordinal >= 0 &&
    height < screenHeightPx &&
    ordinals.length < EAGER_TAIL_ROW_COUNT;
    ordinal -= 1
  ) {
    const entry = window.skeleton[ordinal] ?? null;
    if (
      window.focused !== null &&
      (isRowLeftOut(window, ordinal) || courierHidesUnloadedRow(entry))
    )
      continue;
    ordinals.push(ordinal);
    height += Math.min(SCREEN_ROW_MAX_PX, placeholderRowHeight(entry));
  }
  return ordinals.reverse();
}

/** Whether a view has all it shows at open, so the other takes nothing from it. */
function isLoaded(window: TranscriptWindow): boolean {
  return (
    !window.invalidated && window.skeletonComplete && isTailHydrated(window)
  );
}

/**
 * Loads the last screen of the view that is not on screen (`index`), so the
 * first switch to it shows no placeholder. Call it once the view on screen has
 * drawn; it waits until that view has loaded and the thread is idle, a running
 * turn included. Only that screen is asked for: nothing reports a viewport for
 * a view nobody looks at. Returns its stop, which also lets the loaded rows go.
 */
export function loadTranscriptInBackground(
  session: BackgroundTranscriptSession,
  index: TranscriptIndex,
  screenHeightPx: number,
): () => void {
  const { store, transcripts } = session;
  if (transcripts === undefined) return () => undefined;
  let cancelIdle: (() => void) | null = null;
  let waitedFor: TranscriptWindow["spans"] | null = null;
  let held: {
    readonly epoch: number;
    readonly releases: readonly (() => void)[];
  } | null = null;

  const releaseHeld = (): void => {
    const releases = held?.releases ?? [];
    held = null;
    for (const release of releases) release();
  };
  const holdLastScreen = (): void => {
    if (!transcripts.ready(index)) return;
    const other = transcripts.storeOf(index).getState();
    const { transcriptWindow } = other;
    // One window can serve both views, and the reader's own place holds that.
    if (transcriptIndexOf(transcriptWindow) !== index) return;
    if (held?.epoch === transcriptWindow.epoch) return;
    // Another epoch numbers its rows anew.
    releaseHeld();
    held = {
      epoch: transcriptWindow.epoch,
      releases: lastScreenOrdinals(transcriptWindow, screenHeightPx).map(
        (ordinal) => other.holdTranscriptOrdinal(ordinal),
      ),
    };
  };
  const stopHolding = transcripts.subscribe(holdLastScreen);

  const openWhenIdle = (): void => {
    const { transcriptWindow } = store.getState();
    if (
      !isLoaded(transcriptWindow) ||
      transcriptIndexOf(transcriptWindow) === index
    ) {
      cancelIdle?.();
      cancelIdle = null;
      waitedFor = null;
      return;
    }
    if (waitedFor === transcriptWindow.spans) return;
    waitedFor = transcriptWindow.spans;
    cancelIdle?.();
    cancelIdle = whenIdle(() => {
      stopWatching();
      transcripts.open(index);
      holdLastScreen();
    });
  };
  const stopWatching = store.subscribe(openWhenIdle);
  openWhenIdle();

  return () => {
    stopWatching();
    stopHolding();
    cancelIdle?.();
    releaseHeld();
  };
}
