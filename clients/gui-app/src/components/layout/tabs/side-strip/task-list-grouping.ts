import type {
  AccessType,
  ListTaskLight,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import { epicDisplayTitle, displayTitle } from "@/lib/display-title";

/** Switcher id of the person's own environment. Stable across directory ids. */
export const TASK_LIST_PERSONAL_ID = "personal";
/** Switcher id of this device's local tasks. Not a directory row. */
export const TASK_LIST_LOCAL_ID = "local";

const SHARED_HEADING = "Shared with me";

const TEAM_DOT_CLASSES = [
  "bg-info",
  "bg-success",
  "bg-warning",
  "bg-foreground/40",
] as const;

export type TaskListBucket = "personal" | "team" | "local";

/** Colours a row may name. */
export type TaskListBadgeColor = NonNullable<ListTaskLight["badgeColor"]>;

export interface TaskListEnvironmentOption {
  readonly id: string;
  /** Directory id, when this row came from `environment.list`. */
  readonly directoryId: string | null;
  readonly ownerId: string | null;
  readonly bucket: TaskListBucket;
  readonly label: string;
  readonly dotClass: string;
}

/**
 * One list row, already reduced to the fields grouping reads.
 *
 * `kind` is required and may be `undefined`: a row from a host that predates
 * it has none, and an absent kind is a task. A factory is only a row that says so.
 */
export interface TaskListGroupInput {
  readonly id: string;
  readonly taskType: "epic" | "phase";
  readonly title: string;
  readonly recentAt: number;
  readonly kind: "task" | "factory" | undefined;
  /** None when the row does not name one. Not drawn by the list itself. */
  readonly badgeColor: TaskListBadgeColor | null;
  /** The chat a row points at, when it names one. Not drawn by the list itself. */
  readonly contactChatId: string | null;
  /** The row's own summary sentence, when the list carried one. */
  readonly statusLine: string | null;
  readonly ownerEnvironmentId: string | undefined;
  readonly accessType: AccessType | undefined;
  readonly permissionUserId: string | undefined;
  readonly organizationId: string | undefined;
  /** Who created the task, when the row says. */
  readonly creatorId: string | null;
  readonly homeLocal: boolean;
}

export interface TaskListSection<
  Row extends TaskListGroupInput = TaskListGroupInput,
> {
  readonly key: string;
  /** Hidden when the tick set names exactly one environment. */
  readonly heading: string | null;
  readonly dotClass: string | null;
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
  /** Environment sub-headings, hidden when exactly one environment is ticked. */
  readonly showEnvironmentHeadings: boolean;
  readonly categories: readonly TaskListCategory<Row>[];
}

interface Placement {
  readonly environmentId: string;
  readonly shared: boolean;
}

/** Personal, then each team, then Local. Local is always present. */
export function taskListEnvironments(
  directory: readonly EnvironmentDescriptorV11[],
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
      dotClass: "bg-info",
    },
  ];
  teams.forEach((environment, index) => {
    options.push({
      id: environment.environmentId,
      directoryId: environment.environmentId,
      ownerId: environment.ownerId,
      bucket: "team",
      label: environment.label,
      dotClass:
        TEAM_DOT_CLASSES[index % TEAM_DOT_CLASSES.length] ?? "bg-foreground/40",
    });
  });
  options.push({
    id: TASK_LIST_LOCAL_ID,
    directoryId: null,
    ownerId: null,
    bucket: "local",
    label: "Local",
    dotClass: "bg-muted-foreground",
  });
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
 * since several names do not fit and its dots already say which.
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
 * permission goes to the team whose owner id is that organization, a local
 * home goes to Local, and a direct permission for the viewer, or no
 * permission on a task the viewer created, goes to Personal. Anything else is
 * under "Shared with me", after every environment.
 *
 * An owner id that is not in the directory falls through, so the row is not
 * dropped on a directory the client has not read yet.
 *
 * The open task stays listed when its environment is unticked: that
 * environment then shows as if ticked, holding just that row.
 *
 * Each section keeps the rows in the order they came in.
 */
export function groupTaskList<Row extends TaskListGroupInput>(input: {
  readonly rows: readonly Row[];
  readonly environments: readonly TaskListEnvironmentOption[];
  readonly viewerId: string | null;
  readonly tickedIds: ReadonlySet<string>;
  readonly openTaskId: string | null;
}): TaskListModel<Row> {
  const { rows, environments, viewerId, tickedIds, openTaskId } = input;
  const shownIds = new Set(tickedIds);
  const factoryRows: Row[] = [];
  const taskRows: Row[] = [];
  for (const row of rows) {
    const placement = placementOf(row, environments, viewerId);
    if (!tickedIds.has(placement.environmentId) && row.id !== openTaskId) {
      continue;
    }
    shownIds.add(placement.environmentId);
    if (row.kind === "factory") factoryRows.push(row);
    else taskRows.push(row);
  }
  const showEnvironmentHeadings = shownIds.size !== 1;
  const categories: TaskListCategory<Row>[] = [];
  const factories = categoryOf({
    kind: "factory",
    rows: factoryRows,
    environments,
    viewerId,
    showEnvironmentHeadings,
  });
  categories.push(factories);
  categories.push(
    categoryOf({
      kind: "task",
      rows: taskRows,
      environments,
      viewerId,
      showEnvironmentHeadings,
    }),
  );
  return { showEnvironmentHeadings, categories };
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
}

/**
 * A row placed under `environment` by its own say: a draft, a tab that is not
 * a task, or a task no read has answered for yet. A team's row names the
 * team's environment, a local one is Local, and a personal one is the
 * viewer's own. `recentAt` is 0, which no row draws as a time.
 */
export function groupInputInEnvironment(input: {
  readonly id: string;
  readonly title: string;
  readonly kind: "task" | "factory";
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
    contactChatId: null,
    statusLine: null,
    ownerEnvironmentId: team ? environment.id : undefined,
    accessType: accessTypeIn(environment.bucket),
    permissionUserId: personal && viewerId !== null ? viewerId : undefined,
    organizationId: team ? (environment.ownerId ?? undefined) : undefined,
    creatorId: viewerId,
    homeLocal: environment.bucket === "local",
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
  readonly showEnvironmentHeadings: boolean;
}): TaskListCategory<Row> {
  const { kind, rows, environments, viewerId, showEnvironmentHeadings } = input;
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
      sections.push({
        key: `${kind}:${environment.id}`,
        heading: showEnvironmentHeadings ? environment.label : null,
        dotClass: showEnvironmentHeadings ? environment.dotClass : null,
        rows: own,
      });
    }
  }
  if (shared.length > 0) {
    sections.push({
      key: `${kind}:shared`,
      heading: SHARED_HEADING,
      dotClass: null,
      rows: shared,
    });
  }
  return { kind, count: rows.length, sections };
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
    const team = environments.find(
      (environment) =>
        environment.bucket === "team" &&
        environment.ownerId === row.organizationId,
    );
    if (team !== undefined) return { environmentId: team.id, shared: false };
  }
  if (row.homeLocal)
    return { environmentId: TASK_LIST_LOCAL_ID, shared: false };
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

function rowFields(task: ListTaskLight): {
  readonly kind: "task" | "factory" | undefined;
  readonly badgeColor: TaskListBadgeColor | null;
  readonly contactChatId: string | null;
  readonly statusLine: string | null;
  readonly ownerEnvironmentId: string | undefined;
  readonly homeLocal: boolean;
} {
  return {
    kind: task.kind,
    badgeColor: task.badgeColor ?? null,
    contactChatId: nonEmpty(task.contactChatId),
    statusLine: nonEmpty(task.statusLine),
    ownerEnvironmentId: task.ownerEnvironmentId,
    homeLocal: task.home === "local",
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
