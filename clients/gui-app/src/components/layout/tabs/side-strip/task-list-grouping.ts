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
import { TASK_LIST_BADGE_COLORS } from "@traycer-clients/shared/landing-draft-intro";

export { TASK_LIST_BADGE_COLORS } from "@traycer-clients/shared/landing-draft-intro";

/** List id of the person's own environment. Stable across directory ids. */
export const TASK_LIST_PERSONAL_ID = "personal";
/**
 * List id of the tasks kept only on computer `hostId`, which no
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

const SHARED_HEADING = "Shared";
/** The key of the "Shared" section; no environment's id. */
export const TASK_LIST_SHARED_KEY = "shared";

export type TaskListBucket = "personal" | "team" | "local";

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
  /** The row is a draft not yet sent. */
  readonly draft: boolean;
}

/** How the person asked the list to be grouped, "none" being the default. */
export const TASK_LIST_GROUPINGS = [
  "none",
  "environment",
  "ownership",
] as const;

export type TaskListGroupBy = (typeof TASK_LIST_GROUPINGS)[number];

/** What a heading names, which picks its icon. */
export type TaskListHeadingKind = TaskListBucket | "shared" | "mine" | "others";

export interface TaskListHeading {
  readonly title: string;
  readonly kind: TaskListHeadingKind;
  /** The computer of a group of computer-only tasks; `null` for any other. */
  readonly hostId: string | null;
}

/**
 * A run of the list's rows under one heading, or under none: its factories
 * first, then its tasks, each in the strip's own order. Factories and tasks
 * are kept apart because each is a drag lane of its own.
 */
export interface TaskListSection<
  Row extends TaskListGroupInput = TaskListGroupInput,
> {
  /**
   * What its fold is stored by: the environment's id,
   * {@link TASK_LIST_SHARED_KEY}, an ownership's key, or an unheaded run's.
   */
  readonly key: string;
  /** `null` for rows drawn under no heading, which never fold. */
  readonly heading: TaskListHeading | null;
  readonly factories: readonly Row[];
  readonly tasks: readonly Row[];
}

export interface TaskListModel<
  Row extends TaskListGroupInput = TaskListGroupInput,
> {
  /** What is drawn: the grouping asked for, or "none" while it would split nothing. */
  readonly groupBy: TaskListGroupBy;
  /** The groupings that split the rows, "none" first: what the view menu offers. */
  readonly groupings: readonly TaskListGroupBy[];
  /** The sections drawn for {@link groupBy}. */
  readonly sections: readonly TaskListSection<Row>[];
  /**
   * Every row under its environment's heading, the draft included, whatever
   * is drawn: where a task's environment and a new factory's colour are read.
   */
  readonly environmentSections: readonly TaskListSection<Row>[];
}

/** The key of the flat list's one run of rows. */
const FLAT_KEY = "all";
/** The key of the draft's run below the environments' headings. */
const DRAFT_KEY = "draft";
const MINE_KEY = "mine";
const OTHERS_KEY = "others";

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
 * The list's sections for `groupBy`, and which groupings would split it.
 *
 * - "none": one run of every row, under no heading.
 * - "environment": a heading for each environment that holds a row, then
 *   "Shared" ({@link sectionsByEnvironment}). The draft is not sent
 *   anywhere yet, so it is drawn below them, apart, under no heading.
 * - "ownership": "Mine", the rows the viewer created, the draft and a new
 *   task during its first sync among them; then "By others".
 *
 * A grouping that would split nothing, one heading over every row, is not
 * offered, and while it is the one asked for the list draws flat. Each
 * section keeps its rows in the order they came in.
 */
export function groupTaskList<Row extends TaskListGroupInput>(input: {
  readonly rows: readonly Row[];
  readonly environments: readonly TaskListEnvironmentOption[];
  readonly viewerId: string | null;
  readonly groupBy: TaskListGroupBy;
}): TaskListModel<Row> {
  const { rows, viewerId } = input;
  const environmentSections = sectionsByEnvironment(
    rows,
    input.environments,
    viewerId,
  );
  const sentByEnvironment = environmentSections.flatMap((section) => {
    const sent = [...section.factories, ...section.tasks].filter(
      (row) => !row.draft,
    );
    return sent.length === 0
      ? []
      : [sectionOf(section.key, section.heading, sent)];
  });
  const byOwnership = sectionsByOwnership(rows, viewerId);
  const groupings: TaskListGroupBy[] = ["none"];
  if (sentByEnvironment.length > 1) groupings.push("environment");
  if (byOwnership.length > 1) groupings.push("ownership");
  const groupBy = groupings.includes(input.groupBy) ? input.groupBy : "none";
  // While the grouping asked for splits nothing, the flat run takes the key
  // of the one heading that grouping would draw. As a second heading comes or
  // goes, the rows under the first then keep their place in the tree, and
  // with it their focus or an open rename.
  const headingsOf: Readonly<
    Record<TaskListGroupBy, readonly TaskListSection<Row>[]>
  > = { none: [], environment: sentByEnvironment, ownership: byOwnership };
  return {
    groupBy,
    groupings,
    sections: drawnSectionsFor(groupBy, {
      rows,
      flatKey: headingsOf[input.groupBy].at(0)?.key ?? FLAT_KEY,
      sentByEnvironment,
      byOwnership,
    }),
    environmentSections,
  };
}

function drawnSectionsFor<Row extends TaskListGroupInput>(
  groupBy: TaskListGroupBy,
  grouped: {
    readonly rows: readonly Row[];
    readonly flatKey: string;
    readonly sentByEnvironment: readonly TaskListSection<Row>[];
    readonly byOwnership: readonly TaskListSection<Row>[];
  },
): readonly TaskListSection<Row>[] {
  switch (groupBy) {
    case "none":
      return [sectionOf(grouped.flatKey, null, grouped.rows)];
    case "environment": {
      const drafts = grouped.rows.filter((row) => row.draft);
      return drafts.length === 0
        ? grouped.sentByEnvironment
        : [...grouped.sentByEnvironment, sectionOf(DRAFT_KEY, null, drafts)];
    }
    case "ownership":
      return grouped.byOwnership;
  }
}

/**
 * Each row under its environment, in the order of `environments`, then
 * "Shared"; an environment that holds no row has no section.
 *
 * A row with an owner environment goes there. Otherwise an organization
 * permission goes to the team whose owner id is that organization. A new
 * task stays in the environment it was sent to during its first sync.
 * Other local homes go to the computer's group, and a direct permission for the
 * viewer on a task they created (or one no read says who created), or no
 * permission on a task the viewer created, goes to Personal. Anything else,
 * a task someone invited the viewer to among them, is under "Shared", after
 * every environment.
 *
 * An owner id that is not in the directory falls through, so the row is not
 * dropped on a directory the client has not read yet.
 */
function sectionsByEnvironment<Row extends TaskListGroupInput>(
  rows: readonly Row[],
  environments: readonly TaskListEnvironmentOption[],
  viewerId: string | null,
): readonly TaskListSection<Row>[] {
  const own = new Map<string, Row[]>();
  const shared: Row[] = [];
  for (const row of rows) {
    const placement = placementOf(row, environments, viewerId);
    if (placement.shared) {
      shared.push(row);
      continue;
    }
    const placed = own.get(placement.environmentId);
    if (placed === undefined) own.set(placement.environmentId, [row]);
    else placed.push(row);
  }
  const sections: TaskListSection<Row>[] = [];
  for (const environment of environments) {
    const placed = own.get(environment.id);
    if (placed === undefined) continue;
    sections.push(
      sectionOf(
        environment.id,
        {
          title: environment.label,
          kind: environment.bucket,
          hostId: environment.hostId,
        },
        placed,
      ),
    );
  }
  if (shared.length > 0) {
    sections.push(
      sectionOf(
        TASK_LIST_SHARED_KEY,
        { title: SHARED_HEADING, kind: "shared", hostId: null },
        shared,
      ),
    );
  }
  return sections;
}

/** "Mine", then "By others", each only while it holds a row. */
function sectionsByOwnership<Row extends TaskListGroupInput>(
  rows: readonly Row[],
  viewerId: string | null,
): readonly TaskListSection<Row>[] {
  const mine = rows.filter((row) => isViewersOwn(row, viewerId));
  const others = rows.filter((row) => !isViewersOwn(row, viewerId));
  const sections: TaskListSection<Row>[] = [];
  if (mine.length > 0) {
    sections.push(
      sectionOf(MINE_KEY, { title: "Mine", kind: "mine", hostId: null }, mine),
    );
  }
  if (others.length > 0) {
    sections.push(
      sectionOf(
        OTHERS_KEY,
        { title: "By others", kind: "others", hostId: null },
        others,
      ),
    );
  }
  return sections;
}

/**
 * Whether the viewer created the row's task. A draft and a new task during
 * its first sync are theirs before any read says who created them, and with
 * no viewer known no row is told apart as someone else's.
 */
function isViewersOwn(
  row: TaskListGroupInput,
  viewerId: string | null,
): boolean {
  return (
    viewerId === null ||
    row.draft ||
    row.syncingEnvironmentId !== undefined ||
    row.creatorId === viewerId
  );
}

function sectionOf<Row extends TaskListGroupInput>(
  key: string,
  heading: TaskListHeading | null,
  rows: readonly Row[],
): TaskListSection<Row> {
  return {
    key,
    heading,
    factories: rows.filter((row) => row.kind === "factory"),
    tasks: rows.filter((row) => row.kind !== "factory"),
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
  /** The directory id of a team's environment, which is its list id. */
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
  readonly draft: boolean;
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
    draft: input.draft,
  };
}

function accessTypeIn(bucket: TaskListBucket): AccessType | undefined {
  if (bucket === "personal") return "direct";
  if (bucket === "team") return "organization";
  return undefined;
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
  // An invitation is a direct grant too: only one on a task the viewer
  // created, or one no read says who created, is their own.
  const createdByViewer = row.creatorId === viewerId;
  if (
    viewerId !== null &&
    ((row.accessType === "direct" &&
      row.permissionUserId === viewerId &&
      (createdByViewer || row.creatorId === null)) ||
      (row.accessType === undefined && createdByViewer))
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
  readonly draft: boolean;
} {
  const color = task.appearance?.color ?? null;
  return {
    kind: task.kind ?? null,
    badgeColor: TASK_LIST_BADGE_COLORS.find((drawn) => drawn === color) ?? null,
    ownerEnvironmentId: task.ownerEnvironmentId,
    homeLocal: task.home === "local",
    // A listing does not say which computer; the task's own host does.
    localHostId: null,
    draft: false,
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
