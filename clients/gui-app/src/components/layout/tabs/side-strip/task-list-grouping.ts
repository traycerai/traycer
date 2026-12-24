import type {
  TaskAppearance,
  TaskKind,
} from "@traycer/protocol/host/epic/task-kind";
import type {
  AccessType,
  ListTaskLight,
  WirePermissionRole,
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
/** The key of the "Factories" section under Group by Task / Factory. */
export const TASK_LIST_FACTORIES_KEY = "factories";
/** The key of the "Tasks" section under Group by Task / Factory. */
export const TASK_LIST_TASKS_KEY = "tasks";

export type TaskListBucket = "personal" | "team" | "local";

export type TaskListBadgeColor = (typeof TASK_LIST_BADGE_COLORS)[number];

/** The drawn badge colour named by `appearance`, or `null` when unset or unknown. */
export function taskBadgeColor(
  appearance: TaskAppearance | null | undefined,
): TaskListBadgeColor | null {
  const color = appearance?.color ?? null;
  return TASK_LIST_BADGE_COLORS.find((drawn) => drawn === color) ?? null;
}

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

/** Placement evidence read off a cloud task row for environment bucketing. */
export interface CloudEnvironmentPlacementInput {
  readonly ownerEnvironmentId: string | null | undefined;
  readonly accessType: AccessType | null | undefined;
  readonly permissionRole: WirePermissionRole | null | undefined;
  readonly permissionUserId: string | null | undefined;
  readonly organizationId: string | null | undefined;
}

/** Resolved environment placement for a cloud task row. */
export interface CloudEnvironmentPlacement {
  /** List section key (`personal` or a team's directory id). */
  readonly environmentId: string;
  /** Real directory environment id when placed in a known directory environment, else `null`. */
  readonly directoryId: string | null;
  readonly shared: boolean;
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
  /**
   * True when this row came solely from a context peer that predates `@1.6`
   * (`ownerEnvironmentIdByTaskId` absent), so an omitted `ownerEnvironmentId`
   * says nothing. The row is placed by its permission, as a listed one is,
   * unless the task's pin names the owner (`withCloudPinPlacement`).
   */
  readonly ownerUnverified?: boolean;
  /** Display destination of a new task until its first cloud sync. */
  readonly syncingEnvironmentId?: string;
  /**
   * Explicit synthetic Personal destination for an unanswered/draft/system row
   * (`groupInputInEnvironment`), kept distinct from real cloud grants.
   */
  readonly syntheticPersonal?: boolean;
  readonly accessType: AccessType | undefined;
  /** Unmodified wire permission role, used only for canonical environment placement. */
  readonly permissionRole?: WirePermissionRole | null;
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
  /** The row is a split pair, which stays unpinned in its strip slot. */
  readonly split?: boolean;
  /** Strip item id when this row represents an open tab, distinct across duplicates. */
  readonly itemId?: string;
}

/** How the person asked the list to be grouped; "none", the default, is one flat list. */
export const TASK_LIST_GROUPINGS = [
  "none",
  "kind",
  "ownership",
  "environment",
] as const;

export type TaskListGroupBy = (typeof TASK_LIST_GROUPINGS)[number];

export const DEFAULT_TASK_LIST_GROUP_BY: TaskListGroupBy = "none";

/** The order of each section's unpinned rows, "tabs" (the strip's own) being the default. */
export const TASK_LIST_SORTS = ["tabs", "recent", "title"] as const;

export type TaskListSortBy = (typeof TASK_LIST_SORTS)[number];

export const DEFAULT_TASK_LIST_SORT_BY: TaskListSortBy = "tabs";

/** What a heading names, which picks its icon. */
export type TaskListHeadingKind =
  | TaskListBucket
  | "shared"
  | "mine"
  | "others"
  | "factories"
  | "tasks";

export interface TaskListHeading {
  readonly title: string;
  readonly kind: TaskListHeadingKind;
  /** The computer of a group of computer-only tasks; `null` for any other. */
  readonly hostId: string | null;
}

/**
 * A section of the list under one heading (or an unheaded trailing run such as
 * an unsent draft under Environment): pinned entries sit at the top in global
 * pin order, followed by unpinned open rows in strip order.
 */
export interface TaskListSection<
  Row extends TaskListGroupInput = TaskListGroupInput,
  Pinned extends { readonly row: TaskListGroupInput } = {
    readonly row: TaskListGroupInput;
  },
> {
  /**
   * What its fold and saved order are stored by: `"factories"`, `"tasks"`,
   * `"mine"`, `"others"`, an environment's id, {@link TASK_LIST_SHARED_KEY},
   * or an unheaded run's key.
   */
  readonly key: string;
  /** `null` for rows drawn under no heading, which never fold or reorder. */
  readonly heading: TaskListHeading | null;
  /** Pinned items belonging to this section, always rendered above `rows`. */
  readonly pinnedEntries: readonly Pinned[];
  /** Unpinned open rows belonging to this section, in the order asked for. */
  readonly rows: readonly Row[];
}

export interface TaskListModel<
  Row extends TaskListGroupInput = TaskListGroupInput,
  Pinned extends { readonly row: TaskListGroupInput } = {
    readonly row: TaskListGroupInput;
  },
> {
  /** The sections drawn for the grouping asked for, in saved/default order. */
  readonly sections: readonly TaskListSection<Row, Pinned>[];
  /**
   * Every open row under its environment's heading, whatever is drawn: where
   * a task's environment, people mark and a new factory's colour are read.
   */
  readonly environmentSections: readonly TaskListSection[];
}

/** The key of the draft's run below the environments' headings. */
const DRAFT_KEY = "draft";
/** The key of the flat list's one run of rows. */
const FLAT_KEY = "all";
const TABS_TITLE = "Tabs";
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
 * Canonical 3-tier display placement for a cloud task row, aligned with
 * `BaseTaskService`'s `environmentIds` SQL and winning-permission assembly:
 *
 * 1. Explicit `ENVIRONMENT OWNER` (`ownerEnvironmentId`): matches the listed
 *    environment with that real directory id, or Shared when the directory has
 *    loaded and the id is foreign. While the directory is still loading, falls
 *    through so Personal/Team rows do not flicker as Shared.
 * 2. Legacy Personal `DIRECT OWNER`: `accessType === "direct"` with unmodified
 *    `permissionRole === "owner"` for `viewerId` → Personal.
 * 3. Legacy Team winning `organization` grant (including non-admin demoted
 *    team tasks, team shares, phases and attachment-only rows whose
 *    `ENVIRONMENT` grant is presented as `organization` on the wire) → that
 *    team's environment.
 * 4. Otherwise (direct editor/viewer invite, creator who now holds editor,
 *    foreign owner, unknown team) → Shared.
 */
export function resolveCloudEnvironmentPlacement(
  input: CloudEnvironmentPlacementInput,
  environments: readonly TaskListEnvironmentOption[],
  viewerId: string | null,
  directoryLoaded: boolean,
): CloudEnvironmentPlacement {
  const ownerEnvId = nonEmpty(input.ownerEnvironmentId);
  if (ownerEnvId !== null) {
    const owned = environments.find(
      (environment) =>
        environment.directoryId !== null &&
        environment.directoryId === ownerEnvId,
    );
    if (owned !== undefined) {
      return {
        environmentId: owned.id,
        directoryId: owned.directoryId,
        shared: false,
      };
    }
    if (directoryLoaded) {
      return {
        environmentId: TASK_LIST_PERSONAL_ID,
        directoryId: null,
        shared: true,
      };
    }
  }
  const accessType = input.accessType ?? null;
  const permissionRole = input.permissionRole ?? null;
  const permissionUserId = nonEmpty(input.permissionUserId);
  if (
    accessType === "direct" &&
    permissionRole === "owner" &&
    viewerId !== null &&
    permissionUserId === viewerId
  ) {
    const personal = environments.find(
      (environment) => environment.id === TASK_LIST_PERSONAL_ID,
    );
    return {
      environmentId: TASK_LIST_PERSONAL_ID,
      directoryId: personal?.directoryId ?? null,
      shared: false,
    };
  }
  const organizationId = nonEmpty(input.organizationId);
  if (accessType === "organization" && organizationId !== null) {
    const team = environments.find(
      (environment) =>
        environment.bucket === "team" && environment.ownerId === organizationId,
    );
    if (team !== undefined) {
      return {
        environmentId: team.id,
        directoryId: team.directoryId,
        shared: false,
      };
    }
  }
  return {
    environmentId: TASK_LIST_PERSONAL_ID,
    directoryId: null,
    shared: true,
  };
}

/**
 * Merges a reordered slice of currently visible section keys back into a saved
 * order without losing hidden sections, while allowing a newly-seen visible
 * section dragged ahead of a saved section to keep its new slot.
 */
export function mergeVisibleSectionOrder(
  saved: readonly string[],
  visibleReordered: readonly string[],
): readonly string[] {
  const base = [
    ...saved,
    ...visibleReordered.filter((key) => !saved.includes(key)),
  ];
  const visibleSet = new Set(visibleReordered);
  let cursor = 0;
  return base.map((key) => {
    if (!visibleSet.has(key)) return key;
    const replacement = visibleReordered[cursor];
    cursor += 1;
    return replacement;
  });
}

/**
 * Orders headed sections according to `savedOrder`, placing unseen headed
 * sections after saved ones in their default order and keeping unheaded
 * sections (such as unsent drafts under Environment) at the end.
 */
export function orderSections<
  Section extends {
    readonly key: string;
    readonly heading: TaskListHeading | null;
  },
>(
  sections: readonly Section[],
  savedOrder: readonly string[],
): readonly Section[] {
  if (savedOrder.length === 0) return sections;
  const headed = sections.filter((section) => section.heading !== null);
  const unheaded = sections.filter((section) => section.heading === null);
  const indexByKey = new Map(savedOrder.map((key, index) => [key, index]));
  const orderedHeaded = [...headed].sort((left, right) => {
    const leftIndex = indexByKey.get(left.key);
    const rightIndex = indexByKey.get(right.key);
    if (leftIndex !== undefined && rightIndex !== undefined) {
      return leftIndex - rightIndex;
    }
    if (leftIndex !== undefined) return -1;
    if (rightIndex !== undefined) return 1;
    return 0;
  });
  return [...orderedHeaded, ...unheaded];
}

/**
 * Maps an in-section cloud pin drag (`activeId` → `overId` within
 * `sectionCloudIds`) back onto the exact global slots occupied by those tasks
 * inside `globalCloudIds`, leaving every other section's cloud pins untouched.
 */
export function reorderGlobalCloudPinsForSection(
  globalCloudIds: readonly string[],
  sectionCloudIds: readonly string[],
  activeId: string,
  overId: string,
): readonly string[] | null {
  if (activeId === overId) return null;
  const from = sectionCloudIds.indexOf(activeId);
  const to = sectionCloudIds.indexOf(overId);
  if (from < 0 || to < 0 || from === to) return null;
  const sectionSet = new Set(sectionCloudIds);
  const globalSlots: number[] = [];
  for (let index = 0; index < globalCloudIds.length; index += 1) {
    const id = globalCloudIds[index];
    if (sectionSet.has(id)) globalSlots.push(index);
  }
  if (globalSlots.length !== sectionCloudIds.length) return null;
  const movedSection = [...sectionCloudIds];
  const [moved] = movedSection.splice(from, 1);
  movedSection.splice(to, 0, moved);
  const nextGlobal = [...globalCloudIds];
  for (let index = 0; index < globalSlots.length; index += 1) {
    const slot = globalSlots[index];
    const id = movedSection[index];
    nextGlobal[slot] = id;
  }
  return nextGlobal;
}

/**
 * The list's sections for `groupBy`:
 *
 * - "none" (default): one run of every row, under no heading.
 * - "kind": "Factories" (`kind === "factory"`), then "Tasks"
 *   (everything else).
 * - "ownership": "Mine" (rows the viewer created, drafts and syncing tasks),
 *   then "By others".
 * - "environment": a heading for each environment that holds a sent row, then
 *   "Shared" ({@link sectionsByEnvironment}); unsent drafts sit below under no
 *   heading.
 *
 * Pinning is a property of each task, never a separate section: every section
 * carries its own open `pinnedEntries` in global pin order above its unpinned
 * open `rows` in `sortBy` order. Split pairs and duplicate open tabs of a pinned
 * task remain in `rows`.
 */
export function groupTaskList<
  Row extends TaskListGroupInput,
  Pinned extends { readonly row: TaskListGroupInput } = {
    readonly row: TaskListGroupInput;
  },
>(input: {
  readonly rows: readonly Row[];
  readonly environments: readonly TaskListEnvironmentOption[];
  readonly viewerId: string | null;
  readonly groupBy: TaskListGroupBy;
  /** Strip order when not given. */
  readonly sortBy?: TaskListSortBy;
  readonly directoryLoaded?: boolean;
  readonly sectionOrder?: readonly string[];
  readonly pinnedOpenItemIds?: ReadonlySet<string>;
  readonly pinnedEntries?: readonly Pinned[];
}): TaskListModel<Row, Pinned> {
  const { rows, environments, viewerId, groupBy, pinnedOpenItemIds } = input;
  const pinnedEntries = input.pinnedEntries ?? [];
  const sectionOrder = input.sectionOrder ?? [];
  const directoryLoaded = input.directoryLoaded ?? true;
  const environmentSections = sectionsByEnvironment<
    TaskListGroupInput,
    { readonly row: TaskListGroupInput }
  >({
    rows,
    pinnedEntries: [],
    environments,
    viewerId,
    directoryLoaded,
  });
  const unpinnedRows =
    pinnedOpenItemIds === undefined || pinnedOpenItemIds.size === 0
      ? rows
      : rows.filter(
          (row) =>
            row.split === true ||
            row.itemId === undefined ||
            !pinnedOpenItemIds.has(row.itemId),
        );
  const sections = orderSections(
    drawnSectionsFor(groupBy, {
      rows: sortedRows(unpinnedRows, input.sortBy ?? DEFAULT_TASK_LIST_SORT_BY),
      pinnedEntries,
      environments,
      viewerId,
      directoryLoaded,
    }),
    sectionOrder,
  );
  return {
    sections,
    environmentSections,
  };
}

/**
 * A row with no known activity (a draft, a task no read has answered for)
 * leads the recent ones: it is one the person has just started.
 */
function sortedRows<Row extends TaskListGroupInput>(
  rows: readonly Row[],
  sortBy: TaskListSortBy,
): readonly Row[] {
  switch (sortBy) {
    case "tabs":
      return rows;
    case "recent":
      return rows.toSorted(
        (left, right) => activityRank(right) - activityRank(left),
      );
    case "title":
      return rows.toSorted((left, right) =>
        left.title.localeCompare(right.title, undefined, { numeric: true }),
      );
  }
}

function activityRank(row: TaskListGroupInput): number {
  return row.recentAt === 0 ? Number.MAX_SAFE_INTEGER : row.recentAt;
}

function drawnSectionsFor<
  Row extends TaskListGroupInput,
  Pinned extends { readonly row: TaskListGroupInput },
>(
  groupBy: TaskListGroupBy,
  grouped: {
    readonly rows: readonly Row[];
    readonly pinnedEntries: readonly Pinned[];
    readonly environments: readonly TaskListEnvironmentOption[];
    readonly viewerId: string | null;
    readonly directoryLoaded: boolean;
  },
): readonly TaskListSection<Row, Pinned>[] {
  switch (groupBy) {
    case "none":
      return grouped.rows.length === 0 && grouped.pinnedEntries.length === 0
        ? []
        : [sectionOf(FLAT_KEY, null, grouped.pinnedEntries, grouped.rows)];
    case "kind":
      return sectionsByKind(grouped.rows, grouped.pinnedEntries);
    case "environment": {
      const sentRows = grouped.rows.filter((row) => !row.draft);
      const sentPinned = grouped.pinnedEntries.filter(
        (entry) => !entry.row.draft,
      );
      const sentByEnvironment = sectionsByEnvironment({
        rows: sentRows,
        pinnedEntries: sentPinned,
        environments: grouped.environments,
        viewerId: grouped.viewerId,
        directoryLoaded: grouped.directoryLoaded,
      });
      const drafts = grouped.rows.filter((row) => row.draft);
      return drafts.length === 0
        ? sentByEnvironment
        : [...sentByEnvironment, sectionOf(DRAFT_KEY, null, [], drafts)];
    }
    case "ownership":
      return sectionsByOwnership(
        grouped.rows,
        grouped.pinnedEntries,
        grouped.viewerId,
      );
  }
}

/**
 * Whether the line over the list stands for its only section, which then draws
 * no header of its own: a lone kind's name and count would repeat that line.
 */
export function listTitleNamesSection(
  groupBy: TaskListGroupBy,
  sections: readonly TaskListSection[],
): boolean {
  return groupBy === "kind" && sections.length === 1;
}

/** What the line over the list calls it: the lone kind's name, else "Tabs". */
export function taskListTitle(
  groupBy: TaskListGroupBy,
  sections: readonly TaskListSection[],
): string {
  return listTitleNamesSection(groupBy, sections)
    ? (sections[0].heading?.title ?? TABS_TITLE)
    : TABS_TITLE;
}

/** "Factories", then "Tasks", each only while it holds a pinned or open row. */
function sectionsByKind<
  Row extends TaskListGroupInput,
  Pinned extends { readonly row: TaskListGroupInput },
>(
  rows: readonly Row[],
  pinnedEntries: readonly Pinned[],
): readonly TaskListSection<Row, Pinned>[] {
  const factoryPinned = pinnedEntries.filter(
    (entry) => entry.row.kind === "factory",
  );
  const taskPinned = pinnedEntries.filter(
    (entry) => entry.row.kind !== "factory",
  );
  const factoryRows = rows.filter((row) => row.kind === "factory");
  const taskRows = rows.filter((row) => row.kind !== "factory");
  const sections: TaskListSection<Row, Pinned>[] = [];
  if (factoryPinned.length > 0 || factoryRows.length > 0) {
    sections.push(
      sectionOf(
        TASK_LIST_FACTORIES_KEY,
        { title: "Factories", kind: "factories", hostId: null },
        factoryPinned,
        factoryRows,
      ),
    );
  }
  if (taskPinned.length > 0 || taskRows.length > 0) {
    sections.push(
      sectionOf(
        TASK_LIST_TASKS_KEY,
        { title: "Tasks", kind: "tasks", hostId: null },
        taskPinned,
        taskRows,
      ),
    );
  }
  return sections;
}

interface EnvironmentBucketState<Row, Pinned> {
  readonly ownPinned: Map<string, Pinned[]>;
  readonly ownRows: Map<string, Row[]>;
  readonly sharedPinned: Pinned[];
  readonly sharedRows: Row[];
}

function bucketEntriesByEnvironment<T>(
  items: readonly T[],
  rowOf: (item: T) => TaskListGroupInput,
  context: {
    readonly environments: readonly TaskListEnvironmentOption[];
    readonly viewerId: string | null;
    readonly directoryLoaded: boolean;
  },
): { readonly byEnv: Map<string, T[]>; readonly shared: T[] } {
  const byEnv = new Map<string, T[]>();
  const shared: T[] = [];
  for (const item of items) {
    const placement = placementOf(
      rowOf(item),
      context.environments,
      context.viewerId,
      context.directoryLoaded,
    );
    if (placement.shared) {
      shared.push(item);
      continue;
    }
    const existing = byEnv.get(placement.environmentId);
    if (existing === undefined) byEnv.set(placement.environmentId, [item]);
    else existing.push(item);
  }
  return { byEnv, shared };
}

function appendFallbackEnvironmentSections<
  Row extends TaskListGroupInput,
  Pinned extends { readonly row: TaskListGroupInput },
>(
  buckets: EnvironmentBucketState<Row, Pinned>,
  emitted: ReadonlySet<string>,
  sections: TaskListSection<Row, Pinned>[],
): void {
  const fallbackKeys = new Set<string>([
    ...buckets.ownPinned.keys(),
    ...buckets.ownRows.keys(),
  ]);
  for (const envId of [...fallbackKeys].sort()) {
    if (emitted.has(envId)) continue;
    const placedPinned = buckets.ownPinned.get(envId) ?? [];
    const placedRows = buckets.ownRows.get(envId) ?? [];
    if (placedPinned.length === 0 && placedRows.length === 0) continue;
    const hostId = envId.startsWith("local:") ? envId.slice(6) : null;
    if (hostId !== null && hostId.length > 0) {
      sections.push(
        sectionOf(
          envId,
          {
            title: computerGroupName(null, hostId),
            kind: "local",
            hostId,
          },
          placedPinned,
          placedRows,
        ),
      );
    } else {
      buckets.sharedPinned.push(...placedPinned);
      buckets.sharedRows.push(...placedRows);
    }
  }
}

/**
 * Each row under its environment, in the order of `environments`, then any
 * fallback local computer bucket not yet listed in `environments`, then
 * "Shared"; an environment that holds no row has no section.
 */
function sectionsByEnvironment<
  Row extends TaskListGroupInput,
  Pinned extends { readonly row: TaskListGroupInput },
>(input: {
  readonly rows: readonly Row[];
  readonly pinnedEntries: readonly Pinned[];
  readonly environments: readonly TaskListEnvironmentOption[];
  readonly viewerId: string | null;
  readonly directoryLoaded: boolean;
}): readonly TaskListSection<Row, Pinned>[] {
  const pinnedBuckets = bucketEntriesByEnvironment(
    input.pinnedEntries,
    (entry) => entry.row,
    input,
  );
  const rowBuckets = bucketEntriesByEnvironment(
    input.rows,
    (row) => row,
    input,
  );
  const buckets: EnvironmentBucketState<Row, Pinned> = {
    ownPinned: pinnedBuckets.byEnv,
    ownRows: rowBuckets.byEnv,
    sharedPinned: pinnedBuckets.shared,
    sharedRows: rowBuckets.shared,
  };

  const emitted = new Set<string>();
  const sections: TaskListSection<Row, Pinned>[] = [];
  for (const environment of input.environments) {
    const placedPinned = buckets.ownPinned.get(environment.id) ?? [];
    const placedRows = buckets.ownRows.get(environment.id) ?? [];
    if (placedPinned.length === 0 && placedRows.length === 0) continue;
    emitted.add(environment.id);
    sections.push(
      sectionOf(
        environment.id,
        {
          title: environment.label,
          kind: environment.bucket,
          hostId: environment.hostId,
        },
        placedPinned,
        placedRows,
      ),
    );
  }

  // Defense-in-depth: a closed or open local row arriving before its computer
  // is registered in `environments` still gets a stable local section instead
  // of being dropped.
  appendFallbackEnvironmentSections(buckets, emitted, sections);

  if (buckets.sharedPinned.length > 0 || buckets.sharedRows.length > 0) {
    sections.push(
      sectionOf(
        TASK_LIST_SHARED_KEY,
        { title: SHARED_HEADING, kind: "shared", hostId: null },
        buckets.sharedPinned,
        buckets.sharedRows,
      ),
    );
  }
  return sections;
}

/** "Mine", then "By others", each only while it holds a row. */
function sectionsByOwnership<
  Row extends TaskListGroupInput,
  Pinned extends { readonly row: TaskListGroupInput },
>(
  rows: readonly Row[],
  pinnedEntries: readonly Pinned[],
  viewerId: string | null,
): readonly TaskListSection<Row, Pinned>[] {
  const minePinned = pinnedEntries.filter((entry) =>
    isViewersOwn(entry.row, viewerId),
  );
  const othersPinned = pinnedEntries.filter(
    (entry) => !isViewersOwn(entry.row, viewerId),
  );
  const mineRows = rows.filter((row) => isViewersOwn(row, viewerId));
  const othersRows = rows.filter((row) => !isViewersOwn(row, viewerId));
  const sections: TaskListSection<Row, Pinned>[] = [];
  if (minePinned.length > 0 || mineRows.length > 0) {
    sections.push(
      sectionOf(
        MINE_KEY,
        { title: "Mine", kind: "mine", hostId: null },
        minePinned,
        mineRows,
      ),
    );
  }
  if (othersPinned.length > 0 || othersRows.length > 0) {
    sections.push(
      sectionOf(
        OTHERS_KEY,
        { title: "By others", kind: "others", hostId: null },
        othersPinned,
        othersRows,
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

function sectionOf<
  Row extends TaskListGroupInput,
  Pinned extends { readonly row: TaskListGroupInput },
>(
  key: string,
  heading: TaskListHeading | null,
  pinnedEntries: readonly Pinned[],
  rows: readonly Row[],
): TaskListSection<Row, Pinned> {
  return {
    key,
    heading,
    pinnedEntries,
    rows,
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
 * personal one carries `syntheticPersonal: true` without inventing a grant.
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
    syntheticPersonal: personal ? true : undefined,
    accessType: team ? "organization" : undefined,
    permissionRole: undefined,
    permissionUserId: undefined,
    organizationId: team ? (environment.ownerId ?? undefined) : undefined,
    creatorId: viewerId,
    homeLocal: environment.bucket === "local",
    localHostId: environment.bucket === "local" ? environment.hostId : null,
    draft: input.draft,
  };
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
  directoryLoaded: boolean,
): Placement {
  if (row.syncingEnvironmentId !== undefined) {
    return { environmentId: row.syncingEnvironmentId, shared: false };
  }
  if (row.homeLocal && row.localHostId !== null) {
    return {
      environmentId: localEnvironmentId(row.localHostId),
      shared: false,
    };
  }
  if (row.syntheticPersonal === true) {
    return { environmentId: TASK_LIST_PERSONAL_ID, shared: false };
  }
  const cloud = resolveCloudEnvironmentPlacement(
    {
      ownerEnvironmentId: row.ownerEnvironmentId,
      accessType: row.accessType,
      permissionRole: row.permissionRole,
      permissionUserId: row.permissionUserId,
      organizationId: row.organizationId,
    },
    environments,
    viewerId,
    directoryLoaded,
  );
  return { environmentId: cloud.environmentId, shared: cloud.shared };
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
    permissionRole: task.epic?.permission?.role,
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
    permissionRole: task.phase?.permission?.role,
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
  return {
    kind: task.kind ?? null,
    badgeColor: taskBadgeColor(task.appearance),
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
