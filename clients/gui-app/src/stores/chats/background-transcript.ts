import type { StoreApi } from "zustand";
import { placeholderRowHeight } from "@/components/chat/chat-transcript-placeholder-height";
import type { CourierExchangePeers } from "@/components/courier/courier-bot-exchanges";
import {
  courierHidesUnloadedRow,
  focusedIndexLeavesOut,
} from "@/components/courier/courier-transcript-projection";
import { whenIdle } from "@/lib/when-idle";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import type { ChatTranscriptViews } from "@/stores/chats/chat-transcript-views";
import {
  EAGER_TAIL_ROW_COUNT,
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
  /** `undefined` for a chat with one view, a published copy included. */
  readonly transcripts: ChatTranscriptViews | undefined;
  /** The task's bots and threads, whose messages Focused draws. */
  readonly exchangePeers: CourierExchangePeers;
}

/**
 * The last rows that fill one screen, oldest first. A row the Focused view
 * draws nothing for until it loads shows no placeholder either, so it neither
 * counts nor is named.
 */
export function lastScreenOrdinals(
  window: TranscriptWindow,
  screenHeightPx: number,
  exchangePeers: CourierExchangePeers,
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
      entry !== null &&
      (focusedIndexLeavesOut(entry, exchangePeers) ||
        courierHidesUnloadedRow(entry))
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
  const { store, transcripts, exchangePeers } = session;
  if (transcripts === undefined) return () => undefined;
  let cancelIdle: (() => void) | null = null;
  let waitedFor: TranscriptWindow["spans"] | null = null;
  let heldEpoch: number | null = null;
  let releases: readonly (() => void)[] = [];

  const releaseHeld = (): void => {
    const due = releases;
    releases = [];
    for (const release of due) release();
  };
  const holdLastScreen = (): void => {
    if (!transcripts.ready(index)) return;
    const other = transcripts.storeOf(index).getState();
    const { transcriptWindow } = other;
    // An index still arriving does not say which rows draw nothing.
    if (!isLoaded(transcriptWindow)) return;
    // One window can serve both views, and the reader's own place holds that.
    if (transcriptIndexOf(transcriptWindow) !== index) return;
    if (heldEpoch === transcriptWindow.epoch) return;
    // Before the holds change: each one writes to the store this listens to.
    heldEpoch = transcriptWindow.epoch;
    // Another epoch numbers its rows anew.
    releaseHeld();
    releases = lastScreenOrdinals(
      transcriptWindow,
      screenHeightPx,
      exchangePeers,
    ).map((ordinal) => other.holdTranscriptOrdinal(ordinal));
  };
  // `transcripts` tells when another store serves the view, and only that store
  // tells when its index is complete or its epoch changes.
  let followed: StoreApi<ChatSessionState> | null = null;
  let stopFollowing = (): void => undefined;
  const followOther = (): void => {
    const other = transcripts.storeOf(index);
    if (other !== followed) {
      stopFollowing();
      followed = other;
      stopFollowing = other.subscribe(holdLastScreen);
    }
    holdLastScreen();
  };
  let stopViews = (): void => undefined;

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
      stopViews = transcripts.subscribe(followOther);
      followOther();
    });
  };
  const stopWatching = store.subscribe(openWhenIdle);
  openWhenIdle();

  return () => {
    stopWatching();
    cancelIdle?.();
    stopViews();
    stopFollowing();
    releaseHeld();
  };
}
