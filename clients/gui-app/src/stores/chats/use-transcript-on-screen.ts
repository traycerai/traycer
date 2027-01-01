import {
  createContext,
  type Dispatch,
  type SetStateAction,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { useStore, type StoreApi } from "zustand";
import {
  hasReadableContent,
  type ChatSessionState,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import {
  transcriptIndexOf,
  type TranscriptIndex,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import type { ViewOpening } from "@/stores/chats/opening-screen";
import {
  holdsFirstScreen,
  useFirstScreenLoaded,
  type HeldRowsStanding,
} from "@/stores/chats/use-first-screen-loaded";

/** How long to wait before asking again and accepting a complete held screen. */
const SWITCH_WAIT_MS = 2_000;
/** How long the session before stands in for one that brings no rows. */
const STAND_IN_WAIT_MS = 10_000;

interface DrawnTranscript {
  readonly handle: ChatSessionStoreHandle;
  readonly index: TranscriptIndex;
  readonly session: StoreApi<ChatSessionState>;
  /** Whether its rows are on screen, and not the loading state. */
  readonly loaded: boolean;
  /** Whether the switch away from this view has passed its deadline. */
  readonly late: boolean;
}

interface TranscriptOnScreen {
  /** The view being drawn: the wanted one as soon as it can be. */
  readonly index: TranscriptIndex;
  /** The chat's session with that view's window. */
  readonly session: StoreApi<ChatSessionState>;
  /**
   * The session that what is sent now goes to, and waits in until its row is
   * there: `session`, or the one that the session before stands in for.
   */
  readonly sendSession: StoreApi<ChatSessionState>;
  /** Whether that view has the rows it opens on. */
  readonly loaded: boolean;
}

/** Where the wanted view opens. */
interface WantedOpening {
  readonly waitForFirstPage?: boolean;
  readonly opening: ViewOpening;
  /**
   * Whether the list of a chat that opens shows its newest rows until those at
   * the opening have loaded, as on a phone. Only those are waited for then. A
   * view that takes the place of another one opens at its place.
   */
  readonly newestFirst: boolean;
}

/** What the transcript's list reads live: the session its rows come from. */
export interface ChatTranscriptReader {
  /** The peer and open pool subscription whose records this view reads. */
  readonly servingHostId?: string;
  readonly poolStream?: {
    readonly tileInstanceId: string;
    readonly subscriptionId: string | null;
    readonly readCurrent: () => string | null;
  };
  readonly store: StoreApi<ChatSessionState>;
}

/**
 * The session whose rows the transcript around a card draws, where a chat has a
 * window for each view; `null` anywhere else.
 */
export const TranscriptOnScreenContext =
  createContext<StoreApi<ChatSessionState> | null>(null);

/**
 * Where a card looks up what else the transcript around it holds. The chat's
 * session is the wrong place while the other view is on screen: its window
 * need not hold the row the card stands in.
 */
export function useTranscriptAround<Session>(
  chat: { readonly chatId: string } | null,
  session: Session,
): StoreApi<ChatSessionState> | Session {
  const onScreen = use(TranscriptOnScreenContext);
  return onScreen !== null && onScreen.getState().chatId === chat?.chatId
    ? onScreen
    : session;
}

/**
 * Which view a chat's transcript is drawn in, and the session it is drawn from.
 *
 * A view whose rows are still on their way does not replace one that is on
 * screen: the person keeps reading the rows they have until those the other
 * view opens on are here, so a switch never shows a placeholder. An answer that
 * takes longer than {@link SWITCH_WAIT_MS} is asked for again. A complete
 * screen can then stand in while its own stream catches up. A missing one
 * never displaces the rows the person is reading.
 *
 * Where no stream can bring the wanted view, nothing is waited for and no
 * loading state is shown: the rows the chat holds are drawn. They are drawn in
 * that view where it is the one on screen, or the one the chat opens in, and
 * has its snapshot, and else where they make its opening screen; otherwise in
 * the other one.
 *
 * The same holds when another computer, or the cloud, takes over serving the
 * chat: the rows of the session before stay until the new one has the rows it
 * opens on, or for {@link STAND_IN_WAIT_MS}.
 *
 * `wanted` is `null` while it is not known which view the chat shows. What is
 * on screen then stays, and with nothing there no view is opened or drawn.
 *
 * `carried` is the window of the rows that stand in until this session has its
 * own, while the chat moves here from another computer. Those of the Focused
 * index are the ones Focused lists, reduced to what it shows, so they stand in
 * for that view alone.
 */
export function useTranscriptOnScreen(
  handle: ChatSessionStoreHandle,
  wanted: TranscriptIndex | null,
  carried: TranscriptWindow | null,
  { opening, newestFirst, waitForFirstPage }: WantedOpening,
): TranscriptOnScreen {
  const views = handle.transcripts ?? null;
  const [drawn, setDrawn] = useState<DrawnTranscript>({
    handle,
    index: wanted ?? "detailed",
    session: handle.store,
    loaded: false,
    late: false,
  });
  const { onScreen, known, next, late } = viewsAsked(drawn, handle, wanted);
  const { subscribe, nextSession, behind, source } = useViewStores(
    handle,
    wanted,
    next,
  );
  const heldOnly = useSyncExternalStore(subscribe, () =>
    drawnFromHeld({ handle, next, opening, onScreen, late }),
  );
  // Focused can first draw from the full window. Its own stream must then
  // replace a readable screen just as it would when changing views.
  const replaces =
    heldOnly === null &&
    onScreen !== null &&
    (onScreen !== next || drawn.session !== nextSession);
  const atTheNewest = useMemo(
    () => ({ ...opening, savedPlace: null }),
    [opening],
  );
  useLateSwitch(handle, next, replaces && onScreen !== next, setDrawn);
  const standing = standingOf({
    source,
    held: heldOnly !== null,
    known: known !== null,
    behind,
    replaces,
    late,
  });
  const firstPresentation = firstLivePage({
    waitForFirstPage,
    onScreen,
    behind,
    standing,
  });
  const preferTail = newestFirst && !replaces && !firstPresentation;
  const nextLoaded = useFirstScreenLoaded(nextSession, {
    index: next,
    opening: preferTail ? atTheNewest : opening,
    replaces,
    firstPresentation,
    borrowsFullIndex: firstPresentation && source === "borrowed",
    standing,
  });
  const index = useSyncExternalStore(
    subscribe,
    () =>
      heldOnly ??
      indexOnScreen({ handle, next, nextLoaded, carried, onScreen, late }),
  );
  const session = useSyncExternalStore(subscribe, () => {
    const keepsRows = onScreen === index && (index !== next || !nextLoaded);
    return keepsRows && servesView(drawn.session.getState(), index)
      ? drawn.session
      : (views?.storeOf(index) ?? handle.store);
  });
  const loaded = index !== next || nextLoaded || session !== nextSession;
  const standsIn = usePreviousStands(drawn, handle, loaded);
  useStandInEnd(standsIn, handle, session, setDrawn);
  if (standsIn)
    return {
      index: drawn.index,
      session: drawn.session,
      sendSession: session,
      loaded: true,
    };
  const now = { handle, index, session, loaded, late: late && index !== next };
  if (drawnChanged(drawn, now)) setDrawn(now);
  return { index, session, sendSession: session, loaded };
}

/**
 * Whether what is on screen stays until `handle` has `loaded` its rows: it is
 * the same chat for the same account, read from the session before, and both
 * may be shown. It stands in only for a
 * session that has answered: the tile goes to one that has not when it gives
 * the other up.
 */
function usePreviousStands(
  drawn: DrawnTranscript,
  handle: ChatSessionStoreHandle,
  loaded: boolean,
): boolean {
  const before = drawn.handle;
  const answered = useStore(handle.store, hasReadableContent);
  const readable = useStore(before.store, hasReadableContent);
  const held = useStore(drawn.session, (state) => state.snapshotLoaded);
  return (
    !loaded &&
    before !== handle &&
    drawn.loaded &&
    held &&
    readable &&
    answered &&
    before.epicId === handle.epicId &&
    before.chatId === handle.chatId &&
    before.userId === handle.userId
  );
}

/**
 * Ends the stand-in for a session whose first rows do not come, and once a
 * message sent meanwhile is saved: `session` then no longer lists it as
 * waiting, and the rows that stand in do not have it.
 */
function useStandInEnd(
  standsIn: boolean,
  handle: ChatSessionStoreHandle,
  session: StoreApi<ChatSessionState>,
  setDrawn: Dispatch<SetStateAction<DrawnTranscript>>,
): void {
  const end = useCallback(
    (): void =>
      setDrawn((current) => ({
        ...current,
        handle,
        session: handle.store,
        loaded: false,
        late: false,
      })),
    [handle, setDrawn],
  );
  // Apart from `session`: a switch of view meanwhile does not start it again.
  useEffect(() => {
    if (!standsIn) return;
    const timer = window.setTimeout(end, STAND_IN_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [standsIn, end]);
  useEffect(() => {
    if (!standsIn) return;
    return session.subscribe((state, previous) => {
      const { messages } = state.transcriptWindow.records;
      const before = previous.transcriptWindow.records.messages;
      if (messages === before) return;
      const newlySaved = (id: string): boolean =>
        messages.has(id) && !before.has(id);
      if (waitingMessageIds(previous).some(newlySaved)) end();
    });
  }, [standsIn, session, end]);
}

/** The messages a session lists as sent and not saved yet. */
function waitingMessageIds(state: ChatSessionState): readonly string[] {
  return [
    ...state.pendingUserMessages,
    ...(state.drainingUserMessages ?? []),
    ...(state.drainingQueueItems ?? []),
    ...state.queue.items.filter((item) => item.kind === "prompt"),
  ].map(({ messageId }) => messageId);
}

function firstLivePage(input: {
  readonly waitForFirstPage: boolean | undefined;
  readonly onScreen: TranscriptIndex | null;
  readonly behind: boolean;
  readonly standing: HeldRowsStanding;
}): boolean {
  return (
    input.waitForFirstPage === true &&
    input.onScreen === null &&
    !input.behind &&
    input.standing === "current"
  );
}

/**
 * The view to draw at once from the rows the chat holds, where no stream can
 * bring the wanted one, or the switch deadline permits a full-index fallback.
 */
function drawnFromHeld(input: {
  readonly handle: ChatSessionStoreHandle;
  readonly next: TranscriptIndex;
  readonly opening: ViewOpening;
  readonly onScreen: TranscriptIndex | null;
  readonly late: boolean;
}): TranscriptIndex | null {
  const { handle, next, opening, onScreen } = input;
  const views = handle.transcripts ?? null;
  if (views === null) return null;
  // While Focused waits for its own stream, it can only borrow the full
  // window if its own opening fits. Detailed may have needed fewer rows.
  const fallback =
    input.late &&
    next === "focused" &&
    !views.ready(next) &&
    views.storeOf(next) === handle.store;
  if (!fallback && !views.outOfReach(next)) return null;
  const held = views.storeOf(next).getState();
  // The view being read stays, wherever in it the person is, and so does the
  // one a chat opens in. `opening` is where the person was when they came.
  const stays = onScreen === next || onScreen === null;
  if (stays && held.snapshotLoaded) return next;
  if (holdsFirstScreen(held, next, opening)) return next;
  const other = next === "focused" ? "detailed" : "focused";
  return views.storeOf(other).getState().snapshotLoaded ? other : null;
}

/**
 * What the wanted view's rows are to it. While another view is on screen, rows
 * that are behind are not timed: that view stays for {@link SWITCH_WAIT_MS}.
 * Once that is over, `late` ones still say nothing of the view's newest rows.
 */
function standingOf(input: {
  readonly source: ViewSource;
  readonly held: boolean;
  readonly known: boolean;
  readonly behind: boolean;
  readonly replaces: boolean;
  readonly late: boolean;
}): HeldRowsStanding {
  if (input.replaces && input.source === "shared") return "shared";
  if (input.held) return "held";
  if (!input.known || (input.behind && input.replaces && !input.late))
    return "unknown";
  return input.behind && input.late ? "behind" : "current";
}

type ViewSource = "own" | "shared" | "borrowed";

/** How the views of `handle` are read: the wanted view's session, and whether it is behind. */
function useViewStores(
  handle: ChatSessionStoreHandle,
  wanted: TranscriptIndex | null,
  next: TranscriptIndex,
): {
  readonly subscribe: (listener: () => void) => () => void;
  readonly nextSession: StoreApi<ChatSessionState>;
  readonly source: ViewSource;
  readonly behind: boolean;
} {
  const views = handle.transcripts ?? null;
  useLayoutEffect(() => {
    if (wanted !== null) views?.open(wanted);
  }, [views, wanted]);
  const subscribe = useCallback(
    (listener: () => void) =>
      views?.subscribe(listener) ?? handle.store.subscribe(listener),
    [views, handle],
  );
  const nextSession = useSyncExternalStore(
    subscribe,
    () => views?.storeOf(next) ?? handle.store,
  );
  const behind = useSyncExternalStore(
    subscribe,
    () => views?.behind(next) ?? false,
  );
  const source = useSyncExternalStore(subscribe, () => {
    if (
      nextSession !== handle.store ||
      (views !== null && views.storeOf("focused") !== handle.store)
    )
      return "own";
    // A host may answer the second stream with a full index, too. The
    // same store then becomes permanent and the list owns its paging.
    return next === "focused" && views?.ready(next) === false
      ? "borrowed"
      : "shared";
  });
  return { subscribe, nextSession, behind, source };
}

/**
 * The current and requested views and whether their switch is overdue.
 */
function viewsAsked(
  drawn: DrawnTranscript,
  handle: ChatSessionStoreHandle,
  wanted: TranscriptIndex | null,
): {
  readonly onScreen: TranscriptIndex | null;
  readonly known: TranscriptIndex | null;
  readonly next: TranscriptIndex;
  readonly late: boolean;
} {
  const mine = drawn.handle === handle;
  const onScreen = mine && drawn.loaded ? drawn.index : null;
  const known = wanted ?? onScreen;
  const next = known ?? "detailed";
  return {
    onScreen,
    known,
    next,
    late: mine && drawn.index !== next && drawn.late,
  };
}

function drawnChanged(drawn: DrawnTranscript, now: DrawnTranscript): boolean {
  return (
    drawn.handle !== now.handle ||
    drawn.index !== now.index ||
    drawn.session !== now.session ||
    drawn.loaded !== now.loaded ||
    drawn.late !== now.late
  );
}

/**
 * Ask once more without turning the elapsed time into proof of loaded rows.
 */
function useLateSwitch(
  handle: ChatSessionStoreHandle,
  next: TranscriptIndex,
  replaces: boolean,
  setDrawn: Dispatch<SetStateAction<DrawnTranscript>>,
): void {
  const views = handle.transcripts ?? null;
  useEffect(() => {
    if (!replaces) return;
    const timer = window.setTimeout(() => {
      views?.openAgain(next);
      setDrawn((current) => ({ ...current, late: true }));
    }, SWITCH_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [handle, next, replaces, setDrawn, views]);
}

/** The view drawn now: the wanted one as soon as it can be. */
function indexOnScreen(input: {
  readonly handle: ChatSessionStoreHandle;
  readonly next: TranscriptIndex;
  readonly nextLoaded: boolean;
  readonly late: boolean;
  readonly carried: TranscriptWindow | null;
  readonly onScreen: TranscriptIndex | null;
}): TranscriptIndex {
  const { handle, next, nextLoaded, carried, onScreen } = input;
  const views = handle.transcripts ?? null;
  if (nextLoaded && (input.late || views?.ready(next) === true)) return next;
  const focused = views?.storeOf("focused") ?? handle.store;
  if (focusedStandsIn(focused, carried)) return "focused";
  if (onScreen === null || (views === null && nextLoaded)) return next;
  const previous = views?.storeOf(onScreen) ?? handle.store;
  return previous.getState().snapshotLoaded ? onScreen : next;
}

/**
 * Whether rows of `state` can be drawn in that view. The full index holds those
 * of both views; a Focused index lacks rows and bodies Detailed draws.
 */
function servesView(state: ChatSessionState, index: TranscriptIndex): boolean {
  return (
    state.snapshotLoaded &&
    (index === "focused" ||
      transcriptIndexOf(state.transcriptWindow) === "detailed")
  );
}

function focusedStandsIn(
  focused: StoreApi<ChatSessionState>,
  carried: TranscriptWindow | null,
): boolean {
  return (
    carried !== null &&
    transcriptIndexOf(carried) === "focused" &&
    !focused.getState().snapshotLoaded
  );
}
