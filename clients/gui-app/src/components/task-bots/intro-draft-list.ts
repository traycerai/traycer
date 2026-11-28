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
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import {
  useOpenIntroDrafts,
  type IntroDraft,
  type IntroDraftEnvironment,
  type IntroDraftKind,
  type IntroDraftSpec,
} from "./intro-drafts";

/** Where the list's New task and New factory start, and what the list offers. */
export interface NewConversationTargets {
  readonly task: IntroDraftSpec;
  /** `null` when no factory can be made: the host cannot, or only Local is ticked. */
  readonly factory: IntroDraftSpec | null;
  /** Whether the list's host can make a task a factory. */
  readonly makeFactoryOffered: boolean;
}

/**
 * A new task starts under the first ticked environment, and a new factory
 * under the first ticked one that is not Local: a task kept only on this
 * computer cannot be a factory.
 */
export function useNewConversationTargets(input: {
  readonly rows: readonly TaskListGroupInput[];
  readonly environments: readonly TaskListEnvironmentOption[];
  readonly tickedIds: ReadonlySet<string>;
  readonly listHostId: string | null;
}): NewConversationTargets {
  const { rows, environments, tickedIds, listHostId } = input;
  const makeFactoryOffered = useHostSupportsMethod(
    listHostId,
    "epic.setTaskKind",
  );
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
    const badgeColor = nextFactoryBadgeColor(
      rows.filter((row) => row.kind === "factory").map((row) => row.badgeColor),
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
        makeFactoryOffered && factoryEnvironment !== null
          ? {
              kind: "factory",
              environment: introEnvironment(factoryEnvironment),
              badgeColor,
            }
          : null,
      makeFactoryOffered,
    };
  }, [environments, makeFactoryOffered, rows, tickedIds]);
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
 */
export function useIntroDraftListModel(input: {
  readonly model: TaskListModel;
  readonly environments: readonly TaskListEnvironmentOption[];
  readonly tickedIds: ReadonlySet<string>;
}): TaskListModel {
  const { model, environments, tickedIds } = input;
  const drafts = useOpenIntroDrafts();
  return useMemo(() => {
    const shown = drafts.filter((draft) => tickedIds.has(draft.environment.id));
    if (shown.length === 0) return model;
    return {
      ...model,
      categories: model.categories.map((category) =>
        withDraftSections(category, shown, environments, model),
      ),
    };
  }, [drafts, environments, model, tickedIds]);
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
