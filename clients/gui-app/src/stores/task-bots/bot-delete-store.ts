import { create } from "zustand";

/**
 * The bots whose delete is running, by task: one delete per bot at a time,
 * held outside any surface so a remounted or reopened settings dialog cannot
 * start a second one while the first is still sending.
 */
interface BotDeleteState {
  readonly deleting: Readonly<Record<string, true>>;
}

export const useBotDeleteStore = create<BotDeleteState>(() => ({
  deleting: {},
}));

function key(taskId: string, botId: string): string {
  return `${taskId}\u0000${botId}`;
}

/** Whether a delete of `botId` in `taskId` is running. */
export function isBotDeleting(
  state: BotDeleteState,
  taskId: string,
  botId: string,
): boolean {
  return Object.hasOwn(state.deleting, key(taskId, botId));
}

/** The task's bots whose delete is running, in `deleting`. */
export function deletingBotIdsOf(
  deleting: BotDeleteState["deleting"],
  taskId: string,
): ReadonlySet<string> {
  const prefix = `${taskId}\u0000`;
  return new Set(
    Object.keys(deleting)
      .filter((entry) => entry.startsWith(prefix))
      .map((entry) => entry.slice(prefix.length)),
  );
}

/** The task's bots whose delete is running now. */
export function deletingBotIds(taskId: string): ReadonlySet<string> {
  return deletingBotIdsOf(useBotDeleteStore.getState().deleting, taskId);
}

/**
 * Marks the bot's delete as running; `false` when one already is, and then
 * nothing is marked.
 */
export function beginBotDelete(taskId: string, botId: string): boolean {
  if (isBotDeleting(useBotDeleteStore.getState(), taskId, botId)) return false;
  useBotDeleteStore.setState((state) => ({
    deleting: { ...state.deleting, [key(taskId, botId)]: true },
  }));
  return true;
}

export function endBotDelete(taskId: string, botId: string): void {
  const done = key(taskId, botId);
  useBotDeleteStore.setState((state) => ({
    deleting: Object.fromEntries(
      Object.entries(state.deleting).filter(([entry]) => entry !== done),
    ),
  }));
}
