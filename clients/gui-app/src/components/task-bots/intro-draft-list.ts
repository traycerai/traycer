import { useMemo } from "react";
import {
  TASK_LIST_BADGE_COLORS,
  TASK_LIST_PERSONAL_ID,
  type TaskListBadgeColor,
  type TaskListEnvironmentOption,
  type TaskListGroupInput,
  type TaskListModel,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import type {
  IntroDraftEnvironment,
  IntroDraftKind,
  IntroDraftSpec,
} from "./intro-drafts";

/** Where the list's New task and New factory start. */
export interface NewConversationTargets {
  readonly task: IntroDraftSpec;
  /** `null` when only Local is ticked: a factory can't be kept only on this computer. */
  readonly factory: IntroDraftSpec | null;
  /** The colour a new factory in an environment takes, from the list as drawn. */
  readonly factoryBadgeColor: (environmentId: string) => TaskListBadgeColor;
  /** The environment whose section lists a task, or `null`. */
  readonly taskEnvironmentId: (taskId: string) => string | null;
}

/**
 * A new task starts under the first ticked environment, and a new factory
 * under the first ticked one that is not Local: a task kept only on this
 * computer cannot be a factory. Whether the computer can make one is decided
 * where the factory is created.
 */
export function useNewConversationTargets(input: {
  readonly model: TaskListModel;
  readonly environments: readonly TaskListEnvironmentOption[];
  readonly tickedIds: ReadonlySet<string>;
}): NewConversationTargets {
  const { model, environments, tickedIds } = input;
  return useMemo(() => {
    const ticked = environments.filter((environment) =>
      tickedIds.has(environment.id),
    );
    const factoryEnvironment =
      ticked.find((environment) => environment.bucket !== "local") ?? null;
    const factoryBadgeColor = (environmentId: string): TaskListBadgeColor =>
      nextFactoryBadgeColor(
        factorySectionRows(model, environmentId).map((row) => row.badgeColor),
      );
    return {
      task: newTaskSpec(environments, tickedIds),
      factory:
        factoryEnvironment === null
          ? null
          : {
              kind: "factory",
              environment: introEnvironment(factoryEnvironment),
              badgeColor: factoryBadgeColor(factoryEnvironment.id),
            },
      factoryBadgeColor,
      taskEnvironmentId: (taskId) => listedTaskEnvironmentId(model, taskId),
    };
  }, [environments, model, tickedIds]);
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
  const taskEnvironment =
    environments.find((environment) => tickedIds.has(environment.id)) ??
    environments.find(
      (environment) => environment.id === TASK_LIST_PERSONAL_ID,
    ) ??
    null;
  return {
    kind: "task",
    environment:
      taskEnvironment === null
        ? PERSONAL_ENVIRONMENT
        : introEnvironment(taskEnvironment),
    badgeColor: null,
  };
}

/** The factories the list draws under `environmentId`. */
function factorySectionRows(
  model: TaskListModel,
  environmentId: string,
): readonly TaskListGroupInput[] {
  const key = draftSectionKey("factory", environmentId);
  return (
    model.categories
      .find((category) => category.kind === "factory")
      ?.sections.find((section) => section.key === key)?.rows ?? []
  );
}

function listedTaskEnvironmentId(
  model: TaskListModel,
  taskId: string,
): string | null {
  for (const category of model.categories) {
    for (const section of category.sections) {
      if (!section.rows.some((row) => row.id === taskId)) continue;
      const environmentId = section.key.slice(category.kind.length + 1);
      return environmentId === "shared" ? null : environmentId;
    }
  }
  return null;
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

/** The list section a row of `kind` under `environmentId` is drawn in. */
function draftSectionKey(kind: IntroDraftKind, environmentId: string): string {
  return `${kind}:${environmentId}`;
}
