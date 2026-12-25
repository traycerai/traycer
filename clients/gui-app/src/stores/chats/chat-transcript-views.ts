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
   * closed for good. Calling it again while the stream lives does nothing.
   */
  open(index: TranscriptIndex): void;
  /**
   * Whether that view can be drawn: its snapshot is in and its newest row is
   * loaded, or the session's one window serves it because the host has no
   * Focused index of this chat.
   */
  ready(index: TranscriptIndex): boolean;
  /** Runs when an answer of `storeOf` or `ready` changes. */
  subscribe(listener: () => void): () => void;
}

/** The window beside the session's: a store that reads only the transcript. */
export interface TranscriptWindowStore {
  readonly store: StoreApi<ChatSessionState>;
  readonly acceptMessage: ChatStreamCallbacks["onMessageAccepted"];
  /** Ends its stream and keeps its rows. */
  readonly closeStream: () => void;
  /** Whether any surface shows the chat, for how often its stream is folded. */
  readonly setVisible: (visible: boolean) => void;
  readonly dispose: () => void;
}

export interface OwnedChatTranscriptViews {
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
  | "jumpTargetOrdinal"
  | "findReadOrdinal"
  | "heldReadOrdinals"
  | "readerHeldOrdinals"
  | "liveAssistantMessage"
  | "requestTranscriptOrdinal"
  | "requestFindReadOrdinal"
  | "requestPassiveFollowBodyProof"
  | "completePassiveFollowBodyProof"
  | "holdTranscriptOrdinal"
  | "holdReaderTranscriptOrdinal"
  | "reportVisibleTranscriptRange"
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
    jumpTargetOrdinal: state.jumpTargetOrdinal,
    findReadOrdinal: state.findReadOrdinal,
    heldReadOrdinals: state.heldReadOrdinals,
    readerHeldOrdinals: state.readerHeldOrdinals,
    liveAssistantMessage: state.liveAssistantMessage,
    requestTranscriptOrdinal: state.requestTranscriptOrdinal,
    requestFindReadOrdinal: state.requestFindReadOrdinal,
    requestPassiveFollowBodyProof: state.requestPassiveFollowBodyProof,
    completePassiveFollowBodyProof: state.completePassiveFollowBodyProof,
    holdTranscriptOrdinal: state.holdTranscriptOrdinal,
    holdReaderTranscriptOrdinal: state.holdReaderTranscriptOrdinal,
    reportVisibleTranscriptRange: state.reportVisibleTranscriptRange,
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
    jumpTargetOrdinal: null,
    findReadOrdinal: null,
    heldReadOrdinals: [],
    readerHeldOrdinals: [],
    liveAssistantMessage: null,
    requestTranscriptOrdinal: nothingToRelease,
    requestFindReadOrdinal: nothingToRelease,
    requestPassiveFollowBodyProof: nothingToRelease,
    completePassiveFollowBodyProof: nothingToRelease,
    holdTranscriptOrdinal: () => nothingToRelease,
    holdReaderTranscriptOrdinal: () => nothingToRelease,
    reportVisibleTranscriptRange: nothingToRelease,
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
      fromSession = nextSession;
      fromWindow = nextWindow;
      state = sessionWithWindow(nextSession, nextWindow);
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
  const ready = (index: TranscriptIndex): boolean => {
    // The full index serves Focused too, for good once no window can.
    if (
      index === "focused" &&
      sessionIndex() === "detailed" &&
      !focusedServes
    ) {
      return session.getState().snapshotLoaded && !focusedCanOpen();
    }
    return drawable(storeOf(index).getState());
  };

  const answers = (): readonly [
    StoreApi<ChatSessionState>,
    StoreApi<ChatSessionState>,
    boolean,
    boolean,
  ] => [
    storeOf("detailed"),
    storeOf("focused"),
    ready("detailed"),
    ready("focused"),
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
    if (opened === null || session.getState().connectionStatus !== "open") {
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
    // After the store's own write, which is what reported the close.
    queueMicrotask(() => {
      if (windowStreamClosed()) restartStream();
    });
  };

  function onWindowChange(state: ChatSessionState): void {
    if (disposed) return;
    if (opened?.index === "focused" && !focusedServes && state.snapshotLoaded) {
      if (state.transcriptWindow.focused === null) {
        focusedRefused = true;
        closeWindow();
      } else {
        focusedServes = drawable(state);
      }
    }
    if (windowStreamClosed()) restartClosedStream();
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

  return {
    views: {
      storeOf,
      ready,
      open: (index) => {
        if (disposed) return;
        asked.add(index);
        if (opened === null) triedOn = null;
        if (opened?.index === index && windowStreamClosed()) restartStream();
        openMissingWindow();
        publish();
      },
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    acceptMessage: (frame) => {
      // Before its snapshot a window has nothing to seat a message beside, and
      // the snapshot carries it.
      if (opened?.window.store.getState().snapshotLoaded !== true) return;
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
