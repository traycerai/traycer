import {
  createContext,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import type { StoreApi } from "zustand";
import type { ChatTranscriptViews } from "@/stores/chats/chat-transcript-views";
import type {
  ChatSessionState,
  ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import {
  transcriptIndexOf,
  type TranscriptIndex,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import type { ViewOpening } from "@/stores/chats/opening-screen";
import {
  useFirstScreenLoaded,
  type HeldRowsStanding,
} from "@/stores/chats/use-first-screen-loaded";

/** How long a late or lost answer keeps the view the person asked for away. */
const SWITCH_WAIT_MS = 2_000;

interface DrawnTranscript {
  readonly handle: ChatSessionStoreHandle;
  readonly index: TranscriptIndex;
  readonly session: StoreApi<ChatSessionState>;
  /** Whether its rows are on screen, and not the loading state. */
  readonly loaded: boolean;
  /** Whether it took the place of the other view without waiting for its rows. */
  readonly late: boolean;
}

interface TranscriptOnScreen {
  /** The view being drawn: the wanted one as soon as it can be. */
  readonly index: TranscriptIndex;
  /** The chat's session with that view's window. */
  readonly session: StoreApi<ChatSessionState>;
  /** Whether that view has the rows it opens on. */
  readonly loaded: boolean;
}

/** Where the wanted view opens. */
interface WantedOpening {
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
 * takes longer than {@link SWITCH_WAIT_MS} is asked for again, and the wanted
 * view opens without it, as a chat does: loading until its rows are in. The same
 * goes for a view whose own window comes to serve it while it is on screen: the
 * rows it was drawn from until then stay as long.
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
  { opening, newestFirst }: WantedOpening,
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
  const { subscribe, nextSession, behind } = useViewStores(
    handle,
    wanted,
    next,
  );
  const replaces = onScreen !== null && onScreen !== next;
  const atTheNewest = useMemo(
    () => ({ ...opening, savedPlace: null }),
    [opening],
  );
  useLateSwitch(handle, next, replaces, setDrawn);
  const nextLoaded = useFirstScreenLoaded(nextSession, {
    index: next,
    opening: newestFirst && !replaces && !late ? atTheNewest : opening,
    replaces: replaces || late,
    standing: standingOf({ known: known !== null, behind, replaces, late }),
  });
  const index = useSyncExternalStore(subscribe, () =>
    indexOnScreen({ handle, next, nextLoaded, carried, onScreen }),
  );
  const keepsRows = onScreen === index && index === next && !nextLoaded;
  const session = useSyncExternalStore(subscribe, () =>
    keepsRows && servesView(drawn.session.getState(), index)
      ? drawn.session
      : (views?.storeOf(index) ?? handle.store),
  );
  const loaded = index !== next || nextLoaded || session !== nextSession;
  const now = { handle, index, session, loaded, late: late && !loaded };
  if (drawnChanged(drawn, now)) setDrawn(now);
  return { index, session, loaded };
}

/**
 * What the wanted view's rows are to it. While another view is on screen, rows
 * that are behind are not timed: that view stays for {@link SWITCH_WAIT_MS}.
 * Once that is over, `late` ones still say nothing of the view's newest rows.
 */
function standingOf(input: {
  readonly known: boolean;
  readonly behind: boolean;
  readonly replaces: boolean;
  readonly late: boolean;
}): HeldRowsStanding {
  if (!input.known || (input.behind && input.replaces)) return "unknown";
  return input.behind && input.late ? "behind" : "current";
}

/** How the views of `handle` are read: the wanted view's session, and whether it is behind. */
function useViewStores(
  handle: ChatSessionStoreHandle,
  wanted: TranscriptIndex | null,
  next: TranscriptIndex,
): {
  readonly subscribe: (listener: () => void) => () => void;
  readonly nextSession: StoreApi<ChatSessionState>;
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
  return { subscribe, nextSession, behind };
}

/**
 * The view on screen, the one the chat shows, the one to draw next, and whether
 * that one took the screen without waiting for its rows.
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
    late: mine && drawn.index === next && drawn.late,
  };
}

function drawnChanged(drawn: DrawnTranscript, now: DrawnTranscript): boolean {
  return (
    drawn.handle !== now.handle ||
    drawn.index !== now.index ||
    drawn.session !== now.session ||
    drawn.loaded !== now.loaded
  );
}

/**
 * After {@link SWITCH_WAIT_MS} the wanted view takes the place of the one on
 * screen, and what it lacks is asked for once more.
 */
function useLateSwitch(
  handle: ChatSessionStoreHandle,
  next: TranscriptIndex,
  replaces: boolean,
  setDrawn: (drawn: DrawnTranscript) => void,
): void {
  const views = handle.transcripts ?? null;
  useEffect(() => {
    if (!replaces) return;
    const timer = window.setTimeout(() => {
      views?.openAgain(next);
      const session = views?.storeOf(next) ?? handle.store;
      setDrawn({ handle, index: next, session, loaded: false, late: true });
    }, SWITCH_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [handle, next, replaces, setDrawn, views]);
}

/** The view drawn now: the wanted one as soon as it can be. */
function indexOnScreen(input: {
  readonly handle: ChatSessionStoreHandle;
  readonly next: TranscriptIndex;
  readonly nextLoaded: boolean;
  readonly carried: TranscriptWindow | null;
  readonly onScreen: TranscriptIndex | null;
}): TranscriptIndex {
  const { handle, next, nextLoaded, carried, onScreen } = input;
  const views = handle.transcripts ?? null;
  if (nextLoaded && views?.ready(next) === true) return next;
  const focused = views?.storeOf("focused") ?? handle.store;
  if (focusedStandsIn(focused, carried)) return "focused";
  if (views === null || onScreen === null) return next;
  return mayReplace(views, onScreen) ? next : onScreen;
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

/** Whether a view that is not ready may still take the place of `drawn`. */
function mayReplace(
  views: ChatTranscriptViews,
  drawn: TranscriptIndex,
): boolean {
  // Nothing is on screen to keep.
  if (!views.storeOf(drawn).getState().snapshotLoaded) return true;
  // One window serves both views for good, so both are drawn from the same rows.
  return (
    views.ready("focused") &&
    views.storeOf("detailed") === views.storeOf("focused")
  );
}
