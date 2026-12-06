import { useCallback, useSyncExternalStore } from "react";
import { sessionKeyOf } from "@traycer-clients/shared/replica-runtime";

/**
 * Folded chats whose `epic.create` this renderer saw land, by the host it ran
 * on. That host committed the chat before it answered, so a `chat.subscribe`
 * for it cannot race the create, and the chat tile may subscribe before the
 * epic projection delivers the record - which on a new task arrives only after
 * the first turn has started streaming.
 *
 * In memory for the app session, cleared with the identity
 * ({@link clearLandedInitialChats}).
 */
const landedChats = new Set<string>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

/** The create of `chatId` on `hostId` answered as created. */
export function markInitialChatLanded(hostId: string, chatId: string): void {
  const key = sessionKeyOf([hostId, chatId]);
  if (landedChats.has(key)) return;
  landedChats.add(key);
  notify();
}

/** Drops every marker for the outgoing identity. */
export function clearLandedInitialChats(): void {
  if (landedChats.size === 0) return;
  landedChats.clear();
  notify();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Whether this renderer saw the create of `chatId` on `hostId` land. */
export function useInitialChatLanded(hostId: string, chatId: string): boolean {
  const key = sessionKeyOf([hostId, chatId]);
  const read = useCallback(() => landedChats.has(key), [key]);
  return useSyncExternalStore(subscribe, read, read);
}
