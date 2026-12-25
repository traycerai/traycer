import { useCallback, useSyncExternalStore } from "react";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import { useTranscript } from "../context";

/**
 * One value out of the chat's session, or `null` before it is connected. The
 * row draws again only when that value changes, so `select` must return a
 * value the session holds and never a new object.
 */
export function useSession<Value>(
  select: (state: ChatSessionState) => Value,
): Value | null {
  const store = useTranscript().thread()?.session.store ?? null;
  return useSyncExternalStore(
    useCallback(
      (listener: () => void) =>
        store === null ? () => undefined : store.subscribe(listener),
      [store],
    ),
    () => (store === null ? null : select(store.getState())),
  );
}
