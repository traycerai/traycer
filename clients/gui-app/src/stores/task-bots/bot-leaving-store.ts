import { create } from "zustand";

/** How a bot is leaving its task. */
export type BotLeaving = "delete" | "archive";

/**
 * The bots on their way out of a task, by task: a delete or an archive that
 * has started and whose result the task does not show yet. One per bot at a
 * time, held outside any surface, so a remounted or reopened settings dialog
 * cannot start a second one, and a leaving bot is never the one the task
 * counts on keeping.
 */
interface BotLeavingState {
  readonly leaving: Readonly<Record<string, BotLeaving>>;
}

export const useBotLeavingStore = create<BotLeavingState>(() => ({
  leaving: {},
}));

function key(taskId: string, botId: string): string {
  return `${taskId}\u0000${botId}`;
}

/** How `botId` of `taskId` is leaving, or `null` when it is not. */
export function botLeavingIn(
  leaving: BotLeavingState["leaving"],
  taskId: string,
  botId: string,
): BotLeaving | null {
  const entry = key(taskId, botId);
  return Object.hasOwn(leaving, entry) ? leaving[entry] : null;
}

/** The task's bots that are leaving, in `leaving`. */
export function leavingBotIdsOf(
  leaving: BotLeavingState["leaving"],
  taskId: string,
): ReadonlySet<string> {
  const prefix = `${taskId}\u0000`;
  return new Set(
    Object.keys(leaving)
      .filter((entry) => entry.startsWith(prefix))
      .map((entry) => entry.slice(prefix.length)),
  );
}

/** The task's bots that are leaving now. */
export function leavingBotIds(taskId: string): ReadonlySet<string> {
  return leavingBotIdsOf(useBotLeavingStore.getState().leaving, taskId);
}

/**
 * Records that the bot is leaving; `false` when it already is, and then
 * nothing is recorded.
 */
export function beginBotLeaving(
  taskId: string,
  botId: string,
  how: BotLeaving,
): boolean {
  const { leaving } = useBotLeavingStore.getState();
  if (botLeavingIn(leaving, taskId, botId) !== null) return false;
  useBotLeavingStore.setState({
    leaving: { ...leaving, [key(taskId, botId)]: how },
  });
  return true;
}

export function endBotLeaving(taskId: string, botId: string): void {
  const done = key(taskId, botId);
  useBotLeavingStore.setState((state) => ({
    leaving: Object.fromEntries(
      Object.entries(state.leaving).filter(([entry]) => entry !== done),
    ),
  }));
}

/**
 * Ends the record once `shows` holds for the task's state: a bot that left
 * stays recorded until the task shows it gone, so it is never counted as a
 * bot the task keeps in between.
 */
export function endBotLeavingWhenShown<S>(
  taskId: string,
  botId: string,
  store: {
    readonly getState: () => S;
    readonly subscribe: (listener: (state: S) => void) => () => void;
  },
  shows: (state: S) => boolean,
): void {
  if (shows(store.getState())) {
    endBotLeaving(taskId, botId);
    return;
  }
  const stop = store.subscribe((state) => {
    if (!shows(state)) return;
    stop();
    endBotLeaving(taskId, botId);
  });
}
