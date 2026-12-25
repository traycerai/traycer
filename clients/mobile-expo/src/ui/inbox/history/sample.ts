import {
  sortHistoryItems,
  toHistoryRecencyBucket,
  formatUpdatedLabel,
  type HistoryItem,
} from "@/components/home/data/home-page.data";
import type { HistorySearchState } from "@/lib/history-search";
import type { ComputerClient, Task } from "../../../client";
import { createPlane } from "../../../live/directory/plane";
import type {
  HistoryFeed,
  HistorySource,
} from "../../../live/directory/history";

function sampleItem(task: Task): HistoryItem {
  const updatedAtMs = task.updatedAt ?? 0;
  const recentAtMs = task.recentAt ?? updatedAtMs;
  return {
    id: task.id,
    epicId: task.id,
    taskType: "epic",
    kind: task.kind ?? "task",
    title: task.title,
    initialUserPrompt: "",
    createdAtMs: task.createdAt ?? updatedAtMs,
    updatedAtMs,
    updatedLabel: formatUpdatedLabel(updatedAtMs),
    updatedBucket: toHistoryRecencyBucket(updatedAtMs, Date.now()),
    recentAtMs,
    linkedRepos: [],
    linkedWorkspaces: [],
    chatHostIds: null,
    pullRequestNumbers: [],
    worktreeBranches: [],
    worktreePaths: [],
    ownership: "mine",
    permissionRole: "owner",
    isPinned: task.pinned ?? false,
    listedByPeerId: "sample",
  };
}

const empty: HistoryFeed = {
  status: "loading",
  error: null,
  items: [],
  hasMore: false,
  loadingMore: false,
  moreError: null,
  sort: "recent",
  createdSortAvailable: true,
  facets: null,
  availableRepos: [],
  availableWorkspaces: [],
  completeness: null,
  cloudPagePending: false,
  chatHostFilterUnsupported: false,
  filterUnsupported: null,
};

const listed = new WeakMap<ComputerClient, readonly Task[]>();

/** The sample workspace's tasks, searched by title. */
export function sampleHistory(
  computer: ComputerClient,
  search: HistorySearchState,
): HistorySource {
  const wanted = search.query.trim().toLowerCase();
  const kinds = search.taskKinds ?? [];
  const matching = (tasks: readonly Task[]): HistoryFeed => {
    const items = tasks
      .map(sampleItem)
      .filter(
        (item) =>
          item.title.toLowerCase().includes(wanted) &&
          (!kinds.length || kinds.includes(item.kind ?? "task")),
      );
    return {
      ...empty,
      status: "ready",
      sort: search.sort,
      items: sortHistoryItems(items, search.sort),
    };
  };
  const refresh = async () => {
    const tasks = await computer.tasks();
    listed.set(computer, tasks);
    plane.set(matching(tasks));
  };
  const known = listed.get(computer);
  const plane = createPlane<HistoryFeed>(
    known ? matching(known) : empty,
    () => {
      void refresh();
      return () => undefined;
    },
  );
  return {
    get: plane.get,
    subscribe: plane.subscribe,
    refresh,
    loadMore: () => Promise.resolve(),
  };
}
