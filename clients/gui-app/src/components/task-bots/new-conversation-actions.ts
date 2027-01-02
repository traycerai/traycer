import type { TaskHome } from "@/components/environments/task-environment-context";
import { deferDraftUntilBound } from "@/lib/drafts/defer-draft-until-bound";
import { selectHostFocusedRef } from "@/stores/tabs/selectors";
import { useTabsStore } from "@/stores/tabs/store";
import type { UseNavigateResult } from "@tanstack/react-router";
import { create } from "zustand";
import { accountUserId, useAuthStore } from "@/stores/auth/auth-store";
import type { TaskListBadgeColor } from "@/components/layout/tabs/side-strip/task-list-grouping";
import { createTaskBot } from "@/lib/bots-in-tasks/start-thread";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { onNewDraftOpened } from "@/lib/drafts/new-draft-opened";
import {
  markOpenedDraftAsNewTask,
  openIntroDraft,
  openIntroDraftWithText,
} from "./intro-drafts";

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
  readonly openGroup?: (group: TaskHome, replace: boolean) => void;
  readonly suggest?: (draftId: string, taskId: string) => void;
}

const useNewTaskTargetStore = create<{
  readonly current: NewTaskTarget | null;
}>()(() => ({ current: null }));

/** A new task asked for before the shell published a target. */
let newTaskRequested: {
  readonly accountId: string | null;
  readonly options: NewTaskOptions;
} | null = null;

export function registerNewTaskTarget(target: NewTaskTarget): () => void {
  useNewTaskTargetStore.setState({ current: target });
  const requested = newTaskRequested;
  if (requested !== null) {
    newTaskRequested = null;
    if (requested.accountId === accountUserId(useAuthStore.getState()))
      startNewTask(requested.options);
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
  readonly group?: TaskHome;
  readonly text?: string;
  readonly replace: boolean;
}

/**
 * Open a draft whose bot speaks first once the shell has a navigation
 * target and the window shows the account's saved tabs. Its computer is
 * the composer's, read when the task is drawn and sent.
 */
export function startNewTask(options: NewTaskOptions): void {
  const target = useNewTaskTargetStore.getState().current;
  if (target === null) {
    newTaskRequested = {
      accountId: accountUserId(useAuthStore.getState()),
      options,
    };
    return;
  }
  if (options.group) {
    if (!deferDraftUntilBound(() => startNewTask(options)))
      target.openGroup?.(options.group, options.replace);
    return;
  }
  if (options.text !== undefined) {
    openIntroDraftWithText(target.navigate, options.text, null);
    return;
  }
  const focused = selectHostFocusedRef(useTabsStore.getState());
  const taskId =
    focused?.kind === "epic"
      ? useEpicCanvasStore.getState().tabsById[focused.id]?.epicId
      : null;
  openIntroDraft(target.navigate, {
    replace: options.replace,
    onCreated:
      taskId && target.suggest
        ? (id) => target.suggest?.(id, taskId)
        : undefined,
  });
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
 */
export function startNewBot(taskId: string): void {
  currentActions()?.openTask(taskId);
  whenTaskTab(taskId, () => {
    whenTaskSession(taskId, () => {
      createTaskBot(taskId);
    });
  });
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
