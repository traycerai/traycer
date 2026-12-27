import type { StoreApi } from "zustand";
import type { CourierExchangePeers } from "@/components/courier/courier-bot-exchanges";
import { whenIdle } from "@/lib/when-idle";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import type { ChatTranscriptViews } from "@/stores/chats/chat-transcript-views";
import { loadOlderFocusedRows } from "@/stores/chats/load-older-focused-rows";
import {
  openingScreenOrdinals,
  type ViewOpening,
} from "@/stores/chats/opening-screen";
import { heldOrdinalLookup } from "@/stores/chats/transcript-list-rows";
import {
  isOrdinalSeated,
  isTailHydrated,
  transcriptIndexOf,
  type TranscriptIndex,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";

/** How long the person and the view on screen are quiet before a load starts. */
const QUIET_MS = 2_000;

/** What the background load needs of a chat. */
export interface BackgroundTranscriptSession {
  /** The chat's session with the window of the view on screen. */
  readonly store: StoreApi<ChatSessionState>;
  /** `undefined` for a chat with one view, a published copy included. */
  readonly transcripts: ChatTranscriptViews | undefined;
  /** The task's bots and threads, whose messages Focused draws. */
  readonly exchangePeers: CourierExchangePeers;
  /**
   * What the view that is not on screen opens on. Read when its rows are asked
   * for: a list saves its last place only as it leaves the screen.
   */
  readonly readOpening: () => ViewOpening;
}

/** A background load, from its start until the chat is left. */
export interface BackgroundTranscriptLoad {
  /** The person scrolls the view on screen. */
  readonly readerScrolled: () => void;
  /** Ends the load, and lets the loaded rows go. */
  readonly stop: () => void;
}

const NO_LOAD: BackgroundTranscriptLoad = {
  readerScrolled: () => undefined,
  stop: () => undefined,
};

/**
 * Loads the screen that the view not on screen (`index`) opens on, so the first
 * switch to it shows no placeholder. Call it once the view on screen has drawn.
 * It starts when the person and that view's reads have been quiet for two
 * seconds and the thread is idle, a running turn included. Where the other view
 * has its newest row already, it only waits for that view's reads.
 *
 * While Focused is on screen, its older rows come first
 * ({@link loadOlderFocusedRows}), and always after those two seconds.
 *
 * It gives way to the person: until it is complete, a scroll, a send, a read of
 * the view on screen or leaving the chat ends its stream, whatever is on the way
 * included, and it starts anew once they are quiet. A complete one asks for no
 * more rows ({@link ChatTranscriptViews.rest}). Where that made it fall behind,
 * it catches up the same way once no turn runs.
 */
export function loadTranscriptInBackground(
  session: BackgroundTranscriptSession,
  index: TranscriptIndex,
  screenHeightPx: number,
): BackgroundTranscriptLoad {
  const { store, transcripts } = session;
  if (transcripts === undefined) return NO_LOAD;
  // `null` until the chat has been quiet for long enough.
  let load: LoadUnderWay | null = null;
  let quiet: number | null = null;
  let readsOlderRows = index === "detailed";
  const startScreen = (): void => {
    load = null;
    // One that has had its screen, and lost it since, follows no running turn.
    if (
      transcripts.ready(index) ||
      store.getState().activeTurn === null ||
      !transcripts.resting(index)
    )
      load = startLoad({ ...session, transcripts }, index, screenHeightPx);
  };
  const startOlderRows = (): void => {
    const olderRows = loadOlderFocusedRows(store, () => {
      readsOlderRows = false;
      startScreen();
    });
    load = {
      isOpen: () => true,
      isComplete: () => false,
      stop: olderRows.stop,
    };
    olderRows.start();
  };
  const waitForQuiet = (): void => {
    if (quiet !== null) window.clearTimeout(quiet);
    quiet = window.setTimeout(() => {
      quiet = null;
      if (!readsOlderRows) startScreen();
      else if (store.getState().transcriptReadsSettled) startOlderRows();
      else waitForQuiet();
    }, QUIET_MS);
  };
  const startAnew = (): void => {
    load?.stop();
    load = null;
    waitForQuiet();
  };
  const giveWay = (): void => {
    if (load?.isComplete() !== true) startAnew();
  };
  const catchUp = (): void => {
    if (store.getState().activeTurn !== null) return;
    if (load === null) {
      if (quiet === null) waitForQuiet();
      return;
    }
    if (load.isComplete() && transcripts.behind(index)) startAnew();
  };
  if (readsOlderRows || !transcripts.ready(index)) waitForQuiet();
  else startScreen();
  const stopViews = transcripts.subscribe(catchUp);
  const stopWatching = store.subscribe((state, previous) => {
    const readsAgain =
      previous.transcriptReadsSettled && !state.transcriptReadsSettled;
    // Before it opens, the load of a loaded view waits for those by itself.
    const inTheWay =
      load === null || load.isOpen() || !transcripts.ready(index);
    if ((readsAgain && inTheWay) || sentSince(previous, state)) giveWay();
    if (previous.activeTurn !== null) catchUp();
  });
  return {
    readerScrolled: giveWay,
    stop: () => {
      stopViews();
      stopWatching();
      if (quiet !== null) window.clearTimeout(quiet);
      load?.stop();
    },
  };
}

/** Whether the person sent a message, into the queue or as an edit included. */
function sentSince(
  previous: ChatSessionState,
  state: ChatSessionState,
): boolean {
  const before = previous.pendingActions;
  return (
    state.pendingActions !== before &&
    Object.values(state.pendingActions).some(
      ({ action, clientActionId }) =>
        (action === "send" || action === "editUserMessage") &&
        !Object.hasOwn(before, clientActionId),
    )
  );
}

/** Those of `ordinals` that need a read, or that one has seated. */
export function withoutDrawnRows(
  window: TranscriptWindow,
  ordinals: readonly number[],
): readonly number[] {
  const isDrawnFromHeld = heldOrdinalLookup(window);
  return ordinals.filter(
    (ordinal) => isOrdinalSeated(window, ordinal) || !isDrawnFromHeld(ordinal),
  );
}

interface LoadUnderWay {
  readonly isOpen: () => boolean;
  readonly isComplete: () => boolean;
  readonly stop: () => void;
}

function startLoad(
  session: BackgroundTranscriptSession & {
    readonly transcripts: ChatTranscriptViews;
  },
  index: TranscriptIndex,
  screenHeightPx: number,
): LoadUnderWay {
  const { store, transcripts, exchangePeers, readOpening } = session;
  let cancelIdle: (() => void) | null = null;
  let waitedFor: TranscriptWindow["spans"] | null = null;
  let endStream: (() => void) | null = null;
  // What numbered the held rows: a snapshot can add rows without a new epoch.
  let heldEpoch: number | null = null;
  let heldRowCount = 0;
  let held: readonly number[] = [];
  let release: (() => void) | null = null;
  let complete = false;

  const releaseHeld = (): void => {
    const due = release;
    release = null;
    due?.();
  };
  const warmRows = (other: ChatSessionState) =>
    other.warmTranscriptOrdinals(held);
  const holdOpeningScreen = (): void => {
    if (transcripts.behind(index)) return;
    const ready = transcripts.ready(index);
    const other = transcripts.storeOf(index).getState();
    const { transcriptWindow } = other;
    // Held before its newest row is there, that row and the screen are one read.
    if (!ready && transcriptWindow.rowCount === 0) return;
    // An index still arriving does not say which rows draw nothing.
    if (transcriptWindow.invalidated || !transcriptWindow.skeletonComplete)
      return;
    // One window can serve both views, and the reader's own place holds that.
    if (transcriptIndexOf(transcriptWindow) !== index) return;
    const { epoch, rowCount } = transcriptWindow;
    const grown = heldEpoch === epoch && heldRowCount !== rowCount;
    if (heldEpoch !== epoch || grown) {
      // Before the holds change: each one writes to the store this listens to.
      heldEpoch = epoch;
      heldRowCount = rowCount;
      held =
        openingScreenOrdinals({
          window: transcriptWindow,
          index,
          opening: readOpening(),
          screenHeightPx,
          exchangePeers,
        }) ?? [];
      // Each row a running turn grows by would bring that turn along again.
      if (grown) held = withoutDrawnRows(transcriptWindow, held);
      // The rows held until now are other ones, or not the last ones any more.
      const prior = release;
      release = warmRows(other);
      prior?.();
    }
    if (complete || !ready) return;
    if (!held.every((ordinal) => isOrdinalSeated(transcriptWindow, ordinal)))
      return;
    complete = true;
    transcripts.rest(index);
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
      // Another store holds nothing yet, also at the epoch of the last one.
      heldEpoch = null;
      releaseHeld();
      stopFollowing = other.subscribe(holdOpeningScreen);
    }
    holdOpeningScreen();
  };
  let stopViews = (): void => undefined;

  const openWhenIdle = (): void => {
    const { transcriptWindow, transcriptReadsSettled } = store.getState();
    if (
      !transcriptReadsSettled ||
      transcriptWindow.invalidated ||
      !transcriptWindow.skeletonComplete ||
      !isTailHydrated(transcriptWindow) ||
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
      endStream = transcripts.openBehind(index);
      stopViews = transcripts.subscribe(followOther);
      followOther();
    });
  };
  const stopWatching = store.subscribe(openWhenIdle);
  openWhenIdle();

  return {
    isOpen: () => endStream !== null,
    isComplete: () => complete,
    stop: () => {
      stopWatching();
      cancelIdle?.();
      stopViews();
      stopFollowing();
      releaseHeld();
      if (!complete) endStream?.();
      endStream = null;
    },
  };
}
