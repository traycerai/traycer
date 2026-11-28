import type {
  AccessType,
  ListTaskLight,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import type { HistoryItem } from "@/components/home/data/home-page.data";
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

/** Colours a row may name. Absent and any other value both read as none. */
export type TaskListBadgeColor =
  | "blue"
  | "green"
  | "amber"
  | "purple"
  | "pink"
  | "red";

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
 * `kind` is required and may be `undefined`: the list schema does not carry
 * it yet, and an absent kind is a task. A factory is only a row that says so.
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
  readonly homeLocal: boolean;
}

export interface TaskListSection {
  readonly key: string;
  /** Hidden when the tick set names exactly one environment. */
  readonly heading: string | null;
  readonly dotClass: string | null;
  readonly rows: readonly TaskListGroupInput[];
}

export interface TaskListCategory {
  readonly kind: "factory" | "task";
  readonly count: number;
  readonly sections: readonly TaskListSection[];
}

export interface TaskListModel {
  /** Environment sub-headings, hidden when exactly one environment is ticked. */
  readonly showEnvironmentHeadings: boolean;
  readonly categories: readonly TaskListCategory[];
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

/** Ids the person has not unticked. A team that appears later starts ticked. */
export function tickedEnvironmentIds(
  environments: readonly TaskListEnvironmentOption[],
  excludedIds: readonly string[],
): ReadonlySet<string> {
  const excluded = new Set(excludedIds);
  return new Set(
    environments
      .map((environment) => environment.id)
      .filter((id) => !excluded.has(id)),
  );
}

export function environmentSwitchLabel(
  environments: readonly TaskListEnvironmentOption[],
  ticked: ReadonlySet<string>,
): string {
  const picked = environments.filter((environment) =>
    ticked.has(environment.id),
  );
  if (picked.length === 0) return "None";
  if (picked.length === environments.length) return "All";
  if (picked.length === 1) return picked[0]?.label ?? "All";
  return picked.map((environment) => environment.label).join(", ");
}

/**
 * Group the rows under the ticked environments.
 *
 * A row with an owner environment goes there. Otherwise an organization
 * permission goes to the team whose owner id is that organization, a local
 * home goes to Local, and a direct permission for the viewer goes to
 * Personal. Anything else is Personal, under "Shared with me".
 *
 * An owner id that is not in the directory falls through, so the row is not
 * dropped on a directory the client has not read yet.
 */
export function groupTaskList(input: {
  readonly rows: readonly TaskListGroupInput[];
  readonly environments: readonly TaskListEnvironmentOption[];
  readonly viewerId: string | null;
  readonly tickedIds: ReadonlySet<string>;
}): TaskListModel {
  const { rows, environments, viewerId, tickedIds } = input;
  const showEnvironmentHeadings = tickedIds.size !== 1;
  const factoryRows: TaskListGroupInput[] = [];
  const taskRows: TaskListGroupInput[] = [];
  for (const row of rows) {
    const placement = placementOf(row, environments, viewerId);
    if (!tickedIds.has(placement.environmentId)) continue;
    if (row.kind === "factory") factoryRows.push(row);
    else taskRows.push(row);
  }
  const categories: TaskListCategory[] = [];
  const factories = categoryOf({
    kind: "factory",
    rows: factoryRows,
    environments,
    viewerId,
    showEnvironmentHeadings,
  });
  if (factories.count > 0) categories.push(factories);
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

/**
 * A row the activity overlay named before the list page carried it.
 * Grouping fields the overlay dropped are recovered from the history
 * projection: a team id is an organization permission, a local home is
 * Local, and a row the viewer created is a direct Personal row.
 */
export function groupInputFromHistory(
  item: HistoryItem,
  viewerId: string | null,
): TaskListGroupInput {
  const teamId = item.teamId ?? null;
  const mine = item.ownership === "mine";
  let accessType: AccessType = "link";
  if (teamId !== null) accessType = "organization";
  else if (mine) accessType = "direct";
  return {
    id: item.epicId,
    taskType: item.taskType,
    title: item.title,
    recentAt: item.recentAtMs ?? item.updatedAtMs,
    kind: "task",
    badgeColor: null,
    contactChatId: null,
    statusLine: null,
    ownerEnvironmentId: undefined,
    accessType,
    permissionUserId: mine && viewerId !== null ? viewerId : undefined,
    organizationId: teamId ?? undefined,
    homeLocal: item.isLocalHome === true,
  };
}

function categoryOf(input: {
  readonly kind: "factory" | "task";
  readonly rows: readonly TaskListGroupInput[];
  readonly environments: readonly TaskListEnvironmentOption[];
  readonly viewerId: string | null;
  readonly showEnvironmentHeadings: boolean;
}): TaskListCategory {
  const { kind, rows, environments, viewerId, showEnvironmentHeadings } = input;
  const sections: TaskListSection[] = [];
  for (const environment of environments) {
    const own: TaskListGroupInput[] = [];
    const shared: TaskListGroupInput[] = [];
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
    if (shared.length > 0) {
      sections.push({
        key: `${kind}:${environment.id}:shared`,
        heading: SHARED_HEADING,
        dotClass: null,
        rows: shared,
      });
    }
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
    row.accessType === "direct" &&
    viewerId !== null &&
    row.permissionUserId === viewerId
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
    kind: kindOf(task),
    badgeColor: badgeColorOf(task),
    contactChatId: stringField(task, "contactChatId"),
    statusLine: stringField(task, "statusLine"),
    ownerEnvironmentId: task.ownerEnvironmentId,
    homeLocal: task.home === "local",
  };
}

function kindOf(task: ListTaskLight): "task" | "factory" | undefined {
  const kind = readRowField(task, "kind");
  if (kind === "factory" || kind === "task") return kind;
  return undefined;
}

function badgeColorOf(task: ListTaskLight): TaskListBadgeColor | null {
  const value = readRowField(task, "badgeColor");
  if (value === "blue") return "blue";
  if (value === "green") return "green";
  if (value === "amber") return "amber";
  if (value === "purple") return "purple";
  if (value === "pink") return "pink";
  if (value === "red") return "red";
  return null;
}

function stringField(task: ListTaskLight, field: string): string | null {
  const value = readRowField(task, field);
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** A field the current row type may not declare yet. Absent reads as unknown. */
function readRowField(task: ListTaskLight, field: string): unknown {
  return Reflect.get(task, field);
}

function hiddenStatus(status: string): boolean {
  return status === "archived" || status === "deleted";
}
