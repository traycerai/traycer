import { drainingPromptsForWindow } from "./chat-send-state";
import type { StoreApi } from "zustand/vanilla";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { NO_TRANSCRIPT_BASELINE } from "@/stores/chats/chat-announcements";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import {
  emptyTranscriptWindow,
  isTailHydrated,
  transcriptIndexOf,
  type TranscriptIndex,
} from "@/stores/chats/transcript-window";

/**
 * The two transcript windows of one chat: the session's own, and the one opened
 * beside it for the view the session's stream does not serve. The Focused view
 * and the Detailed view then each count in their own index, hold their own
 * bodies and keep their own reading place, and a switch between them draws rows
 * that are already here.
 *
 * Everything but the transcript belongs to the session, whichever view is on
 * screen: the queue, the approvals, the run, the sends.
 */
export interface ChatTranscriptViews {
  /**
   * The chat's session with the transcript window of that view. It IS the
   * session's store while one window serves both views.
   */
  storeOf(index: TranscriptIndex): StoreApi<ChatSessionState>;
  /**
   * Starts the stream of a view that has no window of its own yet, or one that
   * closed for good. Calling it again while the stream lives does nothing. For
   * a view the person asked for.
   */
  open(index: TranscriptIndex): void;
  /**
   * The same for a view whose answer is overdue: the rows its window still lacks
   * are asked for once more as well.
   */
  openAgain(index: TranscriptIndex): void;
  /**
   * The same for the view nobody asked for yet. Returns what ends that stream
   * again: its answers on the way are dropped, and it stays ended until either
   * of the two is called. It does nothing while that is the view the person
   * last asked for.
   */
  openBehind(index: TranscriptIndex): () => void;
  /**
   * The same for rows that are needed of a view whether or not it is on screen.
   * Until the returned release nothing ends its stream and it does not rest.
   * After the last release it does what was asked of it meanwhile, or what it
   * did before: a view nobody else opened has its stream ended.
   */
  openHeld(index: TranscriptIndex): () => void;
  /**
   * That view has the screen it opens on, so from here on it asks for no rows
   * until it is opened again. It follows the chat for as long as that takes no
   * read. Its stream ends when a new row comes without its body, which in a
   * long turn is the whole turn. It does nothing for the view the person last
   * asked for, nor for the session's own window: the chat's queue and its run
   * wait there for the newest row.
   */
  rest(index: TranscriptIndex): void;
  /** Whether `rest` holds for that view, also once its stream has ended. */
  resting(index: TranscriptIndex): boolean;
  /**
   * Whether that view can be drawn: its snapshot is in and its newest row is
   * loaded, or the session's one window serves it because the host has no
   * Focused index of this chat. Never while it is `behind`.
   */
  ready(index: TranscriptIndex): boolean;
  /**
   * Whether that view's stream was ended behind the other view and its next
   * snapshot is not in. It has missed what came since, so the rows it still
   * holds say nothing about what it will show.
   */
  behind(index: TranscriptIndex): boolean;
  /**
   * Whether that view has no window with a snapshot of its own and, as things
   * stand, no stream can bring one: none can be opened, or the open one gets no
   * answer. Never for the view the session's own stream serves.
   */
  outOfReach(index: TranscriptIndex): boolean;
  /** Runs when an answer of `storeOf`, `ready`, `behind` or `outOfReach` changes. */
  subscribe(listener: () => void): () => void;
}

/** The window beside the session's: a store that reads only the transcript. */
export interface TranscriptWindowStore {
  readonly store: StoreApi<ChatSessionState>;
  readonly acceptMessage: ChatStreamCallbacks["onMessageAccepted"];
  /** Ends its stream and keeps its rows. */
  readonly closeStream: () => void;
  /** Whether it asks for no rows, whatever its transcript lacks. */
  readonly setReadsResting: (resting: boolean) => void;
  /** Whether any surface shows the chat, for how often its stream is folded. */
  readonly setVisible: (visible: boolean) => void;
  readonly dispose: () => void;
}

export interface OwnedChatTranscriptViews {
  readonly revoke: () => void;
  readonly views: ChatTranscriptViews;
  /**
   * Seats an accepted message in the window beside the session's before the
   * session drops its copy of the send, so no view draws a moment without it.
   */
  readonly acceptMessage: ChatStreamCallbacks["onMessageAccepted"];
  readonly setVisible: (visible: boolean) => void;
  readonly dispose: () => void;
}

interface OpenedWindow {
  readonly index: TranscriptIndex;
  readonly window: TranscriptWindowStore;
  readonly unsubscribe: () => void;
}

type TranscriptSlice = Pick<
  ChatSessionState,
  | "transcriptHydrationSequence"
  | "transcriptRowContext"
  | "messages"
  | "events"
  | "transcriptWindow"
  | "transcriptDerived"
  | "coldRewrittenMessageIds"
  | "heldJumpOrdinals"
  | "findReadOrdinal"
  | "heldReadOrdinals"
  | "readerHeldOrdinals"
  | "liveAssistantMessage"
  | "holdJumpTranscriptOrdinal"
  | "requestFindReadOrdinal"
  | "requestPassiveFollowBodyProof"
  | "completePassiveFollowBodyProof"
  | "holdTranscriptOrdinal"
  | "holdTranscriptOrdinals"
  | "holdReaderTranscriptOrdinal"
  | "reportVisibleTranscriptRange"
  | "askAgainForMissingRows"
  | "watchCheckingPosts"
  | "readOlderFocusedRows"
  | "transcriptReadsSettled"
>;

/** What belongs to a window, and so changes with the view on screen. */
function transcriptSliceOf(state: ChatSessionState): TranscriptSlice {
  return {
    transcriptHydrationSequence: state.transcriptHydrationSequence,
    transcriptRowContext: state.transcriptRowContext,
    messages: state.messages,
    events: state.events,
    transcriptWindow: state.transcriptWindow,
    transcriptDerived: state.transcriptDerived,
    coldRewrittenMessageIds: state.coldRewrittenMessageIds,
    heldJumpOrdinals: state.heldJumpOrdinals,
    findReadOrdinal: state.findReadOrdinal,
    heldReadOrdinals: state.heldReadOrdinals,
    readerHeldOrdinals: state.readerHeldOrdinals,
    liveAssistantMessage: state.liveAssistantMessage,
    holdJumpTranscriptOrdinal: state.holdJumpTranscriptOrdinal,
    requestFindReadOrdinal: state.requestFindReadOrdinal,
    requestPassiveFollowBodyProof: state.requestPassiveFollowBodyProof,
    completePassiveFollowBodyProof: state.completePassiveFollowBodyProof,
    holdTranscriptOrdinal: state.holdTranscriptOrdinal,
    holdTranscriptOrdinals: state.holdTranscriptOrdinals,
    holdReaderTranscriptOrdinal: state.holdReaderTranscriptOrdinal,
    reportVisibleTranscriptRange: state.reportVisibleTranscriptRange,
    askAgainForMissingRows: state.askAgainForMissingRows,
    watchCheckingPosts: state.watchCheckingPosts,
    readOlderFocusedRows: state.readOlderFocusedRows,
    transcriptReadsSettled: state.transcriptReadsSettled,
  };
}

const nothingToRelease = (): void => undefined;

/** A view whose window is not open: nothing loaded, and nothing to ask of it. */
function unopenedSliceOf(session: ChatSessionState): TranscriptSlice {
  return {
    ...transcriptSliceOf(session),
    transcriptRowContext: {},
    messages: [],
    events: [],
    transcriptWindow: emptyTranscriptWindow(),
    transcriptDerived: null,
    coldRewrittenMessageIds: new Set(),
    heldJumpOrdinals: [],
    findReadOrdinal: null,
    heldReadOrdinals: [],
    readerHeldOrdinals: [],
    liveAssistantMessage: null,
    holdJumpTranscriptOrdinal: () => nothingToRelease,
    requestFindReadOrdinal: nothingToRelease,
    requestPassiveFollowBodyProof: nothingToRelease,
    completePassiveFollowBodyProof: nothingToRelease,
    holdTranscriptOrdinal: () => nothingToRelease,
    holdTranscriptOrdinals: () => nothingToRelease,
    holdReaderTranscriptOrdinal: () => nothingToRelease,
    reportVisibleTranscriptRange: nothingToRelease,
    askAgainForMissingRows: nothingToRelease,
    watchCheckingPosts: () => nothingToRelease,
    readOlderFocusedRows: () => "done",
    transcriptReadsSettled: false,
  };
}

function sessionWithWindow(
  session: ChatSessionState,
  window: ChatSessionState | null,
): ChatSessionState {
  if (window === null) {
    return {
      ...session,
      ...unopenedSliceOf(session),
      snapshotLoaded: false,
      transcriptBaselineEpoch: NO_TRANSCRIPT_BASELINE,
    };
  }
  return {
    ...session,
    ...transcriptSliceOf(window),
    snapshotLoaded: session.snapshotLoaded && window.snapshotLoaded,
    // `connectionEpoch` stays the session's, which its access and its actions
    // are dated by. The window counts connections of its own, so only whether
    // its transcript is the current one crosses over.
    transcriptBaselineEpoch:
      window.transcriptBaselineEpoch === window.connectionEpoch
        ? session.connectionEpoch
        : NO_TRANSCRIPT_BASELINE,
  };
}

interface TranscriptViewStore {
  readonly store: StoreApi<ChatSessionState>;
  /** Tells this store's readers what the two stores behind it moved to. */
  readonly publish: () => void;
}

function createTranscriptViewStore(
  session: StoreApi<ChatSessionState>,
  readWindow: () => ChatSessionState | null,
): TranscriptViewStore {
  const listeners = new Set<
    (state: ChatSessionState, previous: ChatSessionState) => void
  >();
  let fromSession = session.getState();
  let fromWindow = readWindow();
  let state = sessionWithWindow(fromSession, fromWindow);
  const initial = state;
  let published = state;
  const getState = (): ChatSessionState => {
    const nextSession = session.getState();
    const nextWindow = readWindow();
    if (nextSession !== fromSession || nextWindow !== fromWindow) {
      const next = sessionWithWindow(nextSession, nextWindow);
      state =
        nextWindow?.transcriptWindow.turns && !next.fatalClose
          ? {
              ...next,
              ...drainingPromptsForWindow(
                state,
                next,
                nextSession,
                fromSession,
              ),
            }
          : next;
      fromSession = nextSession;
      fromWindow = nextWindow;
    }
    return state;
  };
  return {
    store: {
      getState,
      getInitialState: () => initial,
      setState: session.setState,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    publish: () => {
      const next = getState();
      if (next === published) return;
      const previous = published;
      published = next;
      for (const listener of [...listeners]) listener(next, previous);
    },
  };
}

function lacksNewestRow({ transcriptWindow }: ChatSessionState): boolean {
  return transcriptWindow.invalidated || !isTailHydrated(transcriptWindow);
}

function drawable(state: ChatSessionState): boolean {
  return state.snapshotLoaded && isTailHydrated(state.transcriptWindow);
}

export function createChatTranscriptViews(input: {
  readonly session: StoreApi<ChatSessionState>;
  /** The index the session's own stream asks for. */
  readonly opensIn: TranscriptIndex;
  /** Whether the session's connection can be asked for the Focused index. */
  readonly focusedIndexSupported: () => boolean;
  /** Builds the window beside the session's. Throws when its stream cannot be. */
  readonly openWindow: (index: TranscriptIndex) => TranscriptWindowStore;
  readonly onOpenFailed: (cause: unknown) => void;
}): OwnedChatTranscriptViews {
  const { session } = input;
  const listeners = new Set<() => void>();
  const asked = new Set<TranscriptIndex>();
  let opened: OpenedWindow | null = null;
  // Whether the host was asked for the Focused index and has none of this chat,
  // so that one window serves both views. A session that asks for it itself is
  // answered by its own snapshot, and no second stream asks again.
  let focusedRefused = input.opensIn === "focused";
  // Whether the Focused window beside a full one has been drawable once. Until
  // then the full one serves the Focused view; from then on that window does
  // for as long as it lives, even if its host goes over to the full index.
  let focusedServes = false;
  // The connection a window was last opened on, so one that cannot be built is
  // tried once per connection.
  let triedOn: number | null = null;
  // The same for a stream that closed for good beside a session that is open.
  let restartedOn: number | null = null;
  // Whether that reopening is still to come.
  let restartDue = false;
  // The view the person last asked for, which no background load may end.
  let askedByPerson: TranscriptIndex | null = null;
  // The releases of the holds that keep a view's stream open.
  const holds: Record<TranscriptIndex, Set<() => void>> = {
    detailed: new Set(),
    focused: new Set(),
  };
  // What a view's stream does while neither the person nor a hold needs it.
  const unneeded: Record<TranscriptIndex, "ends" | "follows" | "rests"> = {
    detailed: "ends",
    focused: "ends",
  };
  // The window's stream after it was ended, to give way to the person or since
  // the resting window would have had to read: "ended", then "returning" until
  // a new snapshot has caught its rows up.
  let gaveWay: "ended" | "returning" | null = null;
  // Whether the window has the screen it opens on and asks for no more rows.
  let windowRests = false;
  let visible = true;
  let disposed = false;

  const windowState = (index: TranscriptIndex): ChatSessionState | null =>
    opened?.index === index ? opened.window.store.getState() : null;
  const composed: Record<TranscriptIndex, TranscriptViewStore> = {
    detailed: createTranscriptViewStore(session, () => windowState("detailed")),
    focused: createTranscriptViewStore(session, () => windowState("focused")),
  };

  const sessionIndex = (): TranscriptIndex =>
    transcriptIndexOf(session.getState().transcriptWindow);
  const focusedCanOpen = (): boolean =>
    !focusedRefused && input.focusedIndexSupported();

  const storeOf = (index: TranscriptIndex): StoreApi<ChatSessionState> => {
    // A window that serves a view keeps it, whatever becomes of the session's:
    // the person is reading there.
    if (opened?.index === "detailed" && index === "detailed") {
      return composed.detailed.store;
    }
    if (focusedServes && index === "focused") return composed.focused.store;
    // Focused can always be drawn from the full index. The reverse cannot: a
    // Focused window has neither the rows nor the bodies Detailed draws.
    if (index === "focused" || sessionIndex() === "detailed") return session;
    return composed.detailed.store;
  };
  const behind = (index: TranscriptIndex): boolean =>
    opened?.index === index && gaveWay !== null;
  const ready = (index: TranscriptIndex): boolean => {
    // The full index serves Focused too, for good once no window can.
    if (
      index === "focused" &&
      sessionIndex() === "detailed" &&
      !focusedServes
    ) {
      return session.getState().snapshotLoaded && !focusedCanOpen();
    }
    if (behind(index)) return false;
    return drawable(storeOf(index).getState());
  };
  const outOfReach = (index: TranscriptIndex): boolean => {
    if (index === sessionIndex()) return false;
    const beside = windowState(index);
    if (beside?.snapshotLoaded === true) return false;
    const { connectionStatus, connectionEpoch } = session.getState();
    // No window opens, or gets an answer, beside a session that is not open.
    if (connectionStatus !== "open") return true;
    if (beside !== null) {
      return (
        beside.connectionStatus === "closed" &&
        restartedOn === connectionEpoch &&
        !restartDue
      );
    }
    // Its stream could not be built. A window that is not needed, as one serves
    // both views, is not that.
    return (
      (index === "detailed" || focusedCanOpen()) && triedOn === connectionEpoch
    );
  };

  const answers = (): readonly [
    StoreApi<ChatSessionState>,
    StoreApi<ChatSessionState>,
    boolean,
    boolean,
    boolean,
    boolean,
    boolean,
    boolean,
  ] => [
    storeOf("detailed"),
    storeOf("focused"),
    ready("detailed"),
    ready("focused"),
    behind("detailed"),
    behind("focused"),
    outOfReach("detailed"),
    outOfReach("focused"),
  ];
  let told = answers();
  const tell = (): void => {
    const next = answers();
    if (next.every((answer, at) => answer === told[at])) return;
    told = next;
    for (const listener of [...listeners]) listener();
  };

  /** Lets go of the window beside the session's, for the caller to dispose. */
  const releaseWindow = (): TranscriptWindowStore | null => {
    const closing = opened;
    opened = null;
    focusedServes = false;
    gaveWay = null;
    windowRests = false;
    closing?.unsubscribe();
    return closing?.window ?? null;
  };
  /**
   * Closes the window from inside a store's own write, which has to finish on a
   * store that is still whole.
   */
  const closeWindow = (): void => {
    const window = releaseWindow();
    if (window !== null) queueMicrotask(window.dispose);
  };

  /** The one window the session's own leaves missing, if a view asked for it. */
  const missingWindow = (): TranscriptIndex | null => {
    const index = sessionIndex() === "focused" ? "detailed" : "focused";
    if (!asked.has(index)) return null;
    return index === "detailed" || focusedCanOpen() ? index : null;
  };

  const openMissingWindow = (): void => {
    const state = session.getState();
    if (
      opened !== null ||
      !state.snapshotLoaded ||
      state.connectionStatus !== "open" ||
      triedOn === state.connectionEpoch
    ) {
      return;
    }
    const index = missingWindow();
    if (index === null) return;
    triedOn = state.connectionEpoch;
    try {
      const window = input.openWindow(index);
      window.setVisible(visible);
      opened = {
        index,
        window,
        unsubscribe: window.store.subscribe(onWindowChange),
      };
    } catch (cause) {
      input.onOpenFailed(cause);
    }
  };

  const publish = (): void => {
    composed.detailed.publish();
    composed.focused.publish();
    tell();
  };

  /** Opens the window's stream again under the rows it holds. */
  const restartStream = (): void => {
    if (
      opened === null ||
      gaveWay === "ended" ||
      session.getState().connectionStatus !== "open"
    ) {
      return;
    }
    if (opened.window.store.getState().connectionStatus === "open") return;
    try {
      opened.window.store.getState().retryKeepingTranscript();
    } catch (cause) {
      input.onOpenFailed(cause);
    }
  };
  const windowStreamClosed = (): boolean =>
    opened?.window.store.getState().connectionStatus === "closed";
  /**
   * A stream that closed for good is opened again once per connection of the
   * session: nothing else on screen tells the person that it closed.
   */
  const restartClosedStream = (): void => {
    const { connectionStatus, connectionEpoch } = session.getState();
    if (connectionStatus !== "open" || restartedOn === connectionEpoch) return;
    restartedOn = connectionEpoch;
    restartDue = true;
    // After the store's own write, which is what reported the close.
    queueMicrotask(() => {
      restartDue = false;
      if (windowStreamClosed()) restartStream();
      // A stream that could not be reopened has written nothing.
      if (!disposed) publish();
    });
  };

  const setResting = (next: boolean): void => {
    windowRests = next;
    opened?.window.setReadsResting(next);
  };

  function onWindowChange(state: ChatSessionState): void {
    if (disposed) return;
    if (windowRests && gaveWay === null && lacksNewestRow(state)) {
      gaveWay = "ended";
      // After the store's own write, as its frame is still being folded.
      queueMicrotask(() => {
        if (gaveWay === "ended") opened?.window.closeStream();
      });
    }
    if (
      gaveWay === "returning" &&
      state.transcriptBaselineEpoch === state.connectionEpoch
    ) {
      gaveWay = null;
    }
    if (opened?.index === "focused" && !focusedServes && state.snapshotLoaded) {
      if (state.transcriptWindow.focused === null) {
        focusedRefused = true;
        closeWindow();
      } else {
        focusedServes = drawable(state);
      }
    }
    if (windowStreamClosed() && gaveWay !== "ended") restartClosedStream();
    publish();
  }

  const stopSession = session.subscribe((state, previous) => {
    if (disposed) return;
    // The window's stream follows the session's: it ends when that one closes
    // for good, and does not sit out a wait of its own once that one is back.
    if (state.connectionStatus !== previous.connectionStatus) {
      if (state.connectionStatus === "open") restartStream();
      if (state.connectionStatus === "closed") opened?.window.closeStream();
    }
    openMissingWindow();
    publish();
  });

  const start = (index: TranscriptIndex): void => {
    if (disposed) return;
    asked.add(index);
    if (opened === null) triedOn = null;
    if (opened?.index === index) {
      setResting(false);
      if (gaveWay === "ended") gaveWay = "returning";
      if (windowStreamClosed()) restartStream();
    }
    openMissingWindow();
    publish();
  };
  const open = (index: TranscriptIndex): void => {
    askedByPerson = index;
    unneeded[index] = "follows";
    start(index);
  };
  const leaveUnneeded = (index: TranscriptIndex): void => {
    if (disposed || askedByPerson === index || holds[index].size > 0) return;
    if (unneeded[index] === "follows") return;
    if (opened === null) asked.delete(index);
    if (opened?.index !== index) return;
    if (unneeded[index] === "rests") {
      setResting(true);
      if (!lacksNewestRow(opened.window.store.getState())) return;
    }
    gaveWay = "ended";
    opened.window.closeStream();
  };

  return {
    views: {
      storeOf,
      ready,
      behind,
      outOfReach,
      open,
      openAgain: (index) => {
        open(index);
        if (opened?.index === index)
          opened.window.store.getState().askAgainForMissingRows();
        else if (storeOf(index) === session)
          session.getState().askAgainForMissingRows();
      },
      openBehind: (index) => {
        unneeded[index] = "follows";
        start(index);
        return () => {
          if (askedByPerson === index) return;
          unneeded[index] = "ends";
          leaveUnneeded(index);
        };
      },
      openHeld: (index) => {
        const release = (): void => {
          if (!holds[index].delete(release)) return;
          // The commit that releases it can open or hold the view again.
          queueMicrotask(() => leaveUnneeded(index));
        };
        holds[index].add(release);
        start(index);
        return release;
      },
      rest: (index) => {
        if (askedByPerson === index || opened?.index !== index) return;
        unneeded[index] = "rests";
        leaveUnneeded(index);
      },
      resting: (index) => opened?.index === index && windowRests,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    revoke: () => releaseWindow()?.dispose(),
    acceptMessage: (frame) => {
      // Before its snapshot a window has nothing to seat a message beside, and
      // the snapshot carries it. The same goes for the next one of a window
      // that gave way, whose rows end too early.
      if (gaveWay !== null) return;
      if (opened?.window.store.getState().snapshotLoaded !== true) return;
      if (!opened.window.store.getState().transcriptWindow.turns)
        opened.window.acceptMessage(frame);
    },
    setVisible: (next) => {
      visible = next;
      opened?.window.setVisible(next);
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      stopSession();
      releaseWindow()?.dispose();
      listeners.clear();
    },
  };
}
