import { create } from "zustand";
import type { TaskListGroupInput } from "@/components/layout/tabs/side-strip/task-list-grouping";

/**
 * The task list's "new" gestures, callable from anything in the side column:
 * the category plus buttons, the task panel's Bots plus, a bot card's corner
 * plus and a row's context menu.
 *
 * The task list mounts the component that carries them out
 * (`NewConversationActionsHost`). While it is not mounted, as when the
 * column is collapsed, these do nothing; every control that calls them is in
 * that column.
 */
export interface NewConversationActions {
  readonly startNewTask: () => void;
  readonly startNewFactory: () => void;
  readonly startNewBot: (taskId: string) => void;
  readonly makeTaskAFactory: (taskId: string) => void;
}

let current: NewConversationActions | null = null;

export function registerNewConversationActions(
  actions: NewConversationActions,
): () => void {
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

/** Add a bot to `taskId` and open it as a tab, opening the task first if needed. */
export function startNewBot(taskId: string): void {
  current?.startNewBot(taskId);
}

/** Ask whether `taskId` should become a factory. */
export function makeTaskAFactory(taskId: string): void {
  current?.makeTaskAFactory(taskId);
}

interface FactoryOfferState {
  /** Whether the list's host can make a task a factory. */
  readonly offered: boolean;
}

const useFactoryOfferStore = create<FactoryOfferState>()(() => ({
  offered: false,
}));

export function setMakeFactoryOffered(offered: boolean): void {
  useFactoryOfferStore.setState({ offered });
}

/**
 * The row's "Make this task a factory", or `null` where it is not offered: a
 * host that cannot make one, a task that already is one, a task kept only on
 * this computer, which the host refuses, and a phase.
 */
export function useMakeTaskAFactoryAction(
  row: TaskListGroupInput,
): (() => void) | null {
  const offered = useFactoryOfferStore((state) => state.offered);
  if (!offered) return null;
  if (row.kind === "factory" || row.homeLocal || row.taskType !== "epic") {
    return null;
  }
  return () => {
    makeTaskAFactory(row.id);
  };
}
