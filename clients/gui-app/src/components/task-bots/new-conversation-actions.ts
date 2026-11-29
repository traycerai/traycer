import { create } from "zustand";
import type {
  TaskListBadgeColor,
  TaskListGroupInput,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import { createTaskBot } from "@/lib/bots-in-tasks/start-thread";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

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
  /** The colour a new factory in an environment takes, from the list as drawn. */
  readonly factoryBadgeColor: (environmentId: string) => TaskListBadgeColor;
  /** The environment whose section lists a task, or `null`. */
  readonly taskEnvironmentId: (taskId: string) => string | null;
}

const useTaskListActionsStore = create<{
  readonly current: TaskListActions | null;
}>()(() => ({ current: null }));

function currentActions(): TaskListActions | null {
  return useTaskListActionsStore.getState().current;
}

export function registerTaskListActions(actions: TaskListActions): () => void {
  useTaskListActionsStore.setState({ current: actions });
  return () => {
    if (currentActions() === actions) {
      useTaskListActionsStore.setState({ current: null });
    }
  };
}

/**
 * Open the person's new task: a draft whose bot speaks first. Answers whether
 * the task list was there to open it.
 */
export function startNewTask(): boolean {
  const actions = currentActions();
  if (actions === null) return false;
  actions.startNewTask();
  return true;
}

/** Open the person's new factory: a draft whose bot asks what it should keep doing. */
export function startNewFactory(): void {
  currentActions()?.startNewFactory();
}

/**
 * The colour a new factory in `environmentId` takes, read when it is created
 * so a factory made meanwhile is counted; `null` while the list is not
 * mounted.
 */
export function listedFactoryBadgeColor(
  environmentId: string,
): TaskListBadgeColor | null {
  return currentActions()?.factoryBadgeColor(environmentId) ?? null;
}

/**
 * The colour `taskId` takes as a factory, among the factories of the
 * environment the list draws it in; `null` when the list cannot say.
 */
export function useListedTaskFactoryBadgeColor(
  taskId: string,
): TaskListBadgeColor | null {
  return useTaskListActionsStore((state) => {
    if (state.current === null) return null;
    const environmentId = state.current.taskEnvironmentId(taskId);
    return environmentId === null
      ? null
      : state.current.factoryBadgeColor(environmentId);
  });
}

/**
 * Add a bot to `taskId`: a new tab in its bots pane, whose bot greets the
 * person until their first message. Works wherever the task is open, with or
 * without the task list; a task that is not open is opened through the list.
 */
export function startNewBot(taskId: string): void {
  currentActions()?.openTask(taskId);
  whenTaskTab(taskId, () => {
    whenTaskSession(taskId, () => {
      createTaskBot(taskId);
    });
  });
}

/**
 * Ask whether `taskId` should become a factory or, for a factory, which bot
 * its people talk to. The dialog is drawn by the task's own surface, once the
 * task is open.
 */
export function openFactoryOffer(taskId: string): void {
  currentActions()?.openTask(taskId);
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

/**
 * Whether a task can become a factory at all. A factory cannot be a task kept
 * only on this computer, which the host refuses, nor a phase.
 */
export function factoryOfferApplies(row: TaskListGroupInput): boolean {
  return row.kind !== "factory" && !row.homeLocal && row.taskType === "epic";
}

/**
 * The row's "Make this task a factory", or `null` where the task cannot
 * become one. Whether its computer can make it one is said by the offer,
 * which the task's own computer answers once it is open.
 */
export function makeTaskAFactoryAction(
  row: TaskListGroupInput,
): (() => void) | null {
  if (!factoryOfferApplies(row)) return null;
  return () => {
    openFactoryOffer(row.id);
  };
}

/** The row's "Change contact", for a factory; `null` for any other task. */
export function changeFactoryContactAction(
  row: TaskListGroupInput,
): (() => void) | null {
  if (row.kind !== "factory") return null;
  return () => {
    openFactoryOffer(row.id);
  };
}

/** How long a task may take to get its tab, or its session, before the gesture is dropped. */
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

/** Run `then` once `taskId` has a live session: now, or when its opening starts one. */
function whenTaskSession(taskId: string, then: () => void): void {
  const registry = getOpenEpicRegistry();
  if (registry.peek(taskId) !== null) {
    then();
    return;
  }
  let unsubscribe: () => void = () => undefined;
  let timer: number | null = null;
  const stop = (): void => {
    unsubscribe();
    if (timer !== null) window.clearTimeout(timer);
  };
  unsubscribe = registry.subscribe(() => {
    if (registry.peek(taskId) === null) return;
    stop();
    then();
  });
  timer = window.setTimeout(stop, TASK_TAB_WAIT_MS);
}
