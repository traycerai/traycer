import {
  dedupSortWorkspaces,
  collectHistoryRepos,
  filterHistoryItems,
  prioritizePinnedHistoryItems,
  resolveHistoryItemEnvironmentId,
  sortHistoryItems,
  workspaceKey,
  type HistoryItem,
  type HistorySortOption,
  type HistoryWorkspaceRef,
} from "@/components/home/data/home-page.data";
import type { TaskListEnvironmentOption } from "@/components/layout/tabs/side-strip/task-list-grouping";
import type { HistoryFacets } from "@/hooks/home/use-history-query";
import type { HistorySearchState } from "@/lib/history-search";
import type {
  HistoryListedPage,
  HistoryListedTask,
} from "@/lib/history-composition/history-row-peer";
import type {
  ListTasksCompleteness,
  ListTasksResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { labelNameKey } from "@traycer/protocol/host/organization/label-name";
import { searchFuzzyMatches } from "@/lib/composer/fuzzy-ranking";

type Items = readonly HistoryItem[];

const SEARCHED: Parameters<typeof searchFuzzyMatches<HistoryItem>>[2] = [
  { name: "title", weight: 0.8 },
  { name: "linkedRepos", weight: 0.2 },
  { name: "pullRequestNumbers", weight: 0.8 },
  { name: "worktreeBranches", weight: 0.8 },
  { name: "worktreePaths", weight: 0.3 },
];

export const NO_FACETS: HistoryFacets = {
  repos: [],
  workspaces: [],
  chatHosts: null,
  ownershipScopes: [],
};

export function facetsOf(facets: ListTasksResponse["facets"]): HistoryFacets {
  if (facets === undefined) return NO_FACETS;
  return {
    repos: facets.repos.map(({ repoIdentifier, count }) => ({
      label: `${repoIdentifier.owner}/${repoIdentifier.repo}`,
      count,
    })),
    workspaces: facets.workspaces.map(({ workspaceIdentifier, count }) => ({
      workspace: workspaceIdentifier,
      count,
    })),
    chatHosts: facets.chatHosts ?? null,
    ownershipScopes: facets.ownershipScopes,
  };
}

/** Every row once, the first page's copy of it winning. */
export function tasksOf(
  pages: readonly HistoryListedPage[],
): readonly HistoryListedTask[] {
  const seen = new Set<string>();
  return pages
    .flatMap((page) => page.tasks)
    .filter((task) => {
      const id = task.epic?.light?.id ?? task.phase?.light?.id;
      if (id === undefined) return true;
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
}

const CLOUD_PAGE = ["settled", "pending", "unavailable"] as const;
const FACETS = ["server", "partial"] as const;
const LOCAL_ROWS = [
  "none",
  "present",
  "truncated",
  "suppressed-unprovable-filter",
] as const;
const SORT = ["server", "loaded-union"] as const;

function worse<T>(order: readonly T[], left: T, right: T): T {
  return order.indexOf(right) > order.indexOf(left) ? right : left;
}

/** What every page together leaves out. Null when no page said. */
export function completenessOf(
  pages: readonly HistoryListedPage[],
): ListTasksCompleteness | null {
  let all: ListTasksCompleteness | null = null;
  for (const { completeness } of pages) {
    if (completeness === undefined) continue;
    all =
      all === null
        ? completeness
        : {
            cloudPage: worse(CLOUD_PAGE, all.cloudPage, completeness.cloudPage),
            facets: worse(FACETS, all.facets, completeness.facets),
            localRows: worse(LOCAL_ROWS, all.localRows, completeness.localRows),
            sort: worse(SORT, all.sort, completeness.sort),
          };
  }
  return all;
}

export interface Placement {
  readonly environments: readonly TaskListEnvironmentOption[];
  readonly viewerId: string | null;
  readonly answered: boolean;
}

function matchesLabels(item: HistoryItem, search: HistorySearchState): boolean {
  const wanted = new Set(search.labelNames?.map(labelNameKey));
  if (wanted.size === 0) return true;
  if (item.taskType !== "epic") return false;
  const has = new Set(
    item.organization?.labels.map(({ name }) => labelNameKey(name)),
  );
  return search.labelMode === "all"
    ? [...wanted].every((key) => has.has(key))
    : [...wanted].some((key) => has.has(key));
}

function matchesEnvironments(
  item: HistoryItem,
  search: HistorySearchState,
  { environments, viewerId, answered }: Placement,
): boolean {
  const wanted = (search.environmentIds ?? []).map((id) => id.trim());
  if (wanted.length === 0) return true;
  if (!answered) return false;
  const id = resolveHistoryItemEnvironmentId(
    item,
    environments,
    viewerId,
    answered,
  );
  return id !== null && wanted.includes(id);
}

/** The rows that match every filter but the typed words. */
export function filterItems(
  items: Items,
  search: HistorySearchState,
  placement: Placement,
): Items {
  const filtered = filterHistoryItems(items, {
    repoNames: search.repos,
    repoMatchMode: search.repoMode,
    workspaces: search.workspaces,
    workspaceMatchMode: search.workspaceMode,
    chatHosts: search.chatHosts,
    chatHostMatchMode: search.chatHostMode,
    ownershipScopes: search.ownershipScopes,
  });
  const kinds = search.taskKinds ?? [];
  if (
    kinds.length === 0 &&
    (search.labelNames?.length ?? 0) === 0 &&
    (search.environmentIds?.length ?? 0) === 0
  )
    return filtered;
  return filtered.filter(
    (item) =>
      isCloudItem(item) &&
      (kinds.length === 0 ||
        (item.taskType === "epic" &&
          item.kind !== null &&
          item.kind !== undefined &&
          kinds.includes(item.kind))) &&
      matchesLabels(item, search) &&
      matchesEnvironments(item, search, placement),
  );
}

/** Labels, kinds and environments are judged by the cloud, so only its rows match. */
export function isCloudItem(item: HistoryItem): boolean {
  return item.isLocalHome !== true && item.isPreservedOrphan !== true;
}

function sortItems(
  items: Items,
  sort: HistorySortOption,
  query: string,
): Items {
  if ((sort === "relevance" && query.length > 0) || sort === "last-viewed")
    return prioritizePinnedHistoryItems(items);
  // An older computer orders by activity and then drops the key, so its order stands.
  if (
    (sort === "recent" || sort === "relevance") &&
    items.some((item) => item.recentAtMs === undefined)
  )
    return prioritizePinnedHistoryItems(items);
  return sortHistoryItems(items, sort);
}

/** Rows the server answered this search with, plus `extras` found here. */
export function settledItems(
  items: Items,
  extras: number,
  search: HistorySearchState,
): Items {
  return extras > 0 ||
    search.sort === "recent" ||
    search.sort === "created-desc"
    ? sortItems(items, search.sort, search.query.trim())
    : prioritizePinnedHistoryItems(items);
}

/** Another search's rows narrowed to this one, shown until its own arrive. */
export function previewItems(
  items: Items,
  search: HistorySearchState,
  placement: Placement,
): Items {
  const filtered = filterItems(items, search, placement);
  const query = search.query.trim();
  if (query.length === 0) return sortItems(filtered, search.sort, query);
  const matches = searchFuzzyMatches(filtered, query, SEARCHED, {
    adjustScore: null,
    compareTies: null,
  }).map(({ item }) => item);
  if (
    search.sort !== "recent" ||
    filtered.every((item) => item.recentAtMs !== undefined)
  )
    return sortItems(matches, search.sort, query);
  const ids = new Set(matches.map(({ id }) => id));
  return sortItems(
    filtered.filter(({ id }) => ids.has(id)),
    search.sort,
    query,
  );
}

/** The server's options in its order, then any only the rows here carry. */
export function repoOptions(
  facets: HistoryFacets,
  items: Items,
  partial: boolean,
): readonly string[] {
  const served = facets.repos.map(({ label }) => label);
  if (served.length > 0 && !partial) return served;
  return [...new Set([...served, ...collectHistoryRepos(items)])];
}

export function workspaceOptions(
  facets: HistoryFacets,
  items: Items,
  partial: boolean,
): readonly HistoryWorkspaceRef[] {
  const served = facets.workspaces.map(({ workspace }) => workspace);
  if (served.length > 0 && !partial) return served;
  const known = new Set(served.map(workspaceKey));
  const here = dedupSortWorkspaces(
    ...items.map((item) => item.linkedWorkspaces),
  );
  return [...served, ...here.filter((item) => !known.has(workspaceKey(item)))];
}
