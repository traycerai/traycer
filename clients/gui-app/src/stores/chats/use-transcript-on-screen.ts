import {
  createContext,
  use,
  useCallback,
  useLayoutEffect,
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
import { useFirstScreenLoaded } from "@/stores/chats/use-first-screen-loaded";

interface DrawnTranscript {
  readonly handle: ChatSessionStoreHandle;
  readonly index: TranscriptIndex;
  /** Whether its rows are on screen, and not the loading state. */
  readonly loaded: boolean;
}

interface TranscriptOnScreen {
  /** The view being drawn: the wanted one as soon as it can be. */
  readonly index: TranscriptIndex;
  /** The chat's session with that view's window. */
  readonly session: StoreApi<ChatSessionState>;
  /** Whether that view has the rows it opens on. */
  readonly loaded: boolean;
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
 * view opens on are here, so a switch never shows a placeholder.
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
  opening: ViewOpening,
): TranscriptOnScreen {
  const views = handle.transcripts ?? null;
  const [drawn, setDrawn] = useState<DrawnTranscript>({
    handle,
    index: wanted ?? "detailed",
    loaded: false,
  });
  const onScreen = drawn.handle === handle && drawn.loaded ? drawn.index : null;
  const known = wanted ?? onScreen;
  const next = known ?? "detailed";
  const subscribe = useCallback(
    (listener: () => void) =>
      views?.subscribe(listener) ?? handle.store.subscribe(listener),
    [views, handle],
  );
  useLayoutEffect(() => {
    if (wanted !== null) views?.open(wanted);
  }, [views, wanted]);
  const nextSession = useSyncExternalStore(
    subscribe,
    () => views?.storeOf(next) ?? handle.store,
  );
  const behind = useSyncExternalStore(
    subscribe,
    () => views?.behind(next) ?? false,
  );
  const replaces = onScreen !== null && onScreen !== next;
  const nextLoaded = useFirstScreenLoaded(
    nextSession,
    opening,
    replaces,
    known !== null && !(replaces && behind),
  );
  const index = useSyncExternalStore(subscribe, () => {
    if (nextLoaded && views?.ready(next) === true) return next;
    const focused = views?.storeOf("focused") ?? handle.store;
    if (focusedStandsIn(focused, carried)) return "focused";
    if (views === null || onScreen === null) return next;
    return mayReplace(views, onScreen) ? next : onScreen;
  });
  const loaded = index !== next || nextLoaded;
  if (
    drawn.handle !== handle ||
    drawn.index !== index ||
    drawn.loaded !== loaded
  ) {
    setDrawn({ handle, index, loaded });
  }
  const session = useSyncExternalStore(
    subscribe,
    () => views?.storeOf(index) ?? handle.store,
  );
  return { index, session, loaded };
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
