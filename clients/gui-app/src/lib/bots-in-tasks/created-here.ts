import { useSyncExternalStore } from "react";

/**
 * The chats this window created in this session. Such a chat is open for the
 * person who made it before its host states a kind, unless that host runs an
 * older Traycer (`chat-powers.ts`), and on a held file for as
 * long as the file holds, whatever the task's status lane says meanwhile (a
 * lost binding, a re-point). It leaves only when its create fails or it is
 * deleted; once its kind is stated, that decides first anyway.
 */
const createdChatIds = new Set<string>();
/**
 * The subset of {@link createdChatIds} each made as a new task's first chat,
 * which its host makes the task's bot. Until the chat's record arrives this is
 * the only fact that says so; the record decides once it is here.
 */
const createdTaskBotIds = new Set<string>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function noteChatCreatedHere(chatId: string): void {
  if (createdChatIds.has(chatId)) return;
  createdChatIds.add(chatId);
  notify();
}

/** {@link noteChatCreatedHere} for a new task's first chat, its bot. */
export function noteTaskBotCreatedHere(chatId: string): void {
  if (createdTaskBotIds.has(chatId)) return;
  createdTaskBotIds.add(chatId);
  createdChatIds.add(chatId);
  notify();
}

export function forgetChatCreatedHere(chatId: string): void {
  const wasBot = createdTaskBotIds.delete(chatId);
  if (!createdChatIds.delete(chatId) && !wasBot) return;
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

/** Whether this window created `chatId` as a new task's first chat, its bot. */
export function useTaskBotCreatedHere(chatId: string): boolean {
  return useSyncExternalStore(subscribe, () => createdTaskBotIds.has(chatId));
}
