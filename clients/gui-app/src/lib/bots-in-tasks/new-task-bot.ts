import { useSyncExternalStore } from "react";
import { sessionKeyOf } from "@traycer-clients/shared/replica-runtime";

/**
 * New tasks' first chats this window made, each by the host it was created
 * on, its task and its id: from the start page's Send succeeding until the
 * task lists a row for that chat on that host. The host makes such a chat the
 * task's bot, so until then it is drawn as the bot's conversation and takes
 * the person's messages. A row's arrival retires it, whatever kind the row
 * states, and it never comes back. So does the task's session ending, which
 * happens only once no pane shows the task, and the identity's change clears
 * them all. Only the {@link MAX_NEW_TASK_BOTS} most recent are kept, so a
 * task that is never opened cannot hold one for long.
 *
 * In memory for the app session: another window or a reload knows none.
 */
interface NewTaskBot {
  readonly epicId: string;
  readonly chatId: string;
  readonly createdAt: number;
}

/** The most notes kept; the oldest goes first. */
export const MAX_NEW_TASK_BOTS = 32;

/** By key, in the order noted. */
const pending = new Map<string, NewTaskBot>();
/**
 * Each task's keys, with the host each was noted for, so a task's rows or its
 * end touch only its own notes.
 */
const keysByEpic = new Map<string, Map<string, string>>();
const listeners = new Set<() => void>();
let version = 0;

function keyOf(hostId: string, epicId: string, chatId: string): string {
  return sessionKeyOf([hostId, epicId, chatId]);
}

function notify(): void {
  version += 1;
  for (const listener of listeners) listener();
}

function drop(key: string): void {
  const bot = pending.get(key);
  if (bot === undefined) return;
  pending.delete(key);
  const keys = keysByEpic.get(bot.epicId);
  keys?.delete(key);
  if (keys?.size === 0) keysByEpic.delete(bot.epicId);
}

/** The start page's create of `chatId`, a new task's first chat, succeeded on `hostId`. */
export function noteNewTaskBot(
  hostId: string,
  epicId: string,
  chatId: string,
): void {
  const key = keyOf(hostId, epicId, chatId);
  if (pending.has(key)) return;
  pending.set(key, { epicId, chatId, createdAt: Date.now() });
  const keys = keysByEpic.get(epicId) ?? new Map<string, string>();
  keys.set(key, hostId);
  keysByEpic.set(epicId, keys);
  for (const oldest of pending.keys()) {
    if (pending.size <= MAX_NEW_TASK_BOTS) break;
    drop(oldest);
  }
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
 * (`use-chat-powers.ts`). Reads only that task's notes.
 */
export function retireListedNewTaskBots(
  epicId: string,
  rows: Readonly<Record<string, { readonly hostId: string | null }>>,
): void {
  const keys = keysByEpic.get(epicId);
  if (keys === undefined) return;
  const listed: string[] = [];
  for (const [key, hostId] of keys) {
    const bot = pending.get(key);
    if (bot === undefined || !Object.hasOwn(rows, bot.chatId)) continue;
    const rowHostId = rows[bot.chatId].hostId;
    if (rowHostId === null || rowHostId === hostId) listed.push(key);
  }
  if (listed.length === 0) return;
  for (const key of listed) drop(key);
  notify();
}

/** Retires every first chat of `epicId`: its session has ended. */
export function retireNewTaskBotsOf(epicId: string): void {
  const keys = keysByEpic.get(epicId);
  if (keys === undefined) return;
  for (const key of [...keys.keys()]) drop(key);
  notify();
}

/** Drops every first chat for the outgoing identity. */
export function clearNewTaskBots(): void {
  if (pending.size === 0) return;
  pending.clear();
  keysByEpic.clear();
  notify();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** A successful create can outlive its message handoff before the bot is listed. */
export function useUnlistedTaskBot(
  hostId: string | null,
  epicId: string,
): NewTaskBot | null {
  return useSyncExternalStore(subscribe, () => {
    const keys = keysByEpic.get(epicId);
    if (keys === undefined || hostId === null) return null;
    for (const [key, host] of keys) {
      if (host === hostId) return pending.get(key) ?? null;
    }
    return null;
  });
}

/** Changes whenever a first chat is noted or retired, for readers to re-read. */
export function useNewTaskBotsVersion(): number {
  return useSyncExternalStore(subscribe, () => version);
}
