import { useMemo } from "react";
import type { IntroDraft } from "@/components/task-bots/intro-drafts";
import { useEpicGetTaskContexts } from "@/hooks/epic/use-epic-get-task-contexts-query";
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
  /** Each open task's row as the task list reads it, where a read has one. */
  readonly byId: ReadonlyMap<string, TaskListGroupInput>;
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
 */
export function useOpenTaskFacts(
  openEpicIds: readonly string[],
): OpenTaskFacts {
  const tasksQuery = useCloudEpicTasksQuery(LIST_CLOUD_TASKS_REQUEST, {
    enabled: true,
  });
  const listed = useMemo(() => {
    const map = new Map<string, TaskListGroupInput>();
    for (const task of tasksQuery.tasks) {
      if (hiddenTaskId(task) !== null) continue;
      const row = groupInputFromTask(task);
      if (row !== null) map.set(row.id, row);
    }
    return map;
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
  const byId = useMemo(() => {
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
      const read =
        listedRow === undefined
          ? row
          : { ...listedRow, kind: row.kind, badgeColor: row.badgeColor };
      map.set(
        id,
        contexts.localHomedTaskIds.has(id)
          ? { ...read, homeLocal: true }
          : read,
      );
    }
    return map;
  }, [contexts.localHomedTaskIds, contexts.tasksById, listed]);
  return {
    byId,
    readingIds: contexts.pendingTaskIds,
    viewerId: tasksQuery.currentUserId,
    listHostId: tasksQuery.hostId,
  };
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
};

function factsOf(
  tab: HeaderTab,
  sources: {
    readonly facts: ReadonlyMap<string, TaskListGroupInput>;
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
    return groupInputInEnvironment({
      id: tab.epicId,
      title: tab.name,
      kind: null,
      environment: sources.personal ?? PERSONAL_TARGET,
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
