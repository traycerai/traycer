import { useSyncExternalStore } from "react";

/**
 * The chats this window created in this session. Such a chat is open for the
 * person who made it before its host states a kind, unless that host runs an
 * older Traycer (`chat-powers.ts`). It leaves only when its create fails or it is
 * deleted; once its kind is stated, that decides first anyway.
 */
const createdChatIds = new Set<string>();
const freshCreatedChatIds = new Set<string>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function noteChatCreatedHere(chatId: string): void {
  const addedCreated = !createdChatIds.has(chatId);
  const addedFresh = !freshCreatedChatIds.has(chatId);
  if (!addedCreated && !addedFresh) return;
  createdChatIds.add(chatId);
  freshCreatedChatIds.add(chatId);
  notify();
}

export function noteForkedChatCreatedHere(chatId: string): void {
  const addedCreated = !createdChatIds.has(chatId);
  const removedFresh = freshCreatedChatIds.delete(chatId);
  if (!addedCreated && !removedFresh) return;
  createdChatIds.add(chatId);
  notify();
}

export function forgetChatCreatedHere(chatId: string): void {
  const removedCreated = createdChatIds.delete(chatId);
  const removedFresh = freshCreatedChatIds.delete(chatId);
  if (!removedCreated && !removedFresh) return;
  notify();
}

/** Whether this window created `chatId` in this session, read now. */
export function chatCreatedHere(chatId: string): boolean {
  return createdChatIds.has(chatId);
}

/** Whether this window created `chatId` as a non-fork fresh chat in this session. */
export function freshChatCreatedHere(chatId: string): boolean {
  return freshCreatedChatIds.has(chatId);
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

/** {@link freshChatCreatedHere}, as this window's creates change it. */
export function useFreshChatCreatedHere(chatId: string): boolean {
  return useSyncExternalStore(subscribe, () => freshCreatedChatIds.has(chatId));
}
