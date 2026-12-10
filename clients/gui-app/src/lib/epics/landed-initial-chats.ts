import { useCallback, useSyncExternalStore } from "react";
import { sessionKeyOf } from "@traycer-clients/shared/replica-runtime";

/**
 * Folded chats whose `epic.create` answered created to this renderer, by the
 * host it ran on and the task it belongs to. That host committed the chat
 * before it answered, so a `chat.subscribe` for it cannot race the create,
 * and the chat tile may subscribe before the epic projection delivers the
 * record - which on a new task arrives only after the first turn has started
 * streaming. A marker stands in for the record only until the record (or
 * other evidence) arrives, when the tile retires it.
 *
 * In memory for the app session, cleared with the identity
 * ({@link clearLandedInitialChats}).
 */
const landedChats = new Set<string>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

function keyOf(hostId: string, epicId: string, chatId: string): string {
  return sessionKeyOf([hostId, epicId, chatId]);
}

/** The create of `chatId` in `epicId` on `hostId` answered as created. */
export function markInitialChatLanded(
  hostId: string,
  epicId: string,
  chatId: string,
): void {
  const key = keyOf(hostId, epicId, chatId);
  if (landedChats.has(key)) return;
  landedChats.add(key);
  notify();
}

/** The chat's own evidence has arrived: the marker no longer stands in. */
export function retireInitialChatLanded(
  hostId: string,
  epicId: string,
  chatId: string,
): void {
  if (landedChats.delete(keyOf(hostId, epicId, chatId))) notify();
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

/** Whether this renderer saw the create of `chatId` in `epicId` on `hostId` land. */
export function useInitialChatLanded(
  hostId: string,
  epicId: string,
  chatId: string,
): boolean {
  const key = keyOf(hostId, epicId, chatId);
  const read = useCallback(() => landedChats.has(key), [key]);
  return useSyncExternalStore(subscribe, read, read);
}
