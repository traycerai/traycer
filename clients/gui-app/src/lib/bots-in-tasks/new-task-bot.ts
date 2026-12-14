import { useSyncExternalStore } from "react";
import { sessionKeyOf } from "@traycer-clients/shared/replica-runtime";

/**
 * New tasks' first chats this window made, each by the host it was created
 * on, its task and its id: from the start page's Send succeeding until the
 * task lists a row for that chat on that host. The host makes such a chat the
 * task's bot, so until then it is drawn as the bot's conversation and takes
 * the person's messages. A row's arrival retires it, whatever kind the row
 * states, and it never comes back; the identity's change clears them all.
 *
 * In memory for the app session: another window or a reload knows none.
 */
interface NewTaskBot {
  readonly hostId: string;
  readonly epicId: string;
  readonly chatId: string;
}

const pending = new Map<string, NewTaskBot>();
const listeners = new Set<() => void>();
let version = 0;

function keyOf(hostId: string, epicId: string, chatId: string): string {
  return sessionKeyOf([hostId, epicId, chatId]);
}

function notify(): void {
  version += 1;
  for (const listener of listeners) listener();
}

/** The start page's create of `chatId`, a new task's first chat, succeeded on `hostId`. */
export function noteNewTaskBot(
  hostId: string,
  epicId: string,
  chatId: string,
): void {
  const key = keyOf(hostId, epicId, chatId);
  if (pending.has(key)) return;
  pending.set(key, { hostId, epicId, chatId });
  notify();
}

/** Whether `chatId` on `hostId` in `epicId` is a first chat whose row has not arrived yet. */
export function isNewTaskBotPending(
  hostId: string | null,
  epicId: string,
  chatId: string,
): boolean {
  return hostId !== null && pending.has(keyOf(hostId, epicId, chatId));
}

/**
 * Retires each first chat of `epicId` that `rows` now holds a row for on its
 * host, or with no host, as the task reads a chat's row
 * (`use-chat-powers.ts`).
 */
export function retireListedNewTaskBots(
  epicId: string,
  rows: Readonly<Record<string, { readonly hostId: string | null }>>,
): void {
  if (pending.size === 0) return;
  let retired = false;
  for (const [key, bot] of pending) {
    if (bot.epicId !== epicId || !Object.hasOwn(rows, bot.chatId)) continue;
    const rowHostId = rows[bot.chatId].hostId;
    if (rowHostId !== null && rowHostId !== bot.hostId) continue;
    pending.delete(key);
    retired = true;
  }
  if (retired) notify();
}

/** Drops every first chat for the outgoing identity. */
export function clearNewTaskBots(): void {
  if (pending.size === 0) return;
  pending.clear();
  notify();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Changes whenever a first chat is noted or retired, for readers to re-read. */
export function useNewTaskBotsVersion(): number {
  return useSyncExternalStore(subscribe, () => version);
}
