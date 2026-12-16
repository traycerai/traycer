import type { UseNavigateResult } from "@tanstack/react-router";
import { create } from "zustand";
import type {
  TaskListBadgeColor,
  TaskListEnvironmentOption,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import { createTaskBot } from "@/lib/bots-in-tasks/start-thread";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { onNewDraftOpened } from "@/lib/drafts/new-draft-opened";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  markOpenedDraftAsNewTask,
  openIntroDraft,
  confirmProvisionalNewTasks,
  type IntroDraftSpec,
} from "./intro-drafts";
import { newTaskSpecIn } from "./intro-draft-list";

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
 * Where this window starts a new task, and its navigation: published by
 * `NewTaskActionHost`, which the app shell mounts once, from the task list's
 * environments and ticks whether or not the list is on screen.
 */
interface NewTaskTarget {
  /**
   * The task list's first ticked environment: where a new task starts when
   * the composer's computer does not say (`registerNewTaskHostSpec`), and
   * what a provisional one is confirmed to once the directory answers.
   */
  readonly spec: IntroDraftSpec;
  /** The task list's environments, where a new task can be asked to start. */
  readonly environments: readonly TaskListEnvironmentOption[];
  readonly navigate: UseNavigateResult<string>;
  /**
   * Whether `spec` is read from the answered environment directory. A new
   * task never waits for it: one opened before it answers is marked
   * provisional, and takes the answered environment once it does.
   */
  readonly answered: boolean;
}

const useNewTaskTargetStore = create<{
  readonly current: NewTaskTarget | null;
}>()(() => ({ current: null }));

/**
 * Where the composer's computer starts a new task, `null` when it does not
 * say: published by `NewTaskActionHost`. Only a new task opened now takes
 * it; a draft already open keeps the environment it was opened in, whatever
 * computer the composer moves to.
 */
const useNewTaskHostSpecStore = create<{
  readonly current: IntroDraftSpec | null;
}>()(() => ({ current: null }));

export function registerNewTaskHostSpec(
  spec: IntroDraftSpec | null,
): () => void {
  useNewTaskHostSpecStore.setState({ current: spec });
  return () => {
    if (useNewTaskHostSpecStore.getState().current === spec) {
      useNewTaskHostSpecStore.setState({ current: null });
    }
  };
}

/** A new task asked for before the shell published a target. */
let newTaskRequested: NewTaskOptions | null = null;

/** Drafts opened as a new task before the shell published a target. */
const draftsAwaitingNewTask = new Set<string>();

/**
 * How long a send from a new task whose environment is still provisional
 * waits for the environment directory to answer before it goes out under
 * what is known.
 */
export const NEW_TASK_SEND_HOLD_MS = 3_000;

/** Sends held for the directory to answer, released once it has. */
const heldSends = new Set<() => void>();

export function registerNewTaskTarget(target: NewTaskTarget): () => void {
  useNewTaskTargetStore.setState({ current: target });
  if (target.answered) {
    confirmProvisionalNewTasks(target.spec);
    for (const release of [...heldSends]) release();
  }
  for (const draftId of draftsAwaitingNewTask) markNewTask(draftId, target);
  draftsAwaitingNewTask.clear();
  const requested = newTaskRequested;
  if (requested !== null) {
    newTaskRequested = null;
    openNewTask(target, requested);
  }
  return () => {
    if (useNewTaskTargetStore.getState().current === target) {
      useNewTaskTargetStore.setState({ current: null });
    }
  };
}

function markNewTask(draftId: string, target: NewTaskTarget): void {
  const hostSpec = useNewTaskHostSpecStore.getState().current;
  markOpenedDraftAsNewTask(
    draftId,
    hostSpec ?? target.spec,
    hostSpec === null && !target.answered,
  );
}

/**
 * What a send from draft `draftId` waits for first: `null` to go at once,
 * else a promise that settles once the environment directory has answered
 * (the draft then has the answered environment) or after
 * {@link NEW_TASK_SEND_HOLD_MS}, when it goes out under what is known. Only a
 * new task whose environment the opener set provisionally waits, and only
 * while the directory has not answered.
 */
export function newTaskSendHold(draftId: string | null): Promise<void> | null {
  if (draftId === null) return null;
  const intro = useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === draftId)?.intro;
  if (intro?.provisional !== true) return null;
  if (useNewTaskTargetStore.getState().current?.answered === true) return null;
  return new Promise<void>((resolve) => {
    const release = (): void => {
      heldSends.delete(release);
      window.clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(release, NEW_TASK_SEND_HOLD_MS);
    heldSends.add(release);
  });
}

/**
 * Forget every request, draft and held send waiting for a target, and the
 * target itself: one test's module state is not the next one's. Held sends
 * are dropped, not released.
 */
export function __resetNewTaskActionsForTesting(): void {
  newTaskRequested = null;
  draftsAwaitingNewTask.clear();
  heldSends.clear();
  useNewTaskTargetStore.setState({ current: null });
  useNewTaskHostSpecStore.setState({ current: null });
}

/**
 * `replace`: the new task takes the place of the entry being left.
 * `environmentId`: the task list environment it starts in, or `null` for the
 * window's own (`NewTaskActionHost`: the composer's computer's environment,
 * else the list's first ticked one).
 */
export interface NewTaskOptions {
  readonly replace: boolean;
  readonly environmentId: string | null;
}

function openNewTask(target: NewTaskTarget, options: NewTaskOptions): void {
  const hostSpec = useNewTaskHostSpecStore.getState().current;
  let spec = hostSpec ?? target.spec;
  if (options.environmentId !== null) {
    const named = target.environments.find(
      (environment) => environment.id === options.environmentId,
    );
    // A place the person picked that the list no longer has opens nothing,
    // rather than somewhere they did not pick.
    if (named === undefined) return;
    spec = newTaskSpecIn(named);
  }
  // Only the first ticked environment is a guess before the directory
  // answers; a place the person or the composer's computer picked stays.
  const provisional =
    options.environmentId === null && hostSpec === null && !target.answered;
  openIntroDraft(
    target.navigate,
    spec,
    { replace: options.replace },
    provisional,
  );
  // A folded section draws only its selected task, so the draft's row needs it open.
  useSideTabStripStore.getState().setSectionFolded(spec.environment.id, false);
}

/**
 * Open the person's new task: a draft whose bot speaks first, under the
 * environment asked for, else the window's own (`NewTaskActionHost`). It opens at
 * once, so what is typed straight after reaches it; asked for before the app
 * shell has published where it starts, it opens as soon as it has.
 */
export function startNewTask(options: NewTaskOptions): void {
  const target = useNewTaskTargetStore.getState().current;
  if (target === null) {
    newTaskRequested = options;
    return;
  }
  openNewTask(target, options);
}

/**
 * Draft `draftId` was just opened as a new draft from outside the app's own
 * controls (the window opening on a new task, the end of onboarding): mark it
 * as a new task, whose bot speaks first, as soon as where it starts is known.
 */
export function markNewDraftAsNewTask(draftId: string): void {
  const target = useNewTaskTargetStore.getState().current;
  if (target === null) {
    draftsAwaitingNewTask.add(draftId);
    return;
  }
  markNewTask(draftId, target);
}

// A window landing on a new draft from outside these controls is a new task.
onNewDraftOpened(markNewDraftAsNewTask);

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
