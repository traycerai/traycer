import { useMemo } from "react";
import {
  TASK_LIST_BADGE_COLORS,
  TASK_LIST_PERSONAL_ID,
  TASK_LIST_SHARED_KEY,
  type TaskListBadgeColor,
  type TaskListEnvironmentOption,
  type TaskListSection,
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

/**
 * What the list says about its tasks, from `environmentSections`: each listed
 * row under its environment, whatever grouping is drawn.
 */
export function useNewConversationTargets(
  environmentSections: readonly TaskListSection[],
): NewConversationTargets {
  return useMemo(
    () => ({
      factoryBadgeColor: (environmentId) =>
        nextFactoryBadgeColor(
          (
            environmentSections.find((section) => section.key === environmentId)
              ?.factories ?? []
          ).map((row) => row.badgeColor),
        ),
      taskEnvironmentId: (taskId) =>
        listedTaskEnvironmentId(environmentSections, taskId),
    }),
    [environmentSections],
  );
}

/**
 * Where a new task starts when the composer's computer does not say:
 * Personal. Read from the environments alone, so every way of starting a new
 * task reads it, with or without the list on screen.
 */
export function newTaskSpec(
  environments: readonly TaskListEnvironmentOption[],
): IntroDraftSpec {
  return newTaskSpecIn(personalOf(environments));
}

/**
 * Where the composer's computer would start a new task, read from who owns it
 * (`hostOwner`, `null` while not known): a team's computer under that team;
 * the person's own computer under Personal. `null` when the computer does
 * not say: its owner is not known, it is someone else's, or the list has no
 * environment for its team.
 */
export function hostNewTaskSpec(
  environments: readonly TaskListEnvironmentOption[],
  hostOwner: HostOwnerRead | null,
  userId: string | null,
): IntroDraftSpec | null {
  if (hostOwner?.kind === "user" && hostOwner.id === userId) {
    return newTaskSpecIn(personalOf(environments));
  }
  if (hostOwner?.kind !== "team") return null;
  const team = environments.find(
    (environment) =>
      environment.bucket === "team" && environment.ownerId === hostOwner.id,
  );
  return team === undefined ? null : newTaskSpecIn(team);
}

function personalOf(
  environments: readonly TaskListEnvironmentOption[],
): TaskListEnvironmentOption | null {
  return (
    environments.find(
      (environment) => environment.id === TASK_LIST_PERSONAL_ID,
    ) ?? null
  );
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
  environmentSections: readonly TaskListSection[],
  taskId: string,
): string | null {
  const section = environmentSections.find(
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
