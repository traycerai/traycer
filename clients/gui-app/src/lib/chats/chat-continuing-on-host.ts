import { useCallback, useSyncExternalStore } from "react";
import type { ChatServingKey } from "@traycer-clients/shared/host-client/host-rpc-routing";

/**
 * Chats a tile is continuing on their own host although its list still says it
 * dropped them.
 *
 * A chat's host answers `epic.hydrateChat` as soon as it holds the chat's
 * records again. Its list says so only with the chat's next row. The host's
 * answer is therefore the release: from then on the chat is served by its own
 * host, whose records are back, so the transcript does not blank.
 *
 * Counted per chat, because two tiles may show one chat. A holder releases
 * when neither says so any more, or when its tile closes.
 */
const holders = new Map<string, number>();
/**
 * Chats this app has had open from their own host since that host's list was
 * last read anew. An open brings back the records a host dropped, so the list
 * read before it says nothing of them any more.
 */
const openedOnHost = new Map<string, ChatServingKey>();
const listeners = new Set<() => void>();

function keyOf(chat: ChatServingKey): string {
  return JSON.stringify([chat.hostId, chat.epicId, chat.chatId]);
}

function notify(): void {
  for (const listener of listeners) listener();
}

/** Continues `chat` on its own host until the returned release runs. */
export function holdChatOnItsHost(chat: ChatServingKey): () => void {
  const key = keyOf(chat);
  holders.set(key, (holders.get(key) ?? 0) + 1);
  notify();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const remaining = (holders.get(key) ?? 1) - 1;
    if (remaining > 0) holders.set(key, remaining);
    else holders.delete(key);
    notify();
  };
}

/** Whether `chat` is known to be on its own host now, whatever its list says. */
export function isChatContinuingOnItsHost(chat: ChatServingKey): boolean {
  const key = keyOf(chat);
  return holders.has(key) || openedOnHost.has(key);
}

/** Says that the app has `chat` open from its own host. */
export function noteChatOpenOnItsHost(chat: ChatServingKey): void {
  const key = keyOf(chat);
  if (openedOnHost.has(key)) return;
  openedOnHost.set(key, chat);
  notify();
}

/**
 * Says that the list of `hostId` was read anew for a task: of its chats only
 * those in `openNow` stay known to be on their host.
 */
export function noteHostListRead(
  hostId: string,
  epicId: string,
  openNow: ReadonlySet<string>,
): void {
  let changed = false;
  for (const [key, chat] of [...openedOnHost]) {
    if (
      chat.hostId !== hostId ||
      chat.epicId !== epicId ||
      openNow.has(chat.chatId)
    )
      continue;
    openedOnHost.delete(key);
    changed = true;
  }
  if (changed) notify();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useChatContinuingOnItsHost(chat: ChatServingKey): boolean {
  const key = keyOf(chat);
  const read = useCallback(
    () => holders.has(key) || openedOnHost.has(key),
    [key],
  );
  return useSyncExternalStore(subscribe, read, read);
}
