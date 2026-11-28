import { create } from "zustand";
import type { TaskListGroupInput } from "@/components/layout/tabs/side-strip/task-list-grouping";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { openNewBotConversation } from "./new-bot-conversation";

/**
 * What only the task list can do: start a task or a factory under the
 * environments ticked in it, and bring a task forward. The task list
 * registers these (`NewConversationActionsHost`). While it is not mounted
 * they do nothing, which leaves no control unanswered: the controls that
 * start a task or a factory are in the list.
 */
export interface TaskListActions {
  readonly startNewTask: () => void;
  readonly startNewFactory: () => void;
  /** Bring `taskId` forward, opening it if it is not open. */
  readonly openTask: (taskId: string) => void;
}

let current: TaskListActions | null = null;

export function registerTaskListActions(actions: TaskListActions): () => void {
  current = actions;
  return () => {
    if (current === actions) current = null;
  };
}

/** Open the person's new task: a draft whose bot speaks first. */
export function startNewTask(): void {
  current?.startNewTask();
}

/** Open the person's new factory: a draft whose bot asks what it should keep doing. */
export function startNewFactory(): void {
  current?.startNewFactory();
}

/**
 * Add a bot to `taskId`: its New Conversation composer with the new bot's
 * greeting, a draft until the first message. Works wherever the task is
 * open, with or without the task list; a task that is not open is opened
 * through the list.
 */
export function startNewBot(taskId: string): void {
  current?.openTask(taskId);
  whenTaskTab(taskId, (tabId) => {
    openNewBotConversation(taskId, tabId);
  });
}

/**
 * Ask whether `taskId` should become a factory. The offer is drawn by the
 * task's own surface, once the task is open.
 */
export function makeTaskAFactory(taskId: string): void {
  current?.openTask(taskId);
  whenTaskTab(taskId, (tabId) => {
    useFactoryOfferStore.setState({ target: { taskId, tabId } });
  });
}

/** The factory offer showing, and the task tab that draws it. */
export const useFactoryOfferStore = create<{
  readonly target: { readonly taskId: string; readonly tabId: string } | null;
}>()(() => ({ target: null }));

export function closeFactoryOffer(): void {
  useFactoryOfferStore.setState({ target: null });
}

/** Whether the list's host can make a task a factory. */
const useListFactoryOfferedStore = create<{ readonly offered: boolean }>()(
  () => ({ offered: false }),
);

export function setMakeFactoryOffered(offered: boolean): void {
  useListFactoryOfferedStore.setState({ offered });
}

/**
 * Whether a task can become a factory at all. A factory cannot be a task kept
 * only on this computer, which the host refuses, nor a phase.
 */
export function factoryOfferApplies(row: TaskListGroupInput): boolean {
  return row.kind !== "factory" && !row.homeLocal && row.taskType === "epic";
}

/**
 * The row's "Make this task a factory", or `null` where it is not offered:
 * the list's host cannot make one, or the task cannot become one.
 */
export function useMakeTaskAFactoryAction(
  row: TaskListGroupInput,
): (() => void) | null {
  const offered = useListFactoryOfferedStore((state) => state.offered);
  if (!offered || !factoryOfferApplies(row)) return null;
  return () => {
    makeTaskAFactory(row.id);
  };
}

/** How long a task may take to get its tab before the gesture is dropped. */
const TASK_TAB_WAIT_MS = 5_000;

/**
 * Run `then` with `taskId`'s tab: now if the task has one, else when its
 * opening creates it.
 */
function whenTaskTab(taskId: string, then: (tabId: string) => void): void {
  const tabOf = (): string | null =>
    useEpicCanvasStore.getState().resolveTabIdForEpic(taskId);
  const ready = tabOf();
  if (ready !== null) {
    then(ready);
    return;
  }
  let unsubscribe: () => void = () => undefined;
  let timer: number | null = null;
  const stop = (): void => {
    unsubscribe();
    if (timer !== null) window.clearTimeout(timer);
  };
  unsubscribe = useEpicCanvasStore.subscribe(() => {
    const tabId = tabOf();
    if (tabId === null) return;
    stop();
    then(tabId);
  });
  timer = window.setTimeout(stop, TASK_TAB_WAIT_MS);
}
