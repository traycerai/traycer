import { useMemo } from "react";
import {
  TASK_LIST_BADGE_COLORS,
  TASK_LIST_PERSONAL_ID,
  TASK_LIST_SHARED_KEY,
  type TaskListBadgeColor,
  type TaskListEnvironmentOption,
  type TaskListModel,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import type { IntroDraftEnvironment, IntroDraftSpec } from "./intro-drafts";

/** What the task list says about the tasks it lists. */
export interface NewConversationTargets {
  /** The colour a task made a factory in an environment takes, from the list as drawn. */
  readonly factoryBadgeColor: (environmentId: string) => TaskListBadgeColor;
  /** The environment whose section lists a task, or `null`. */
  readonly taskEnvironmentId: (taskId: string) => string | null;
}

export function useNewConversationTargets(
  model: TaskListModel,
): NewConversationTargets {
  return useMemo(
    () => ({
      factoryBadgeColor: (environmentId) =>
        nextFactoryBadgeColor(
          (
            model.sections.find((section) => section.key === environmentId)
              ?.factories ?? []
          ).map((row) => row.badgeColor),
        ),
      taskEnvironmentId: (taskId) => listedTaskEnvironmentId(model, taskId),
    }),
    [model],
  );
}

/**
 * Where a new task starts: the first ticked environment, else Personal. Read
 * from the environments and the ticks alone, so every way of starting a new
 * task reads it, with or without the list on screen.
 */
export function newTaskSpec(
  environments: readonly TaskListEnvironmentOption[],
  tickedIds: ReadonlySet<string>,
): IntroDraftSpec {
  return newTaskSpecIn(
    environments.find((environment) => tickedIds.has(environment.id)) ??
      environments.find(
        (environment) => environment.id === TASK_LIST_PERSONAL_ID,
      ) ??
      null,
  );
}

/** A new task under `taskEnvironment`, or under Personal for `null`. */
export function newTaskSpecIn(
  taskEnvironment: TaskListEnvironmentOption | null,
): IntroDraftSpec {
  return {
    kind: "task",
    environment:
      taskEnvironment === null
        ? PERSONAL_ENVIRONMENT
        : introEnvironment(taskEnvironment),
    badgeColor: null,
  };
}

function listedTaskEnvironmentId(
  model: TaskListModel,
  taskId: string,
): string | null {
  const section = model.sections.find(
    (candidate) =>
      candidate.factories.some((row) => row.id === taskId) ||
      candidate.tasks.some((row) => row.id === taskId),
  );
  return section === undefined || section.key === TASK_LIST_SHARED_KEY
    ? null
    : section.key;
}

/**
 * The first colour no listed factory uses, so a new factory reads apart from
 * the others. With all six taken it cycles by count.
 */
export function nextFactoryBadgeColor(
  taken: ReadonlyArray<TaskListBadgeColor | null>,
): TaskListBadgeColor {
  const used = new Set(taken);
  const free = TASK_LIST_BADGE_COLORS.find((color) => !used.has(color));
  if (free !== undefined) return free;
  return TASK_LIST_BADGE_COLORS[taken.length % TASK_LIST_BADGE_COLORS.length];
}

const PERSONAL_ENVIRONMENT: IntroDraftEnvironment = {
  id: TASK_LIST_PERSONAL_ID,
  bucket: "personal",
  ownerId: null,
  hostId: null,
};

function introEnvironment(
  environment: TaskListEnvironmentOption,
): IntroDraftEnvironment {
  return {
    id: environment.id,
    bucket: environment.bucket,
    ownerId: environment.ownerId,
    hostId: environment.hostId,
  };
}
