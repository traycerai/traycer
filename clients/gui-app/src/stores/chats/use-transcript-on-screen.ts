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
import type { TranscriptIndex } from "@/stores/chats/transcript-window";

interface TranscriptOnScreen {
  /** The view being drawn: the wanted one as soon as it can be. */
  readonly index: TranscriptIndex;
  /** The chat's session with that view's window. */
  readonly session: StoreApi<ChatSessionState>;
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

const nothingToStop = (): void => undefined;

/**
 * Which view a chat's transcript is drawn in, and the session it is drawn from.
 *
 * A view whose rows are still on their way does not replace one that is on
 * screen: the person keeps reading the rows they have until the other view's
 * newest rows are here, so a switch never shows a placeholder.
 */
export function useTranscriptOnScreen(
  handle: ChatSessionStoreHandle,
  wanted: TranscriptIndex,
): TranscriptOnScreen {
  const views = handle.transcripts ?? null;
  const [drawn, setDrawn] = useState({ handle, index: wanted });
  const subscribe = useCallback(
    (listener: () => void) => views?.subscribe(listener) ?? nothingToStop,
    [views],
  );
  useLayoutEffect(() => views?.open(wanted), [views, wanted]);
  const replaces = useSyncExternalStore(
    subscribe,
    () => views === null || mayReplace(views, wanted, drawn.index),
  );
  let { index } = drawn;
  if (drawn.handle !== handle || (index !== wanted && replaces)) {
    index = wanted;
    setDrawn({ handle, index });
  }
  const session = useSyncExternalStore(
    subscribe,
    () => views?.storeOf(index) ?? handle.store,
  );
  return { index, session };
}

function mayReplace(
  views: ChatTranscriptViews,
  wanted: TranscriptIndex,
  drawn: TranscriptIndex,
): boolean {
  if (views.ready(wanted)) return true;
  // Nothing is on screen to keep.
  if (!views.storeOf(drawn).getState().snapshotLoaded) return true;
  // One window serves both views for good, so both are drawn from the same rows.
  return (
    views.ready("focused") &&
    views.storeOf("detailed") === views.storeOf("focused")
  );
}
