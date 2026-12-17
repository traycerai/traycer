import type { UseNavigateResult } from "@tanstack/react-router";
import { create } from "zustand";
import type { TaskListBadgeColor } from "@/components/layout/tabs/side-strip/task-list-grouping";
import { createTaskBot } from "@/lib/bots-in-tasks/start-thread";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { onNewDraftOpened } from "@/lib/drafts/new-draft-opened";
import { markOpenedDraftAsNewTask, openIntroDraft } from "./intro-drafts";

/**
 * What only the task list can do: bring a task forward, and say the colour a
 * task takes as a factory among its environment's factories. The task list
 * registers these (`NewConversationActionsHost`). While it is not mounted
 * they do nothing. A new task is started by every window, list or not
 * (`startNewTask`).
 */
export interface TaskListActions {
  /** Bring `taskId` forward, opening it if it is not open. */
  readonly openTask: (taskId: string) => void;
  /** The colour a task made a factory in an environment takes, from the list as drawn. */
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
 * This window's navigation, which a new task opens with: published by
 * `NewTaskActionHost`, which the app shell mounts once.
 */
interface NewTaskTarget {
  readonly navigate: UseNavigateResult<string>;
}

const useNewTaskTargetStore = create<{
  readonly current: NewTaskTarget | null;
}>()(() => ({ current: null }));

/** A new task asked for before the shell published a target. */
let newTaskRequested: NewTaskOptions | null = null;

export function registerNewTaskTarget(target: NewTaskTarget): () => void {
  useNewTaskTargetStore.setState({ current: target });
  const requested = newTaskRequested;
  if (requested !== null) {
    newTaskRequested = null;
    openIntroDraft(target.navigate, { replace: requested.replace });
  }
  return () => {
    if (useNewTaskTargetStore.getState().current === target) {
      useNewTaskTargetStore.setState({ current: null });
    }
  };
}

/**
 * Forget a new task asked for before the shell published a target, and the
 * target itself: one test's module state is not the next one's.
 */
export function __resetNewTaskActionsForTesting(): void {
  newTaskRequested = null;
  useNewTaskTargetStore.setState({ current: null });
}

/** `replace`: the new task takes the place of the entry being left. */
export interface NewTaskOptions {
  readonly replace: boolean;
}

/**
 * Open the person's new task: a draft whose bot speaks first. It opens at
 * once, so what is typed straight after reaches it; asked for before the app
 * shell has published its navigation, it opens as soon as it has. It belongs
 * wherever the composer's computer belongs, read when it is drawn and sent.
 */
export function startNewTask(options: NewTaskOptions): void {
  const target = useNewTaskTargetStore.getState().current;
  if (target === null) {
    newTaskRequested = options;
    return;
  }
  openIntroDraft(target.navigate, { replace: options.replace });
}

// A window landing on a new draft from outside these controls (the window
// opening on a new task, the end of onboarding) is a new task.
onNewDraftOpened(markOpenedDraftAsNewTask);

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
 * Add a bot to `taskId`: a new tab in its bots pane, whose bot opens empty
 * and runs nothing until the person's first message. Works wherever the task
 * is open, with or without the task list; a task that is not open is opened
 * through the list.
 * Returns whether an open, unused new bot was focused at once
 * ({@link createTaskBot}); `false` while a create or the task is on its way.
 */
export function startNewBot(taskId: string): boolean {
  currentActions()?.openTask(taskId);
  let focusedOpenBot = false;
  whenTaskTab(taskId, () => {
    whenTaskSession(taskId, () => {
      focusedOpenBot = createTaskBot(taskId);
    });
  });
  return focusedOpenBot;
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
