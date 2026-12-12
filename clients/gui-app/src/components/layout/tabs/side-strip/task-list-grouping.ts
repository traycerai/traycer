import type {
  TaskAppearance,
  TaskKind,
} from "@traycer/protocol/host/epic/task-kind";
import type {
  AccessType,
  ListTaskLight,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import { epicDisplayTitle, displayTitle } from "@/lib/display-title";
import { hostNameFromLabel } from "@/lib/host/host-name";

/** Switcher id of the person's own environment. Stable across directory ids. */
export const TASK_LIST_PERSONAL_ID = "personal";
/**
 * Switcher id of the tasks kept only on computer `hostId`, which no
 * environment holds yet: one group per computer. Not a directory row.
 */
export function localEnvironmentId(hostId: string): string {
  return `local:${hostId}`;
}

/**
 * What a computer's group calls its computer, mid-sentence: the host's name
 * as the host pickers name it, on one line (a line break a name was
 * registered with reads as a space), or "the host" while it has none.
 */
export function computerGroupName(
  label: string | null,
  hostId: string,
): string {
  return hostNameFromLabel(
    label === null
      ? null
      : label.replace(/\s*[\n\v\f\r\u0085\u2028\u2029]+\s*/g, " ").trim(),
    hostId,
  );
}

const SHARED_HEADING = "Shared with me";
/** The shared group's id among the groups the list draws; no environment's id. */
const SHARED_GROUP_ID = "shared";

export type TaskListBucket = "personal" | "team" | "local";

/** The factory tile colours the app draws, in the order new factories take them. */
export const TASK_LIST_BADGE_COLORS = [
  "blue",
  "green",
  "amber",
  "purple",
  "pink",
  "red",
] as const;

export type TaskListBadgeColor = (typeof TASK_LIST_BADGE_COLORS)[number];

/** The look a factory with tile `color` is saved with; this build draws no mascot. */
export function factoryAppearance(
  color: TaskListBadgeColor | null,
): TaskAppearance | null {
  return color === null ? null : { color, mascot: null };
}

export interface TaskListEnvironmentOption {
  readonly id: string;
  /** Directory id, when this row came from `environment.list`. */
  readonly directoryId: string | null;
  readonly ownerId: string | null;
  readonly bucket: TaskListBucket;
  readonly label: string;
  /** The computer of a group of computer-only tasks; `null` for any other. */
  readonly hostId: string | null;
}

/** A computer with a group of tasks kept only on it, and its name. */
export interface TaskListLocalHost {
  readonly hostId: string;
  readonly label: string;
}

/** One list row, already reduced to the fields grouping reads. */
export interface TaskListGroupInput {
  readonly id: string;
  readonly taskType: "epic" | "phase";
  readonly title: string;
  readonly recentAt: number;
  /**
   * None until a read names the kind. The row then draws as a task, and no
   * change of kind is offered on it.
   */
  readonly kind: TaskKind | null;
  /** None when the row names no colour the app draws. Not drawn by the list itself. */
  readonly badgeColor: TaskListBadgeColor | null;
  readonly ownerEnvironmentId: string | undefined;
  /** Display destination of a new task until its first cloud sync. */
  readonly syncingEnvironmentId?: string;
  readonly accessType: AccessType | undefined;
  readonly permissionUserId: string | undefined;
  readonly organizationId: string | undefined;
  /** Who created the task, when the row says. */
  readonly creatorId: string | null;
  /** The task is kept only on a computer, not in the cloud. */
  readonly homeLocal: boolean;
  /**
   * The computer that keeps it, which files it in that computer's group;
   * `null` while no host has said which, which files it under Personal.
   */
  readonly localHostId: string | null;
}

export interface TaskListSection<
  Row extends TaskListGroupInput = TaskListGroupInput,
> {
  readonly key: string;
  /** `null` when the list shows no environment headings. */
  readonly heading: string | null;
  /** The computer of a group of computer-only tasks; `null` for any other. */
  readonly hostId: string | null;
  readonly rows: readonly Row[];
}

export interface TaskListCategory<
  Row extends TaskListGroupInput = TaskListGroupInput,
> {
  readonly kind: "factory" | "task";
  readonly count: number;
  readonly sections: readonly TaskListSection<Row>[];
}

export interface TaskListModel<
  Row extends TaskListGroupInput = TaskListGroupInput,
> {
  /**
   * Environment sub-headings. Hidden only while every listed task is in one
   * group (Factories and Tasks together, "Shared with me" a group of its own,
   * under Personal) that the switcher has ticked, so the switcher already
   * says whose tasks these are. A group drawn only for the open task, from an
   * environment the switcher has not ticked, keeps its name. A computer's
   * group alone keeps its heading, which names the computer and says when it
   * cannot answer, unless the switcher ticks that computer alone.
   */
  readonly showEnvironmentHeadings: boolean;
  readonly categories: readonly TaskListCategory<Row>[];
}

/** A group the list draws a section for: the environment it is in, and its computer. */
interface DrawnGroup {
  readonly environmentId: string;
  readonly hostId: string | null;
}

interface Placement {
  readonly environmentId: string;
  readonly shared: boolean;
}

/**
 * Personal, then each team, then a group for each computer that keeps tasks
 * only on itself, named by that computer.
 */
export function taskListEnvironments(
  directory: readonly EnvironmentDescriptorV11[],
  localHosts: readonly TaskListLocalHost[],
): readonly TaskListEnvironmentOption[] {
  const personal = directory.find(
    (environment) => environment.kind === "personal",
  );
  const teams = directory.filter((environment) => environment.kind === "team");
  const options: TaskListEnvironmentOption[] = [
    {
      id: TASK_LIST_PERSONAL_ID,
      directoryId: personal?.environmentId ?? null,
      ownerId: personal?.ownerId ?? null,
      bucket: "personal",
      label: personal?.label ?? "Personal",
      hostId: null,
    },
  ];
  teams.forEach((environment) => {
    options.push({
      id: environment.environmentId,
      directoryId: environment.environmentId,
      ownerId: environment.ownerId,
      bucket: "team",
      label: environment.label,
      hostId: null,
    });
  });
  for (const host of localHosts) {
    options.push({
      id: localEnvironmentId(host.hostId),
      directoryId: null,
      ownerId: null,
      bucket: "local",
      label: host.label,
      hostId: host.hostId,
    });
  }
  return options;
}

/**
 * Ids the person has not unticked. A team that appears later starts ticked,
 * and a set left with none ticked, from a team that went away, ticks every one.
 */
export function tickedEnvironmentIds(
  environments: readonly TaskListEnvironmentOption[],
  excludedIds: readonly string[],
): ReadonlySet<string> {
  const excluded = new Set(excludedIds);
  const ids = environments.map((environment) => environment.id);
  const ticked = ids.filter((id) => !excluded.has(id));
  return new Set(ticked.length > 0 ? ticked : ids);
}

/**
 * What the switcher says: "All", the one environment's name, or how many,
 * since several names do not fit; its menu says which.
 */
export function environmentSwitchLabel(
  environments: readonly TaskListEnvironmentOption[],
  ticked: ReadonlySet<string>,
): string {
  const picked = environments.filter((environment) =>
    ticked.has(environment.id),
  );
  if (picked.length === environments.length) return "All";
  if (picked.length === 1) return picked[0]?.label ?? "All";
  return `${String(picked.length)} environments`;
}

/**
 * Group the rows under the ticked environments.
 *
 * A row with an owner environment goes there. Otherwise an organization
 * permission goes to the team whose owner id is that organization. A new
 * task stays in the environment it was sent to during its first sync.
 * Other local homes go to the computer's group, and a direct permission for the
 * viewer, or no permission on a task the viewer created, goes to Personal.
 * Anything else is under "Shared with me", after every environment.
 *
 * An owner id that is not in the directory falls through, so the row is not
 * dropped on a directory the client has not read yet.
 *
 * The open task stays listed when its environment is unticked: that
 * environment then shows as if ticked, holding just that row.
 *
 * Each section keeps the rows in the order they came in.
 *
 * A list whose tasks are all in one ticked group names no group: an
 * environment ticked with no tasks draws nothing, so it does not count.
 */
export function groupTaskList<Row extends TaskListGroupInput>(input: {
  readonly rows: readonly Row[];
  readonly environments: readonly TaskListEnvironmentOption[];
  readonly viewerId: string | null;
  readonly tickedIds: ReadonlySet<string>;
  readonly openTaskId: string | null;
}): TaskListModel<Row> {
  const { rows, environments, viewerId, tickedIds, openTaskId } = input;
  const factoryRows: Row[] = [];
  const taskRows: Row[] = [];
  for (const row of rows) {
    const placement = placementOf(row, environments, viewerId);
    if (!tickedIds.has(placement.environmentId) && row.id !== openTaskId) {
      continue;
    }
    if (row.kind === "factory") factoryRows.push(row);
    else taskRows.push(row);
  }
  const groups = new Map<string, DrawnGroup>();
  const categories = [
    categoryOf({
      kind: "factory",
      rows: factoryRows,
      environments,
      viewerId,
      groups,
    }),
    categoryOf({
      kind: "task",
      rows: taskRows,
      environments,
      viewerId,
      groups,
    }),
  ];
  const showEnvironmentHeadings =
    groups.size > 1 ||
    [...groups.values()].some(
      (group) =>
        !tickedIds.has(group.environmentId) ||
        (group.hostId !== null && tickedIds.size > 1),
    );
  if (showEnvironmentHeadings) return { showEnvironmentHeadings, categories };
  return {
    showEnvironmentHeadings,
    categories: categories.map((category) => ({
      ...category,
      sections: category.sections.map((section) => ({
        ...section,
        heading: null,
      })),
    })),
  };
}

export function groupInputFromTask(
  task: ListTaskLight,
): TaskListGroupInput | null {
  const epic = task.epic?.light ?? null;
  if (epic !== null) return groupInputFromEpic(task, epic);
  const phase = task.phase?.light ?? null;
  if (phase !== null) return groupInputFromPhase(task, phase);
  return null;
}

/** The id of a task the list never shows: one archived or deleted. */
export function hiddenTaskId(task: ListTaskLight): string | null {
  const epic = task.epic?.light ?? null;
  if (epic !== null) return hiddenStatus(epic.status) ? epic.id : null;
  const phase = task.phase?.light ?? null;
  if (phase !== null) return hiddenStatus(phase.status) ? phase.id : null;
  return null;
}

/** Where a row goes when no read has placed it: an environment of the list. */
export interface TaskListPlacementTarget {
  readonly bucket: TaskListBucket;
  /** The directory id of a team's environment, which is its switcher id. */
  readonly id: string;
  /** The team that owns a team's environment. */
  readonly ownerId: string | null;
  /** The computer of a computer-only group. */
  readonly hostId: string | null;
}

/**
 * A row placed under `environment` by its own say: a draft, a tab that is not
 * a task, or a task no read has answered for yet. A team's row names the
 * team's environment, a local one is the computer's own group, and a
 * personal one is the viewer's own. `recentAt` is 0, which no row draws as a
 * time.
 */
export function groupInputInEnvironment(input: {
  readonly id: string;
  readonly title: string;
  readonly kind: TaskKind | null;
  readonly environment: TaskListPlacementTarget;
  readonly viewerId: string | null;
}): TaskListGroupInput {
  const { environment, viewerId } = input;
  const team = environment.bucket === "team";
  const personal = environment.bucket === "personal";
  return {
    id: input.id,
    taskType: "epic",
    title: input.title,
    recentAt: 0,
    kind: input.kind,
    badgeColor: null,
    ownerEnvironmentId: team ? environment.id : undefined,
    accessType: accessTypeIn(environment.bucket),
    permissionUserId: personal && viewerId !== null ? viewerId : undefined,
    organizationId: team ? (environment.ownerId ?? undefined) : undefined,
    creatorId: viewerId,
    homeLocal: environment.bucket === "local",
    localHostId: environment.bucket === "local" ? environment.hostId : null,
  };
}

function accessTypeIn(bucket: TaskListBucket): AccessType | undefined {
  if (bucket === "personal") return "direct";
  if (bucket === "team") return "organization";
  return undefined;
}

function categoryOf<Row extends TaskListGroupInput>(input: {
  readonly kind: "factory" | "task";
  readonly rows: readonly Row[];
  readonly environments: readonly TaskListEnvironmentOption[];
  readonly viewerId: string | null;
  /** Each group a section is drawn for, by id; filled here. */
  readonly groups: Map<string, DrawnGroup>;
}): TaskListCategory<Row> {
  const { kind, rows, environments, viewerId, groups } = input;
  const sections: TaskListSection<Row>[] = [];
  const shared: Row[] = [];
  for (const environment of environments) {
    const own: Row[] = [];
    for (const row of rows) {
      const placement = placementOf(row, environments, viewerId);
      if (placement.environmentId !== environment.id) continue;
      if (placement.shared) shared.push(row);
      else own.push(row);
    }
    if (own.length > 0) {
      groups.set(environment.id, {
        environmentId: environment.id,
        hostId: environment.hostId,
      });
      sections.push({
        key: `${kind}:${environment.id}`,
        heading: environment.label,
        hostId: environment.hostId,
        rows: own,
      });
    }
  }
  if (shared.length > 0) {
    groups.set(SHARED_GROUP_ID, {
      environmentId: TASK_LIST_PERSONAL_ID,
      hostId: null,
    });
    sections.push({
      key: `${kind}:shared`,
      heading: SHARED_HEADING,
      hostId: null,
      rows: shared,
    });
  }
  return { kind, count: rows.length, sections };
}

/** The list group for a task owner. A null team means Personal. */
export function taskOwnerEnvironmentId(
  environments: readonly TaskListEnvironmentOption[],
  teamId: string | null,
): string | undefined {
  if (teamId === null) return TASK_LIST_PERSONAL_ID;
  return environments.find(
    (environment) =>
      environment.bucket === "team" && environment.ownerId === teamId,
  )?.id;
}

function placementOf(
  row: TaskListGroupInput,
  environments: readonly TaskListEnvironmentOption[],
  viewerId: string | null,
): Placement {
  if (row.ownerEnvironmentId !== undefined) {
    const owned = environments.find(
      (environment) => environment.directoryId === row.ownerEnvironmentId,
    );
    if (owned !== undefined) {
      return { environmentId: owned.id, shared: false };
    }
  }
  if (row.accessType === "organization" && row.organizationId !== undefined) {
    const environmentId = taskOwnerEnvironmentId(
      environments,
      row.organizationId,
    );
    if (environmentId !== undefined) return { environmentId, shared: false };
  }
  if (row.syncingEnvironmentId !== undefined) {
    return { environmentId: row.syncingEnvironmentId, shared: false };
  }
  if (row.homeLocal && row.localHostId !== null) {
    return {
      environmentId: localEnvironmentId(row.localHostId),
      shared: false,
    };
  }
  if (
    viewerId !== null &&
    ((row.accessType === "direct" && row.permissionUserId === viewerId) ||
      (row.accessType === undefined && row.creatorId === viewerId))
  ) {
    return { environmentId: TASK_LIST_PERSONAL_ID, shared: false };
  }
  return { environmentId: TASK_LIST_PERSONAL_ID, shared: true };
}

function groupInputFromEpic(
  task: ListTaskLight,
  epic: NonNullable<NonNullable<ListTaskLight["epic"]>["light"]>,
): TaskListGroupInput | null {
  if (hiddenStatus(epic.status)) return null;
  return {
    id: epic.id,
    taskType: "epic",
    title: epicDisplayTitle(epic),
    recentAt: task.recentAt ?? epic.updatedAt,
    ...rowFields(task),
    accessType: task.epic?.permission?.accessType,
    permissionUserId: task.epic?.permission?.userId,
    organizationId: task.epic?.permission?.organizationId,
    creatorId: nonEmpty(epic.createdBy),
  };
}

function groupInputFromPhase(
  task: ListTaskLight,
  phase: NonNullable<NonNullable<ListTaskLight["phase"]>["light"]>,
): TaskListGroupInput | null {
  if (hiddenStatus(phase.status)) return null;
  return {
    id: phase.id,
    taskType: "phase",
    title: displayTitle(phase.title, "phase"),
    recentAt: task.recentAt ?? phase.updatedAt,
    ...rowFields(task),
    accessType: task.phase?.permission?.accessType,
    permissionUserId: task.phase?.permission?.userId,
    organizationId: task.phase?.permission?.organizationId,
    creatorId: nonEmpty(phase.createdBy),
  };
}

/**
 * The row as the app reads it. A row from a host or server that predates the
 * kind names none; a colour the app has no tile for draws as none.
 */
function rowFields(task: ListTaskLight): {
  readonly kind: TaskKind | null;
  readonly badgeColor: TaskListBadgeColor | null;
  readonly ownerEnvironmentId: string | undefined;
  readonly homeLocal: boolean;
  readonly localHostId: string | null;
} {
  const color = task.appearance?.color ?? null;
  return {
    kind: task.kind ?? null,
    badgeColor: TASK_LIST_BADGE_COLORS.find((drawn) => drawn === color) ?? null,
    ownerEnvironmentId: task.ownerEnvironmentId,
    homeLocal: task.home === "local",
    // A listing does not say which computer; the task's own host does.
    localHostId: null,
  };
}

function nonEmpty(value: string | null | undefined): string | null {
  return value !== undefined && value !== null && value.length > 0
    ? value
    : null;
}

function hiddenStatus(status: string): boolean {
  return status === "archived" || status === "deleted";
}
