import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { IntroDraft } from "@/components/task-bots/intro-drafts";
import { useCloudEpicTasksQuery } from "@/hooks/epics/use-cloud-epic-tasks-query";
import { useAssistantTaskId } from "@/hooks/epic/use-is-assistant-task";
import { LIST_CLOUD_TASKS_REQUEST } from "@/lib/cloud-epic-tasks-query";
import { LANDING_DRAFT_TITLE_FALLBACK } from "@/lib/composer/landing-draft-title";
import { hostTaskReadOf, type HostTaskRead } from "@/lib/epics/host-task-reads";
import { isMobileApp } from "@/lib/mobile-app";
import {
  cloudTaskIdsForAccount,
  readsForAccount,
  readsOfHost,
  useHostLocalTasksStore,
  type TaskIdSet,
} from "@/stores/layout/host-local-tasks-store";
import type { HeaderTab } from "@/stores/tabs/types";
import type { HeaderStripItem } from "@/stores/tabs/use-header-tabs";
import type { StripRow } from "../tab-strip-rows";
import {
  groupInputFromTask,
  groupInputInEnvironment,
  localEnvironmentId,
  TASK_LIST_PERSONAL_ID,
  taskOwnerEnvironmentId,
  type TaskListEnvironmentOption,
  type TaskListGroupInput,
  type TaskListPlacementTarget,
} from "./task-list-grouping";

/**
 * One open strip item as a row of the task list: a lone tab, or a split pair
 * placed by its first tab. `id` is the task's id for a task's tab, and the
 * tab's own id for any other.
 */
export interface TaskListTabRow extends TaskListGroupInput {
  readonly itemId: string;
  /** The item's index in the strip: its drop slot and reorder position. */
  readonly stripIndex: number;
  /** The tab whose task places the row. */
  readonly tab: HeaderTab;
  /** Every tab the item draws, a pair's left half first. */
  readonly memberTabs: readonly HeaderTab[];
  readonly split: boolean;
}

/** The task list's loaded pages, as the app's host lists them. */
export interface TaskListing {
  /** Each listed task's row, archived and deleted ones left out. */
  readonly listed: ReadonlyMap<string, TaskListGroupInput>;
  /** The listed tasks the listing shows kept in the cloud. */
  readonly cloudHomedIds: ReadonlySet<string>;
  /** The computer the list was read from. */
  readonly listHostId: string | null;
  readonly viewerId: string | null;
}

/** The task list's loaded pages, which other surfaces load too. */
export function useTaskListing(): TaskListing {
  const tasksQuery = useCloudEpicTasksQuery(LIST_CLOUD_TASKS_REQUEST, {
    enabled: true,
  });
  const { listed, cloudHomedIds } = useMemo(() => {
    const map = new Map<string, TaskListGroupInput>();
    const cloud = new Set<string>();
    for (const task of tasksQuery.tasks) {
      const row = groupInputFromTask(task);
      if (row === null) continue;
      map.set(row.id, row);
      if (task.home === "cloud") cloud.add(row.id);
    }
    return { listed: map, cloudHomedIds: cloud };
  }, [tasksQuery.tasks]);
  const listHostId = tasksQuery.hostId;
  const viewerId = tasksQuery.currentUserId;
  return useMemo(
    () => ({ listed, cloudHomedIds, listHostId, viewerId }),
    [cloudHomedIds, listHostId, listed, viewerId],
  );
}

/**
 * The listing's row for a task `hostId` serves, where the listing may speak
 * for it: always for the list's own host, and for another host only when it
 * shows the task kept in the cloud. That is the same task wherever it is
 * served: task ids are minted once (a UUID at create) and promotion keeps
 * the id, so a cloud row of id X is the task any host knows as X. Otherwise
 * the listing's row is the list host's task of that id, and says nothing
 * about this one.
 */
function listingRowFor(
  listing: TaskListing,
  id: string,
  hostId: string | null,
): TaskListGroupInput | undefined {
  if (hostId !== listing.listHostId && !listing.cloudHomedIds.has(id)) {
    return undefined;
  }
  return listing.listed.get(id);
}

/**
 * What the listing last said of each open task it has stopped showing, as a
 * listing of its own (`listingRowFor`): an unpinned task goes back past the
 * loaded pages, and a refresh drops the pages after the first. The task's
 * serving host is asked only from then on, so this stands until that host
 * answers. Another account's or another computer's listing leaves nothing
 * behind.
 */
function useLeftListing(
  listing: TaskListing,
  openEpicIds: readonly string[],
): TaskListing {
  const [left, setLeft] = useState(EMPTY_LISTING);
  const previous = useRef(listing);
  // Before paint, so the row is never drawn without what the listing said.
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = listing;
    const sameSource =
      before.viewerId === listing.viewerId &&
      before.listHostId === listing.listHostId;
    setLeft((held) => {
      if (!sameSource) return EMPTY_LISTING;
      const listed = new Map<string, TaskListGroupInput>();
      const cloudHomedIds = new Set<string>();
      for (const id of openEpicIds) {
        if (listing.listed.has(id)) continue;
        const source = before.listed.has(id) ? before : held;
        const row = source.listed.get(id);
        if (row === undefined) continue;
        listed.set(id, row);
        if (source.cloudHomedIds.has(id)) cloudHomedIds.add(id);
      }
      return sameRows(held.listed, listed)
        ? held
        : { ...listing, listed, cloudHomedIds };
    });
  }, [listing, openEpicIds]);
  return left;
}

const EMPTY_LISTING: TaskListing = {
  listed: new Map(),
  cloudHomedIds: new Set(),
  listHostId: null,
  viewerId: null,
};

function sameRows(
  a: ReadonlyMap<string, TaskListGroupInput>,
  b: ReadonlyMap<string, TaskListGroupInput>,
): boolean {
  return a.size === b.size && [...a].every(([id, row]) => b.get(id) === row);
}

/**
 * Whether open task `id`, served by `hostId`, is read on that host: when no
 * listing row that may speak for it names its kind.
 */
function readsOnServingHost(
  listing: TaskListing,
  id: string,
  hostId: string | null,
): boolean {
  return (
    hostId !== null &&
    (listingRowFor(listing, id, hostId)?.kind ?? null) === null
  );
}

function openTaskHostRow(
  read: HostTaskRead | undefined,
): TaskListGroupInput | null {
  if (read === undefined || read.row === null) return null;
  const row = groupInputFromTask(read.row);
  if (row === null) return null;
  return read.ownerAnswered ? row : { ...row, ownerUnverified: true };
}

/**
 * Where an open task stands, from what may speak for it and nothing else: the
 * listing (`listingRowFor`) and the word of `hostId`, the host that serves
 * its tab, never another host's row of the same id.
 *
 * Its row: the listing's, with a kind the host names filling a listed row
 * that has none; else the host's own row; until the host answers, the row the
 * listing last had (`useLeftListing`). Where it is kept, highest first:
 * in the cloud once anything trusted has said so (`cloudTaskIds`, or the
 * listing now), for good; then the host's last word; then, for the list's
 * own host, its listing's "local". A task another computer serves that
 * nothing has spoken for yet (that computer has not answered, or its read
 * failed) stays on that computer, never under Personal, until a word moves
 * it. Before the listing has loaded, which computer is the list's is not
 * known, and such a task stands under Personal as before.
 */
function placedOpenTask(input: {
  readonly id: string;
  readonly hostId: string | null;
  readonly listing: TaskListing;
  /** What the listing said before it stopped showing it (`useLeftListing`). */
  readonly leftListing: TaskListing;
  readonly read: HostTaskRead | undefined;
  readonly cloudTaskIds: TaskIdSet;
}): {
  readonly row: TaskListGroupInput | null;
  readonly localHostId: string | null;
} {
  const { id, hostId, listing, read } = input;
  const listedRow =
    listingRowFor(listing, id, hostId) ??
    (read === undefined
      ? listingRowFor(input.leftListing, id, hostId)
      : undefined);
  const hostRow = openTaskHostRow(read);
  const row =
    listedRow === undefined ? hostRow : kindFilled(listedRow, hostRow);
  const cloud =
    listing.cloudHomedIds.has(id) || Object.hasOwn(input.cloudTaskIds, id);
  // Off the list's host the listing speaks only for a cloud task (`cloud`).
  // Until the listing has loaded no host is known to be off it, so nothing is
  // filed under a computer on that ground.
  const local =
    hostId !== null &&
    !cloud &&
    (read?.local ??
      ((listing.listHostId !== null && hostId !== listing.listHostId) ||
        listedRow?.homeLocal === true));
  const localHostId = local ? hostId : null;
  return {
    row: row === null ? null : { ...row, homeLocal: local, localHostId },
    localHostId,
  };
}

/** `listed`, with the kind and colour of `read` where it names none itself. */
function kindFilled(
  listed: TaskListGroupInput,
  read: TaskListGroupInput | null,
): TaskListGroupInput {
  if (listed.kind !== null || read === null || read.kind === null) {
    return listed;
  }
  return { ...listed, kind: read.kind, badgeColor: read.badgeColor };
}

export interface OpenTaskFacts {
  /** The open tasks the facts are about, sorted. */
  readonly openEpicIds: readonly string[];
  /** Each open task's row as the task list reads it, where a read has one. */
  readonly byId: ReadonlyMap<string, TaskListGroupInput>;
  /**
   * The computer each open task is kept only on, as its own host says, for a
   * task no read has a row for yet as well.
   */
  readonly localHostById: ReadonlyMap<string, string>;
  /** Pending creates in this window. A null team means Personal. */
  readonly syncingTeamById: ReadonlyMap<string, string | null>;
  /**
   * The open tasks to read on the host that serves each, by that host: what
   * each host's probe asks about (`HostLocalTasksProbes`).
   */
  readonly unkindedIdsByHost: ReadonlyMap<string, ReadonlyArray<string>>;
  readonly viewerId: string | null;
  /** The computer the list was read from, which serves a task it opens. */
  readonly listHostId: string | null;
}

/**
 * What may speak for each open task (`placedOpenTask`): the task list's
 * loaded pages, which this never pages further, and the word of the host
 * serving its tab for the signed-in account only. Until a session binds,
 * probe the computer that accepted the create if known, then the list's host.
 */
export function useOpenTaskFacts(
  openEpicIds: readonly string[],
  servingHostById: ReadonlyMap<string, string>,
): OpenTaskFacts {
  const listing = useTaskListing();
  const { listHostId, viewerId } = listing;
  const reads = useHostLocalTasksStore((state) =>
    readsForAccount(state, viewerId),
  );
  const cloudTaskIds = useHostLocalTasksStore((state) =>
    cloudTaskIdsForAccount(state, viewerId),
  );
  const syncingTasks = useHostLocalTasksStore((state) =>
    state.accountId === viewerId ? state.syncingTasks : null,
  );
  const unboundTaskHosts = useHostLocalTasksStore((state) =>
    state.accountId === viewerId ? state.unboundTaskHosts : null,
  );
  // A tab may still be opening when the create is recorded. Once its
  // display hint ends, keep the host only for an open, unbound tab.
  useEffect(() => {
    if (unboundTaskHosts === null || unboundTaskHosts.size === 0) return;
    const open = new Set(openEpicIds);
    const remaining = new Map(unboundTaskHosts);
    for (const id of unboundTaskHosts.keys()) {
      if (
        servingHostById.has(id) ||
        (!open.has(id) && !syncingTasks?.has(id))
      ) {
        remaining.delete(id);
      }
    }
    if (remaining.size < unboundTaskHosts.size) {
      useHostLocalTasksStore.setState((state) =>
        state.unboundTaskHosts === unboundTaskHosts
          ? { unboundTaskHosts: remaining }
          : state,
      );
    }
  }, [openEpicIds, servingHostById, syncingTasks, unboundTaskHosts]);
  const servingHostOf = useCallback(
    (id: string): string | null =>
      servingHostById.get(id) ?? unboundTaskHosts?.get(id) ?? listHostId,
    [listHostId, servingHostById, unboundTaskHosts],
  );
  const leftListing = useLeftListing(listing, openEpicIds);
  // Encoded so a new listing that asks the same leaves the probes alone.
  const askKey = JSON.stringify(
    openEpicIds.flatMap((id) => {
      const hostId = servingHostOf(id);
      return hostId !== null && readsOnServingHost(listing, id, hostId)
        ? [[hostId, id]]
        : [];
    }),
  );
  const unkindedIdsByHost = useMemo(() => {
    const byHost = new Map<string, string[]>();
    for (const [hostId, id] of askPairs(askKey)) {
      const ids = byHost.get(hostId);
      if (ids === undefined) byHost.set(hostId, [id]);
      else ids.push(id);
    }
    return byHost;
  }, [askKey]);
  const { byId, localHostById, syncingTeamById, cloudSaid } = useMemo(() => {
    const rows = new Map<string, TaskListGroupInput>();
    const local = new Map<string, string>();
    const syncing = new Map<string, string | null>();
    const cloud: string[] = [];
    for (const id of openEpicIds) {
      const target = syncingTasks?.get(id);
      const hostId = servingHostOf(id);
      const read = hostTaskReadOf(readsOfHost(reads, hostId), id);
      const placement = placedOpenTask({
        id,
        hostId,
        listing,
        leftListing,
        read,
        cloudTaskIds,
      });
      if (placement.row !== null) rows.set(id, placement.row);
      if (placement.localHostId !== null) local.set(id, placement.localHostId);
      // What may say it is in the cloud: the listing, or its own serving
      // host finding it and not keeping it only there. Never another host.
      if (
        listing.cloudHomedIds.has(id) ||
        (read !== undefined && read.row !== null && read.local === false)
      ) {
        cloud.push(id);
      } else if (target !== undefined && hostId === target.hostId) {
        syncing.set(id, target.teamId);
      }
    }
    return {
      byId: rows,
      localHostById: local,
      syncingTeamById: syncing,
      cloudSaid: cloud,
    };
  }, [
    cloudTaskIds,
    leftListing,
    listing,
    openEpicIds,
    reads,
    servingHostOf,
    syncingTasks,
  ]);
  useKeptInCloud(viewerId, cloudSaid);
  return {
    openEpicIds,
    byId,
    localHostById,
    syncingTeamById,
    unkindedIdsByHost,
    viewerId,
    listHostId,
  };
}

/**
 * Keeps, for the window's life, that open tasks were said to be kept in the
 * cloud, so one whose listing row or host answer later goes is not filed
 * under a computer again on an older word (`cloudTaskIds`).
 */
function useKeptInCloud(
  viewerId: string | null,
  taskIds: ReadonlyArray<string>,
): void {
  const markCloud = useHostLocalTasksStore((state) => state.markCloud);
  useEffect(() => {
    if (viewerId !== null && taskIds.length > 0) markCloud(viewerId, taskIds);
  }, [markCloud, taskIds, viewerId]);
}

/** The `[hostId, taskId]` pairs `useOpenTaskFacts` encoded. */
function askPairs(askKey: string): ReadonlyArray<readonly [string, string]> {
  const parsed: unknown = JSON.parse(askKey);
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((pair: unknown) =>
    Array.isArray(pair) &&
    typeof pair[0] === "string" &&
    typeof pair[1] === "string"
      ? [[pair[0], pair[1]] as const]
      : [],
  );
}

/**
 * The task list's rows for the strip's open tabs, with the facts that placed
 * them: each open task is read where its own tab's host serves it, and the
 * list's environments are told which computers have a group of tasks kept
 * only on them. The list mounts
 * `HostLocalTasksProbes` for `facts.unkindedIdsByHost`, which is how a host
 * other than the list's answers.
 */
export function useTaskListRows(input: {
  readonly tabs: ReadonlyArray<HeaderTab>;
  readonly stripRows: readonly StripRow[];
  readonly items: readonly HeaderStripItem[];
  readonly introDrafts: readonly IntroDraft[];
  /** The team a new task belongs to now (`useNewTaskTeamId`), `null` for Personal. */
  readonly newTaskTeamId: string | null;
  readonly environments: readonly TaskListEnvironmentOption[];
  readonly activeItemId: string | null;
}): {
  readonly rows: readonly TaskListTabRow[];
  readonly facts: OpenTaskFacts;
} {
  const {
    tabs,
    stripRows,
    items,
    introDrafts,
    newTaskTeamId,
    environments,
    activeItemId,
  } = input;
  const openEpicIds = useMemo(() => {
    const ids = new Set<string>();
    for (const tab of tabs) {
      if (tab.kind === "epic") ids.add(tab.epicId);
    }
    return [...ids].sort();
  }, [tabs]);
  // The host each open task's tab is served from, where its session says.
  const servingHostById = useMemo(() => {
    const hosts = new Map<string, string>();
    for (const tab of tabs) {
      if (tab.kind === "epic" && tab.hostId !== null) {
        hosts.set(tab.epicId, tab.hostId);
      }
    }
    return hosts;
  }, [tabs]);
  const facts = useOpenTaskFacts(openEpicIds, servingHostById);
  const assistantTaskId = useAssistantTaskId();
  const rows = useMemo(
    () =>
      taskListTabRows({
        stripRows,
        items,
        facts: facts.byId,
        localHostById: facts.localHostById,
        syncingTeamById: facts.syncingTeamById,
        introDrafts,
        newTaskTeamId,
        environments,
        viewerId: facts.viewerId,
        activeItemId,
        assistantTaskId,
      }),
    [
      activeItemId,
      assistantTaskId,
      environments,
      facts.byId,
      facts.localHostById,
      facts.syncingTeamById,
      facts.viewerId,
      introDrafts,
      items,
      newTaskTeamId,
      stripRows,
    ],
  );
  useLocalGroupHosts(rows);
  return { rows, facts };
}

/**
 * Tells the list's environments which computers the list files tasks kept
 * only on them under, so there is a group for each, until the list unmounts.
 */
function useLocalGroupHosts(rows: ReadonlyArray<TaskListGroupInput>): void {
  const hostIds = useMemo(
    () =>
      [
        ...new Set(
          rows.flatMap((row) =>
            row.homeLocal &&
            row.localHostId !== null &&
            row.syncingEnvironmentId === undefined
              ? [row.localHostId]
              : [],
          ),
        ),
      ].sort(),
    [rows],
  );
  const listId = useId();
  const report = useHostLocalTasksStore((state) => state.reportLocalGroupHosts);
  const forget = useHostLocalTasksStore((state) => state.forgetLocalGroupHosts);
  useEffect(() => {
    report(listId, hostIds);
  }, [hostIds, listId, report]);
  // A list that is gone files nothing.
  useEffect(
    () => () => {
      forget(listId);
    },
    [forget, listId],
  );
}

/**
 * The strip items the list lists (`listsTab`), in strip order, each with the
 * facts that place it.
 *
 * A new task keeps its destination during its first sync. Otherwise a
 * task's tab takes its task's row. One no read has a row for yet stands
 * under the computer it is kept on (`localHostById`, which holds a task
 * another computer serves until anything says otherwise), and under Personal
 * otherwise. A new task draft goes where the composer's computer belongs
 * (`newTaskTeamId`'s environment, else Personal), and any other tab (a draft
 * from elsewhere, a layout session) under Personal.
 */
export function taskListTabRows(input: {
  readonly stripRows: readonly StripRow[];
  readonly items: readonly HeaderStripItem[];
  readonly facts: ReadonlyMap<string, TaskListGroupInput>;
  /** The computer each open task is kept only on (`OpenTaskFacts`). */
  readonly localHostById: ReadonlyMap<string, string>;
  readonly syncingTeamById?: ReadonlyMap<string, string | null>;
  readonly introDrafts: readonly IntroDraft[];
  /** The team a new task belongs to now, `null` for Personal. */
  readonly newTaskTeamId: string | null;
  readonly environments: readonly TaskListEnvironmentOption[];
  readonly viewerId: string | null;
  /** The strip item in front. */
  readonly activeItemId: string | null;
  /** The person's assistant task, which is never the one that places a row. */
  readonly assistantTaskId: string | null;
}): readonly TaskListTabRow[] {
  const itemsById = new Map(input.items.map((item) => [item.id, item]));
  const introById = new Map(
    input.introDrafts.map((draft) => [draft.draftId, draft]),
  );
  const personal =
    input.environments.find(
      (environment) => environment.id === TASK_LIST_PERSONAL_ID,
    ) ?? null;
  const newTaskEnvironment =
    input.environments.find(
      (environment) =>
        input.newTaskTeamId !== null &&
        environment.bucket === "team" &&
        environment.ownerId === input.newTaskTeamId,
    ) ??
    personal ??
    PERSONAL_TARGET;
  const rows: TaskListTabRow[] = [];
  for (const stripRow of input.stripRows) {
    const item = itemsById.get(stripRow.itemId);
    if (item === undefined) continue;
    const memberTabs = tabsOf(item);
    const inFront = stripRow.itemId === input.activeItemId;
    // A pair is placed, titled and named by its first listed member that is
    // not a draft, else by its draft: a task split beside History, or beside
    // a draft not sent yet, is that task's row. A pair with Tracy is the other
    // tab's row, Settings and History included, since no fixed row draws it.
    const others = memberTabs.filter(
      (member) =>
        !(member.kind === "epic" && member.epicId === input.assistantTaskId),
    );
    const besideTracy = others.length < memberTabs.length;
    const listed = others.filter(
      (member) => besideTracy || listsTab(member, inFront),
    );
    const tab =
      listed.find((member) => member.kind !== "draft") ?? listed.at(0);
    if (tab === undefined) continue;
    const placed = factsOf(tab, {
      facts: input.facts,
      localHostById: input.localHostById,
      introById,
      newTaskEnvironment,
      personal,
      viewerId: input.viewerId,
    });
    // The host saves locally before uploading. Keep the real home for
    // actions that require a cloud copy, and change only the list section.
    const teamId =
      tab.kind === "epic" ? input.syncingTeamById?.get(tab.epicId) : undefined;
    const syncingEnvironmentId =
      teamId === undefined
        ? undefined
        : taskOwnerEnvironmentId(input.environments, teamId);
    rows.push({
      ...placed,
      ...(syncingEnvironmentId === undefined ? {} : { syncingEnvironmentId }),
      itemId: stripRow.itemId,
      stripIndex: stripRow.stripIndex,
      tab,
      memberTabs,
      split: item.kind === "split",
    });
  }
  return rows;
}

/**
 * Whether the list lists `tab`: a task, each open draft, and a layout session
 * while it is in front.
 * Settings and History are reached from their own buttons.
 */
function listsTab(tab: HeaderTab, inFront: boolean): boolean {
  switch (tab.kind) {
    case "epic":
    case "draft":
      return true;
    case "sample-workspace":
      return inFront;
    case "history":
    case "settings":
    case "home":
      return false;
  }
}

function tabsOf(item: HeaderStripItem): readonly HeaderTab[] {
  if (item.kind === "tab") return [item.tab];
  const tabs: HeaderTab[] = [];
  if (item.left.kind === "tab") tabs.push(item.left.tab);
  if (item.right.kind === "tab") tabs.push(item.right.tab);
  return tabs;
}

const PERSONAL_TARGET: TaskListPlacementTarget = {
  id: TASK_LIST_PERSONAL_ID,
  bucket: "personal",
  ownerId: null,
  hostId: null,
};

function factsOf(
  tab: HeaderTab,
  sources: {
    readonly facts: ReadonlyMap<string, TaskListGroupInput>;
    readonly localHostById: ReadonlyMap<string, string>;
    readonly introById: ReadonlyMap<string, IntroDraft>;
    readonly newTaskEnvironment: TaskListPlacementTarget;
    readonly personal: TaskListEnvironmentOption | null;
    readonly viewerId: string | null;
  },
): TaskListGroupInput {
  const { viewerId } = sources;
  const personal = sources.personal ?? PERSONAL_TARGET;
  if (tab.kind === "epic") {
    const known = sources.facts.get(tab.epicId);
    if (known !== undefined) return known;
    // No read has a row for it yet; its host may still have said it keeps it.
    const localHostId = sources.localHostById.get(tab.epicId) ?? null;
    return groupInputInEnvironment({
      id: tab.epicId,
      title: tab.name,
      kind: null,
      environment:
        localHostId === null
          ? personal
          : {
              id: localEnvironmentId(localHostId),
              bucket: "local",
              ownerId: null,
              hostId: localHostId,
            },
      viewerId,
      draft: false,
    });
  }
  const intro =
    tab.kind === "draft" ? sources.introById.get(tab.id) : undefined;
  if (intro !== undefined) {
    return {
      ...groupInputInEnvironment({
        id: tab.id,
        // The phone has one draft, so its row needs no name of its own.
        title: isMobileApp() ? LANDING_DRAFT_TITLE_FALLBACK : tab.name,
        kind: intro.kind,
        environment: sources.newTaskEnvironment,
        viewerId,
        draft: true,
      }),
      badgeColor: intro.badgeColor,
    };
  }
  return groupInputInEnvironment({
    id: tab.id,
    title: tab.name,
    kind: null,
    environment: personal,
    viewerId,
    draft: tab.kind === "draft",
  });
}
