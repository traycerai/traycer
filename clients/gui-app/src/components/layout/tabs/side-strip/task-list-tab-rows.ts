import { useEffect, useId, useMemo } from "react";
import type { IntroDraft } from "@/components/task-bots/intro-drafts";
import {
  useEpicGetTaskContexts,
  type EpicTaskContexts,
} from "@/hooks/epic/use-epic-get-task-contexts-query";
import {
  useHostLocalTasksStore,
  type HostHomeAnswers,
} from "@/stores/layout/host-local-tasks-store";
import { useCloudEpicTasksQuery } from "@/hooks/epics/use-cloud-epic-tasks-query";
import { LIST_CLOUD_TASKS_REQUEST } from "@/lib/cloud-epic-tasks-query";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import type { HeaderTab } from "@/stores/tabs/types";
import type { HeaderStripItem } from "@/stores/tabs/use-header-tabs";
import type { StripRow, StripRowGroupStart } from "../tab-strip-rows";
import {
  groupInputFromTask,
  groupInputInEnvironment,
  hiddenTaskId,
  localEnvironmentId,
  TASK_LIST_PERSONAL_ID,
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
  /** The tab group the item is in, drawn as a block around its run. */
  readonly group: StripRowGroupStart | null;
  /** The row is a draft not yet sent. */
  readonly draft: boolean;
}

export interface OpenTaskFacts {
  /** The open tasks the facts are about, sorted. */
  readonly openEpicIds: readonly string[];
  /** Each open task's row as the task list reads it, where a read has one. */
  readonly byId: ReadonlyMap<string, TaskListGroupInput>;
  /**
   * The computer each open task is kept only on, as its own host says (or a
   * listing does), for a task no read has a row for yet as well.
   */
  readonly localHostById: ReadonlyMap<string, string>;
  /**
   * The open tasks whose list facts name no kind, by the host serving each:
   * what each host's probe asks about (`HostLocalTasksProbes`).
   */
  readonly unkindedIdsByHost: ReadonlyMap<string, ReadonlyArray<string>>;
  /** The open tasks whose read by id is still on its way, with no answer yet. */
  readonly readingIds: ReadonlySet<string>;
  readonly viewerId: string | null;
  /** The computer the list was read from, which serves a task it opens. */
  readonly listHostId: string | null;
}

/**
 * What the reads already held say about the open tasks: the task list's
 * loaded pages, which other surfaces load too and which this never pages
 * further, and a read by id of each open task those pages do not name or
 * name without a kind. A list page's row wins over a read by id, except that
 * a kind the read names fills a listed row that has none.
 *
 * Where a task is kept, highest first: a listing that shows it in the cloud;
 * then its own host's answer (`servingHostById`, the list's host for the
 * rest), from that host's probe or, for a task the list's host serves, this
 * read and then the listing's "local", which is that host's; and with no
 * answer, Personal. Another host's answer about a task of the same id never
 * moves it.
 */
export function useOpenTaskFacts(
  openEpicIds: readonly string[],
  servingHostById: ReadonlyMap<string, string>,
): OpenTaskFacts {
  const tasksQuery = useCloudEpicTasksQuery(LIST_CLOUD_TASKS_REQUEST, {
    enabled: true,
  });
  const { listed, cloudHomedIds } = useMemo(() => {
    const map = new Map<string, TaskListGroupInput>();
    const cloud = new Set<string>();
    for (const task of tasksQuery.tasks) {
      if (hiddenTaskId(task) !== null) continue;
      const row = groupInputFromTask(task);
      if (row === null) continue;
      map.set(row.id, row);
      if (task.home === "cloud") cloud.add(row.id);
    }
    return { listed: map, cloudHomedIds: cloud };
  }, [tasksQuery.tasks]);
  const readKey = openEpicIds
    .filter((id) => (listed.get(id)?.kind ?? null) === null)
    .join("\n");
  const readIds = useMemo(
    () => (readKey.length === 0 ? [] : readKey.split("\n")),
    [readKey],
  );
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const contexts = useEpicGetTaskContexts(readIds, tasksQuery.currentUserId, {
    enabled: cloudAuthorized,
  });
  const read = useMemo(() => {
    if (contexts.tasksById.size === 0) return listed;
    const map = new Map(listed);
    for (const [id, task] of contexts.tasksById) {
      if (hiddenTaskId(task) !== null) continue;
      const row = groupInputFromTask(task);
      if (row === null) continue;
      const listedRow = map.get(id);
      if (
        listedRow !== undefined &&
        (listedRow.kind !== null || row.kind === null)
      ) {
        continue;
      }
      map.set(
        id,
        listedRow === undefined
          ? row
          : { ...listedRow, kind: row.kind, badgeColor: row.badgeColor },
      );
    }
    return map;
  }, [contexts.tasksById, listed]);
  const listHostId = tasksQuery.hostId;
  const hostAnswers = useHostLocalTasksStore((state) => state.byHost);
  const localHostById = useMemo(() => {
    const placed = new Map<string, string>();
    for (const id of openEpicIds) {
      const hostId = servingHostById.get(id) ?? listHostId;
      if (hostId === null || cloudHomedIds.has(id)) continue;
      const answer = hostAnswerFor(id, hostId, {
        hostAnswers,
        listHostId,
        contexts,
        listedLocal: listed.get(id)?.homeLocal === true,
      });
      if (answer === true) placed.set(id, hostId);
    }
    return placed;
  }, [
    cloudHomedIds,
    contexts,
    hostAnswers,
    listHostId,
    listed,
    openEpicIds,
    servingHostById,
  ]);
  const byId = useMemo(() => {
    const map = new Map(read);
    for (const [id, row] of read) {
      const hostId = localHostById.get(id) ?? null;
      map.set(id, { ...row, homeLocal: hostId !== null, localHostId: hostId });
    }
    return map;
  }, [localHostById, read]);
  const unkindedIdsByHost = useMemo(() => {
    const byHost = new Map<string, string[]>();
    for (const id of readIds) {
      const hostId = servingHostById.get(id) ?? listHostId;
      if (hostId === null) continue;
      const ids = byHost.get(hostId);
      if (ids === undefined) byHost.set(hostId, [id]);
      else ids.push(id);
    }
    return byHost;
  }, [listHostId, readIds, servingHostById]);
  return {
    openEpicIds,
    byId,
    localHostById,
    unkindedIdsByHost,
    readingIds: contexts.pendingTaskIds,
    viewerId: tasksQuery.currentUserId,
    listHostId,
  };
}

/**
 * What `hostId` says about where task `id` is kept: `true` only on it,
 * `false` not, `null` no answer. Its probe's answer, live or cached; for a
 * task the list's own host serves, where the probe has none, the list's own
 * read by id and then that host's listing, which says only "local".
 */
function hostAnswerFor(
  id: string,
  hostId: string,
  sources: {
    readonly hostAnswers: Readonly<Record<string, HostHomeAnswers>>;
    readonly listHostId: string | null;
    readonly contexts: Pick<
      EpicTaskContexts,
      "homeAnsweredTaskIds" | "localHomedTaskIds"
    >;
    readonly listedLocal: boolean;
  },
): boolean | null {
  const answers = Object.hasOwn(sources.hostAnswers, hostId)
    ? sources.hostAnswers[hostId]
    : undefined;
  if (answers !== undefined && Object.hasOwn(answers, id)) return answers[id];
  if (hostId !== sources.listHostId) return null;
  if (sources.contexts.homeAnsweredTaskIds.has(id)) {
    return sources.contexts.localHomedTaskIds.has(id);
  }
  return sources.listedLocal ? true : null;
}

/**
 * The task list's rows for the strip's open tabs, with the facts that placed
 * them: each open task is read where its own tab's host serves it (the list's
 * host where its session names none), and the environment switcher is told
 * which computers have a group of tasks kept only on them. The list mounts
 * `HostLocalTasksProbes` for `facts.unkindedIdsByHost`, which is how a host
 * other than the list's answers.
 */
export function useTaskListRows(input: {
  readonly tabs: ReadonlyArray<HeaderTab>;
  readonly stripRows: readonly StripRow[];
  readonly items: readonly HeaderStripItem[];
  readonly introDrafts: readonly IntroDraft[];
  readonly environments: readonly TaskListEnvironmentOption[];
  readonly tickedIds: ReadonlySet<string>;
}): {
  readonly rows: readonly TaskListTabRow[];
  readonly facts: OpenTaskFacts;
} {
  const { tabs, stripRows, items, introDrafts, environments, tickedIds } =
    input;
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
  const rows = useMemo(
    () =>
      taskListTabRows({
        stripRows,
        items,
        facts: facts.byId,
        localHostById: facts.localHostById,
        introDrafts,
        environments,
        tickedIds,
        viewerId: facts.viewerId,
      }),
    [
      environments,
      facts.byId,
      facts.localHostById,
      facts.viewerId,
      introDrafts,
      items,
      stripRows,
      tickedIds,
    ],
  );
  useLocalGroupHosts(rows);
  return { rows, facts };
}

/**
 * Tells the environment switcher which computers the list files tasks kept
 * only on them under, so it lists a group for each, until the list unmounts.
 */
function useLocalGroupHosts(rows: ReadonlyArray<TaskListGroupInput>): void {
  const hostIds = useMemo(
    () =>
      [
        ...new Set(
          rows.flatMap((row) =>
            row.homeLocal && row.localHostId !== null ? [row.localHostId] : [],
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
 * The strip's items in strip order, each with the facts that place it.
 *
 * A task's tab takes its task's row; one no read has answered yet stands under
 * Personal until one does. A new task or factory draft goes where it was
 * started, and any other tab (a draft from elsewhere, a layout session) under
 * the first ticked environment, as a new task would.
 */
export function taskListTabRows(input: {
  readonly stripRows: readonly StripRow[];
  readonly items: readonly HeaderStripItem[];
  readonly facts: ReadonlyMap<string, TaskListGroupInput>;
  /** The computer each open task is kept only on (`OpenTaskFacts`). */
  readonly localHostById: ReadonlyMap<string, string>;
  readonly introDrafts: readonly IntroDraft[];
  readonly environments: readonly TaskListEnvironmentOption[];
  readonly tickedIds: ReadonlySet<string>;
  readonly viewerId: string | null;
}): readonly TaskListTabRow[] {
  const itemsById = new Map(input.items.map((item) => [item.id, item]));
  const introById = new Map(
    input.introDrafts.map((draft) => [draft.draftId, draft]),
  );
  const personal = input.environments.find(
    (environment) => environment.id === TASK_LIST_PERSONAL_ID,
  );
  const firstTicked =
    input.environments.find((environment) =>
      input.tickedIds.has(environment.id),
    ) ?? personal;
  const rows: TaskListTabRow[] = [];
  for (const stripRow of input.stripRows) {
    const item = itemsById.get(stripRow.itemId);
    if (item === undefined) continue;
    const memberTabs = tabsOf(item);
    const tab = memberTabs.at(0);
    if (tab === undefined) continue;
    const placed = factsOf(tab, {
      facts: input.facts,
      localHostById: input.localHostById,
      introById,
      personal: personal ?? null,
      fallback: firstTicked ?? null,
      viewerId: input.viewerId,
    });
    rows.push({
      ...placed,
      itemId: stripRow.itemId,
      stripIndex: stripRow.stripIndex,
      tab,
      memberTabs,
      split: item.kind === "split",
      group: stripRow.group,
      draft: tab.kind === "draft",
    });
  }
  return rows;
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
    readonly personal: TaskListEnvironmentOption | null;
    readonly fallback: TaskListEnvironmentOption | null;
    readonly viewerId: string | null;
  },
): TaskListGroupInput {
  const { viewerId } = sources;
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
          ? (sources.personal ?? PERSONAL_TARGET)
          : {
              id: localEnvironmentId(localHostId),
              bucket: "local",
              ownerId: null,
              hostId: localHostId,
            },
      viewerId,
    });
  }
  const intro =
    tab.kind === "draft" ? sources.introById.get(tab.id) : undefined;
  if (intro !== undefined) {
    return {
      ...groupInputInEnvironment({
        id: tab.id,
        title: intro.kind === "factory" ? "New factory" : "New task",
        kind: intro.kind,
        environment: intro.environment,
        viewerId,
      }),
      badgeColor: intro.badgeColor,
    };
  }
  return groupInputInEnvironment({
    id: tab.id,
    title: tab.name,
    kind: null,
    environment: sources.fallback ?? PERSONAL_TARGET,
    viewerId,
  });
}
