import { useSyncExternalStore } from "react";

/**
 * The chats this window created in this session. Such a chat is open for the
 * person who made it before its host states a kind, unless that host runs an
 * older Traycer (`chat-powers.ts`). It leaves only when its create fails or it is
 * deleted; once its kind is stated, that decides first anyway.
 */
const createdChatIds = new Set<string>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function noteChatCreatedHere(chatId: string): void {
  if (createdChatIds.has(chatId)) return;
  createdChatIds.add(chatId);
  notify();
}

export function forgetChatCreatedHere(chatId: string): void {
  if (!createdChatIds.delete(chatId)) return;
  notify();
}

/** Whether this window created `chatId` in this session, read now. */
export function chatCreatedHere(chatId: string): boolean {
  return createdChatIds.has(chatId);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** {@link chatCreatedHere}, as this window's creates change it. */
export function useChatCreatedHere(chatId: string): boolean {
  return useSyncExternalStore(subscribe, () => createdChatIds.has(chatId));
}
