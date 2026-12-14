import { useMemo } from "react";
import {
  TASK_LIST_BADGE_COLORS,
  TASK_LIST_PERSONAL_ID,
  TASK_LIST_SHARED_KEY,
  type TaskListBadgeColor,
  type TaskListEnvironmentOption,
  type TaskListModel,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import type { HostOwnerRead } from "@/hooks/sandboxes/use-on-team-sandbox";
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

/**
 * Where a new task starts when nothing names a place: the environment of the
 * composer's computer, read from who owns it (`hostOwner`, `null` while not
 * known). A team's computer starts it under that team, its ticked
 * environment first; the person's own computer under Personal. Anything
 * else, a team the list does not have included, falls back to
 * {@link newTaskSpec}.
 */
export function newTaskSpecOnHost(
  environments: readonly TaskListEnvironmentOption[],
  tickedIds: ReadonlySet<string>,
  hostOwner: HostOwnerRead | null,
  userId: string | null,
): IntroDraftSpec {
  if (hostOwner?.kind === "user" && hostOwner.id === userId) {
    return newTaskSpecIn(
      environments.find(
        (environment) => environment.id === TASK_LIST_PERSONAL_ID,
      ) ?? null,
    );
  }
  if (hostOwner?.kind === "team") {
    const teams = environments.filter(
      (environment) =>
        environment.bucket === "team" && environment.ownerId === hostOwner.id,
    );
    const team =
      teams.find((environment) => tickedIds.has(environment.id)) ?? teams.at(0);
    if (team !== undefined) return newTaskSpecIn(team);
  }
  return newTaskSpec(environments, tickedIds);
}

/** A new task under `taskEnvironment`, or under Personal for `null`. */
export function newTaskSpecIn(
  taskEnvironment: TaskListEnvironmentOption | null,
): IntroDraftSpec {
  return {
    environment:
      taskEnvironment === null
        ? PERSONAL_ENVIRONMENT
        : introEnvironment(taskEnvironment),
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
