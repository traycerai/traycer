import { useMemo } from "react";
import {
  TASK_LIST_PERSONAL_ID,
  type TaskListBadgeColor,
  type TaskListCategory,
  type TaskListEnvironmentOption,
  type TaskListGroupInput,
  type TaskListModel,
  type TaskListSection,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import {
  useOpenIntroDrafts,
  type IntroDraft,
  type IntroDraftEnvironment,
  type IntroDraftKind,
  type IntroDraftSpec,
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
    const taskEnvironment =
      ticked.at(0) ??
      environments.find(
        (environment) => environment.id === TASK_LIST_PERSONAL_ID,
      ) ??
      null;
    const factoryEnvironment =
      ticked.find((environment) => environment.bucket !== "local") ?? null;
    const factoryBadgeColor = (environmentId: string): TaskListBadgeColor =>
      nextFactoryBadgeColor(
        factorySectionRows(model, environmentId).map((row) => row.badgeColor),
      );
    return {
      task: {
        kind: "task",
        environment:
          taskEnvironment === null
            ? PERSONAL_ENVIRONMENT
            : introEnvironment(taskEnvironment),
        badgeColor: null,
      },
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

/** The six colours a factory takes, in the order a new factory is given one. */
const FACTORY_BADGE_COLORS: readonly TaskListBadgeColor[] = [
  "blue",
  "green",
  "amber",
  "purple",
  "pink",
  "red",
];

/**
 * The first colour no listed factory uses, so a new factory reads apart from
 * the others. With all six taken it cycles by count.
 */
export function nextFactoryBadgeColor(
  taken: ReadonlyArray<TaskListBadgeColor | null>,
): TaskListBadgeColor {
  const used = new Set(taken);
  const free = FACTORY_BADGE_COLORS.find((color) => !used.has(color));
  if (free !== undefined) return free;
  return FACTORY_BADGE_COLORS[taken.length % FACTORY_BADGE_COLORS.length];
}

const PERSONAL_ENVIRONMENT: IntroDraftEnvironment = {
  id: TASK_LIST_PERSONAL_ID,
  bucket: "personal",
  ownerId: null,
};

function introEnvironment(
  environment: TaskListEnvironmentOption,
): IntroDraftEnvironment {
  return {
    id: environment.id,
    bucket: environment.bucket,
    ownerId: environment.ownerId,
  };
}

/**
 * The list as drawn: a section for each open new-task or new-factory draft
 * whose environment has no rows yet, so the draft's row has somewhere to go.
 * An open draft is drawn whatever is ticked, as the open task is.
 */
export function useIntroDraftListModel(input: {
  readonly model: TaskListModel;
  readonly environments: readonly TaskListEnvironmentOption[];
}): TaskListModel {
  const { model, environments } = input;
  const drafts = useOpenIntroDrafts();
  return useMemo(() => {
    if (drafts.length === 0) return model;
    return {
      ...model,
      categories: model.categories.map((category) =>
        withDraftSections(category, drafts, environments, model),
      ),
    };
  }, [drafts, environments, model]);
}

function withDraftSections(
  category: TaskListCategory,
  drafts: readonly IntroDraft[],
  environments: readonly TaskListEnvironmentOption[],
  model: TaskListModel,
): TaskListCategory {
  let sections = category.sections;
  for (const draft of drafts) {
    if (draft.kind !== category.kind) continue;
    const key = draftSectionKey(draft.kind, draft.environment.id);
    if (sections.some((section) => section.key === key)) continue;
    const environment = environments.find(
      (candidate) => candidate.id === draft.environment.id,
    );
    if (environment === undefined) continue;
    const section: TaskListSection = {
      key,
      heading: model.showEnvironmentHeadings ? environment.label : null,
      dotClass: model.showEnvironmentHeadings ? environment.dotClass : null,
      rows: [],
    };
    const order = environments.indexOf(environment);
    const at = sections.findIndex(
      (existing) => sectionOrder(existing, category.kind, environments) > order,
    );
    sections =
      at === -1
        ? [...sections, section]
        : [...sections.slice(0, at), section, ...sections.slice(at)];
  }
  return sections === category.sections ? category : { ...category, sections };
}

/**
 * A section's environment position. Grouping keys sections
 * `kind:environment[:shared]`, and `kind:shared` for Shared with me, which
 * stays after every environment.
 */
function sectionOrder(
  section: TaskListSection,
  kind: IntroDraftKind,
  environments: readonly TaskListEnvironmentOption[],
): number {
  const rest = section.key.slice(kind.length + 1);
  if (rest === "shared") return environments.length;
  const environmentId = rest.endsWith(":shared")
    ? rest.slice(0, -":shared".length)
    : rest;
  return environments.findIndex(
    (environment) => environment.id === environmentId,
  );
}

/** The list section an intro draft's row is drawn in. */
export function draftSectionKey(
  kind: IntroDraftKind,
  environmentId: string,
): string {
  return `${kind}:${environmentId}`;
}
