import {
  taskOrganization,
  useOrganizationTaskSlices,
  useOrganizationTasks,
} from "@/hooks/organization/organization-context";
import type {
  HistoryItem,
  HistoryOwnershipScope,
  HistorySortOption,
  HistoryWorkspaceRef,
} from "@/components/home/data/home-page.data";
import {
  buildHistoryItemsFromTasks,
  collectHistoryRepos,
  dedupSortWorkspaces,
  EMPTY_LOCAL_HOMED_TASK_IDS,
  filterHistoryItems,
  historyPullRequestQueryNumber,
  historyPullRequestSearchEpicIds,
  historyWorktreeSearchEpicIds,
  prioritizePinnedHistoryItems,
  sortHistoryItems,
  withHistoryContextLocalHome,
  withHistoryItemWorktreeMetadata,
  workspaceKey,
} from "@/components/home/data/home-page.data";
import { useCloudEpicTasksQuery } from "@/hooks/epics/use-cloud-epic-tasks-query";
import { useHostNegotiatedMethodVersion } from "@/hooks/host/use-host-negotiated-method-version";
import { useOptionalHostClient } from "@/lib/host";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import type { HistoryListedTask } from "@/lib/history-composition/history-row-peer";
import { useDebouncedValue } from "@/hooks/ui/use-debounced-value";
import { useEpicGetTaskContexts } from "@/hooks/epic/use-epic-get-task-contexts-query";
import {
  useTaskWorktreeMetadata,
  useWorktreeHostActivityIndex,
  useWorktreeHostIndex,
} from "@/hooks/worktree/use-task-worktree-metadata-query";
import {
  historySortForHost,
  listCloudTasksRequestForHistorySearch,
  negotiatedListTasksSortsByCreated,
  type ListCloudTasksRequest,
} from "@/lib/cloud-epic-tasks-query";
import { readHistoryPagePeerId } from "@/lib/cloud-epic-tasks-query/query";
import type {
  ListTasksCompleteness,
  ListTasksResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { TaskKind } from "@traycer/protocol/host/epic/task-kind";
import { labelNameKey } from "@traycer/protocol/host/organization/label-name";
import type { WorktreeHostEntryV12 } from "@traycer/protocol/host/worktree-schemas";
import type { HistorySearchState } from "@/lib/history-search";
import {
  HISTORY_SEARCH_DEBOUNCE_MS,
  patchHistorySearch,
} from "@/lib/history-search";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import Fuse, { type IFuseOptions } from "fuse.js";
import { useCallback, useMemo, useState } from "react";

const LOCAL_FUSE_OPTIONS: IFuseOptions<HistoryItem> = {
  includeScore: false,
  ignoreLocation: true,
  threshold: 0.4,
  minMatchCharLength: 1,
  keys: [
    { name: "title", weight: 0.8 },
    { name: "linkedRepos", weight: 0.2 },
    { name: "pullRequestNumbers", weight: 0.8 },
    { name: "worktreeBranches", weight: 0.8 },
    { name: "worktreePaths", weight: 0.3 },
  ],
};

export interface UseHistoryQueryParams {
  search: HistorySearchState;
  nowMs: number | null;
}

export interface UseHistoryQueryResult {
  data: HistoryFetchResult | undefined;
  isPending: boolean;
  isFetching: boolean;
  /** The current search's count is provisional, unlike a same-query refresh. */
  readonly isCountPending: boolean;
  error: Error | null;
  hostId: string | null;
  readonly readPagePeerId?: () => string | null;
  /**
   * The order these rows are in: the search's own sort, except that a saved
   * `created-desc` reads as `recent` on a host that cannot order by creation.
   * Name the rows and their timestamps by this, not by the search.
   */
  readonly sort: HistorySortOption;
  /** Whether this host can order by creation date, so a menu may offer it. */
  readonly createdSortAvailable: boolean;
  /**
   * The identity these rows were scoped to - `resolveCloudTasksUserId`'s
   * WIDENED answer, which admits an `unverified` session's local plane. Cache
   * identity for a follow-up read of the same rows (the phone's in-progress
   * backfill), never an authorization to spend the cloud capability.
   */
  readonly currentUserId: string | null;
  /** Stable identity for local worktree/PR matches captured by bulk fetches. */
  readonly localContextMatchKey: string;
  /** Canonical request identity for scoped activity reconciliation. */
  readonly activityRefreshScope: string;
  refetch: () => Promise<unknown>;
  /**
   * Refresh only the task page when reconciling a chat activity edge. Keeps
   * the pages loaded with "Show more"; see `refetchKeepingPages`.
   */
  refetchTasks: () => Promise<unknown>;
  fetchNextPage: () => void;
  fetchAllItems: (
    signal: AbortSignal,
  ) => Promise<readonly HistoryItem[] | null>;
  hasNextPage: boolean;
  hasUnloadedItems: boolean;
  isFetchingNextPage: boolean;
  /**
   * True while the local-first revalidation leg is outstanding - the rendered
   * page is a LOCAL snapshot and its cloud half has not landed yet.
   *
   * The follow-up runs under its own ephemeral query key, so it is invisible to
   * `isFetching` and to every other flag here. A caller that renders an
   * empty-history message must consult this first: the host answers a
   * caller-owned tombstone with an immediate `{tasks: [], cloudPage: "pending"}`
   * page, which is an account nobody has finished asking about, not an empty
   * one.
   */
  readonly cloudPagePending: boolean;
}

function useHistoryTaskContexts(
  taskIds: readonly string[],
  userId: string | null,
) {
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const contextComputerId = useSelectionAuthorityStore((state) =>
    state.servingPeer?.kind === "computer" ? state.servingPeer.hostId : null,
  );
  const authorizedComputerId = cloudAuthorized ? contextComputerId : null;
  const peerId =
    readProcessHostRpcTierPlan().pool === null
      ? undefined
      : authorizedComputerId;
  // History's identity includes unverified sessions for local rows. The
  // context lookup can spend cloud authority, so it needs the actual verdict.
  return useEpicGetTaskContexts(taskIds, userId, {
    enabled: cloudAuthorized && peerId !== null,
    hostId: peerId,
  });
}

export function useHistoryQuery(
  params: UseHistoryQueryParams,
): UseHistoryQueryResult {
  // The same client `useCloudEpicTasksQuery` sends on, so the sort it is
  // handed is one its host accepts.
  const historyClient = useOptionalHostClient();
  const listTasksVersion = useHostNegotiatedMethodVersion(
    historyClient,
    "epic.listTasks",
  );
  const createdSortAvailable =
    negotiatedListTasksSortsByCreated(listTasksVersion);
  const effectiveSearch = useMemo(() => {
    const sort = historySortForHost(params.search.sort, createdSortAvailable);
    return sort === params.search.sort
      ? params.search
      : { ...params.search, sort };
  }, [createdSortAvailable, params.search]);
  const trimmedQuery = effectiveSearch.query.trim();
  const debouncedQuery = useDebouncedValue(
    trimmedQuery,
    HISTORY_SEARCH_DEBOUNCE_MS,
  );
  const [fallbackNowMs] = useState(() => Date.now());
  const nowMs = params.nowMs ?? fallbackNowMs;
  // Branch/worktree strings and PR numbers live only in local worktree
  // metadata, never in the cloud task index. The cloud query stays a plain
  // text search; local matches are resolved to epic ids here and fetched by
  // id (`epic.getTaskContexts`) as an additive union below. PR matching needs
  // the activity-enriched listing (`prNumber` is null on the cheap index), so
  // that heavier host-wide probe is gated on a PR-shaped query.
  const worktreeIndex = useWorktreeHostIndex(true);
  const pullRequestQueryNumber = historyPullRequestQueryNumber(debouncedQuery);
  const isPullRequestNumberQuery = pullRequestQueryNumber !== null;
  const activityIndex = useWorktreeHostActivityIndex(isPullRequestNumberQuery);
  const localTaskIds = useMemo(
    () =>
      Array.from(
        new Set([
          ...historyWorktreeSearchEpicIds(
            debouncedQuery,
            worktreeIndex.worktrees,
          ),
          ...(pullRequestQueryNumber === null
            ? []
            : historyPullRequestSearchEpicIds(
                pullRequestQueryNumber,
                activityIndex.worktrees,
              )),
        ]),
      ).sort((left, right) => left.localeCompare(right)),
    [
      activityIndex.worktrees,
      debouncedQuery,
      pullRequestQueryNumber,
      worktreeIndex.worktrees,
    ],
  );
  const request = useMemo<ListCloudTasksRequest>(() => {
    const search = patchHistorySearch(effectiveSearch, {
      query: debouncedQuery,
    });
    return listCloudTasksRequestForHistorySearch(search);
  }, [debouncedQuery, effectiveSearch]);
  const activityRefreshScope = useMemo(
    () => JSON.stringify(request),
    [request],
  );
  const {
    hostId,
    currentUserId,
    tasks,
    query: tasksQuery,
    firstPage,
    presentsCachedPage,
    firstPagePending,
    firstPageError,
    fetchNextPage,
    fetchAllPages,
    hasNextPage,
    hasUnloadedItems,
    isFetchingNextPage,
    // The GUARDED refresh, not `tasksQuery.refetch`. TanStack's own `refetch`
    // overrides `enabled` and resets the page identity before the dispatch-time
    // verdict check can refuse the cloud leg, so a pull-to-refresh that held
    // the raw callback across a demotion (or on a pre-1.6 host after the
    // verdict was withdrawn) discarded every retained cursor page for a
    // request it then never sent. The hook's callback re-reads the verdict at
    // dispatch and resolves without touching the list when it refuses.
    refetch: refetchCloudTasks,
    refetchKeepingPages: refetchCloudTasksKeepingPages,
    isCloudPagePending,
    completeness: unionCompleteness,
    initialLegRefused,
  } = useCloudEpicTasksQuery(request, { enabled: true });
  const readPagePeerId = useCallback(
    () =>
      readHistoryPagePeerId(
        historyClient,
        historyClient?.getActiveHostId() ?? hostId,
        request,
      ),
    [historyClient, hostId, request],
  );
  const chatHostFilterActive = effectiveSearch.chatHosts.length > 0;
  const isQueryDebouncing = debouncedQuery !== trimmedQuery;
  const shouldProjectLocally =
    isQueryDebouncing || tasksQuery.isFetching || tasksQuery.isPlaceholderData;
  const taskContexts = useHistoryTaskContexts(localTaskIds, currentUserId);
  const pageItems = useCallback(
    (pageTasks: readonly HistoryListedTask[]) => {
      const items = buildHistoryItemsFromTasks(
        pageTasks,
        nowMs,
        currentUserId,
        EMPTY_LOCAL_HOMED_TASK_IDS,
      );
      if (taskContexts.localHomedTaskIds.size === 0) return items;
      return items.map((item) =>
        taskContexts.localHomedTaskIds.has(item.epicId)
          ? withHistoryContextLocalHome(
              item,
              taskContexts.tasksById.get(item.epicId)?.pinned,
            )
          : item,
      );
    },
    [
      currentUserId,
      nowMs,
      taskContexts.localHomedTaskIds,
      taskContexts.tasksById,
    ],
  );
  const baseItems = useMemo(() => pageItems(tasks), [pageItems, tasks]);
  const organization = useOrganizationTasks([
    ...baseItems
      .filter(
        (item) =>
          item.taskType === "epic" &&
          !item.isLocalHome &&
          !item.isPreservedOrphan,
      )
      .map((item) => item.epicId),
    ...[...taskContexts.tasksById.keys()].filter(
      (id) => !taskContexts.localHomedTaskIds.has(id),
    ),
  ]);
  const organizationSlices = useOrganizationTaskSlices();
  const contextItems = useMemo(
    () =>
      filterHistoryItemsLocally(
        buildHistoryItemsFromTasks(
          [...taskContexts.tasksById.values()],
          nowMs,
          currentUserId,
          // `epic.getTaskContexts` cannot put `home` on the row, so the home
          // marker for these arrives beside them. A local epic reached ONLY
          // through this path - matched by worktree branch, path, or PR
          // number - has no other source for it.
          taskContexts.localHomedTaskIds,
        ).map((item) => ({
          ...item,
          organization: taskOrganization(
            organizationSlices,
            item.epicId,
            item.organization,
          ),
        })),
        effectiveSearch,
      ),
    [
      currentUserId,
      nowMs,
      effectiveSearch,
      taskContexts.tasksById,
      taskContexts.localHomedTaskIds,
      organizationSlices,
    ],
  );
  // Locally matched tasks are unioned under the cloud page: the cloud rows
  // keep their server order and the id-fetched extras are appended (dedup by
  // row id). Extras respect the structured filters via the local predicate
  // above; the ordering pass happens in the `data` memo.
  const { allBaseItems, contextExtrasCount } = useMemo(() => {
    if (contextItems.length === 0) {
      return { allBaseItems: baseItems, contextExtrasCount: 0 };
    }
    const seen = new Set(baseItems.map((item) => item.id));
    const extras = contextItems.filter((item) => !seen.has(item.id));
    return {
      allBaseItems: extras.length === 0 ? baseItems : [...baseItems, ...extras],
      contextExtrasCount: extras.length,
    };
  }, [baseItems, contextItems]);
  const historyEpicIds = useMemo(
    () => allBaseItems.map((item) => item.epicId),
    [allBaseItems],
  );
  const worktreeMetadata = useTaskWorktreeMetadata(historyEpicIds);
  const worktreesByEpicId = worktreeMetadata.worktreesByEpicId;
  const allItems = useMemo(
    () =>
      withHistoryItemWorktreeMetadata(
        allBaseItems.map((item) => ({
          ...item,
          organization: taskOrganization(
            organizationSlices,
            item.epicId,
            item.organization,
          ),
        })),
        worktreesByEpicId,
      ),
    [allBaseItems, worktreesByEpicId, organizationSlices],
  );

  const data = useMemo<HistoryFetchResult | undefined>(() => {
    // Ahead of the `undefined` guard, because the refusal PRODUCES that
    // `undefined` and would otherwise be indistinguishable from a first load.
    // A settled result is the whole point: it is what moves the panel off the
    // spinner and onto a sentence that names the actual condition. A cached
    // page needs no dispatch: it is shown, stating itself as cached, and the
    // refusal still holds for the request it stands in for.
    if (initialLegRefused && !presentsCachedPage) {
      return {
        items: [],
        availableRepos: EMPTY_REPOS,
        availableWorkspaces: EMPTY_WORKSPACE_REFS,
        totalCount: 0,
        facets: EMPTY_FACETS,
        worktreesByEpicId,
        // No page was served, so the host made no statement to report - the
        // same reason the withheld-rows branch below reports `null`.
        completeness: null,
        chatHostFilterUnsupported: false,
        hostRequiresCloudToList: true,
      };
    }
    if (firstPage === undefined) {
      return undefined;
    }
    // The settled server order is pinned-first, but an optimistic pin patch
    // flips a cached row's bit without moving it - the stable pinned-first
    // partition lifts it into (or drops it out of) the pinned block
    // instantly, and is an order-preserving no-op on untouched server data.
    // When id-fetched extras joined the settled list they arrive appended out
    // of order, so that path re-sorts the union client-side instead.
    const items = shouldProjectLocally
      ? projectHistoryItems(allItems, effectiveSearch)
      : settledHistoryItems(
          allItems,
          contextExtrasCount,
          effectiveSearch.sort,
          debouncedQuery,
        );
    const canUseServerFacets =
      !isQueryDebouncing && !tasksQuery.isPlaceholderData;
    const facets = canUseServerFacets
      ? mapHistoryFacets(firstPage.facets)
      : EMPTY_FACETS;
    // The union's statement, not the first page's. `items` is assembled from
    // the first page AND every retained "Show more" tail, so reading
    // `tasksQuery.data.completeness` alone presented first-page-complete status
    // over a list a later page had already reported as truncated, cloud-less or
    // partially faceted - and that same first-page-only read decided the
    // facet-union below, so a tail's `partial` could not restore the filter
    // options for its own device-only rows either.
    const completeness = canUseServerFacets ? unionCompleteness : null;
    // `facets: "partial"` is the host saying the server's own faceting ran
    // over a DIFFERENT set from the rows it returned - host rows were injected
    // beside them. Preferring the server arrays outright then hid the filter
    // OPTION for a repo or workspace that exists only on this device, so a
    // displayed local epic could not be filtered to. Union instead: the server
    // counts stay the (partial) counts, but every displayed row can be
    // selected.
    //
    // A context EXTRA is the second way the rendered union outgrows the
    // server-faceted set, and it is invisible to `facets` because it never went
    // through a page at all: branch / worktree-path / PR search adds those rows
    // through `epic.getTaskContexts` after the fact. A settled page can
    // therefore report `facets: "server"` honestly while a row on screen
    // carries a repo or workspace no page ever faceted - and that row's filter
    // option was missing for exactly the search that surfaced it.
    const unionLocalOptions =
      completeness?.facets === "partial" || contextExtrasCount > 0;
    const availableWorkspaces = availableFilterWorkspaces(
      facets.workspaces.map((workspace) => workspace.workspace),
      allItems,
      unionLocalOptions,
    );
    const availableRepos = availableFilterRepos(
      facets.repos.map((repo) => repo.label),
      allItems,
      unionLocalOptions,
    );
    // Fail closed when a first page came back without the `chatHosts` group
    // at all, which is how an old cloud tier - it has no version negotiation,
    // it simply drops request keys it does not know - reveals that it never
    // applied the filter. The rows in hand are then UNFILTERED, and showing
    // them under an active host filter is the exact failure this gate exists
    // to prevent. Withhold them and let the panel say why.
    //
    // A MISSING `facets` object counts too, and deliberately has no exemption:
    // this query never carries a cursor ("Show more" pages append through a
    // separate mutation and store), so its response is always a first page,
    // and a first page without facets is a server that never computed them.
    const chatHostFilterUnsupported =
      chatHostFilterActive && canUseServerFacets && facets.chatHosts === null;
    if (chatHostFilterUnsupported) {
      return {
        items: [],
        availableRepos: EMPTY_REPOS,
        availableWorkspaces: EMPTY_WORKSPACE_REFS,
        totalCount: 0,
        facets: EMPTY_FACETS,
        worktreesByEpicId,
        // Withheld rows are not a page the host made a statement about, so
        // there is nothing to report here - and `null` already reads as
        // "unknown" at every render site.
        completeness: null,
        chatHostFilterUnsupported: true,
        hostRequiresCloudToList: false,
      };
    }
    return {
      items,
      availableRepos,
      availableWorkspaces,
      totalCount: items.length,
      facets,
      worktreesByEpicId,
      hostRequiresCloudToList: false,
      // Only from a SETTLED page. While the query is debouncing or serving
      // placeholder data the statement describes a different request than the
      // rows on screen, which is the same reason the server facets are
      // suppressed above.
      completeness,
      chatHostFilterUnsupported: false,
    };
  }, [
    allItems,
    chatHostFilterActive,
    contextExtrasCount,
    debouncedQuery,
    initialLegRefused,
    isQueryDebouncing,
    effectiveSearch,
    presentsCachedPage,
    shouldProjectLocally,
    firstPage,
    tasksQuery.isPlaceholderData,
    unionCompleteness,
    worktreesByEpicId,
  ]);

  const refreshContexts = taskContexts.refetch;
  const refetch = useCallback(async () => {
    const [tasks] = await Promise.all([
      refetchCloudTasks(),
      organization?.refresh(),
      localTaskIds.length &&
      authorizesCloudCapability(useAuthStore.getState().status)
        ? refreshContexts()
        : undefined,
    ]);
    return tasks;
  }, [refetchCloudTasks, organization, localTaskIds.length, refreshContexts]);
  const isHydratingSearchMatches =
    (isPullRequestNumberQuery && activityIndex.isFetching) ||
    taskContexts.isFetching;
  const fetchAllItems = useCallback(
    async (signal: AbortSignal) => {
      if (
        isQueryDebouncing ||
        tasksQuery.isPlaceholderData ||
        isHydratingSearchMatches
      ) {
        return null;
      }
      const allTasks = await fetchAllPages(signal);
      if (allTasks === null || signal.aborted) return null;
      const loadedItems = pageItems(allTasks);
      const seen = new Set(loadedItems.map((item) => item.id));
      return [
        ...loadedItems,
        ...contextItems.filter((item) => !seen.has(item.id)),
      ];
    },
    [
      contextItems,
      fetchAllPages,
      isHydratingSearchMatches,
      isQueryDebouncing,
      pageItems,
      tasksQuery.isPlaceholderData,
    ],
  );

  return {
    data,
    // A refused leg is SETTLED, not pending. The underlying query reports
    // `pending` forever - it has no data and never will - and passing that
    // through is what put a permanent skeleton on History.
    // A cached page is shown in place of the spinner, and in place of the
    // serving tier's error: it says itself that it is cached.
    isPending: !initialLegRefused && firstPagePending,
    // Placeholder rows answer the previous request; local projection during
    // debounce/hydration is only a preview. A background first-page refresh
    // with current-query data, however, retains a usable loaded count.
    isCountPending:
      !initialLegRefused &&
      [
        firstPagePending,
        isQueryDebouncing,
        tasksQuery.isPlaceholderData,
        isCloudPagePending,
        isHydratingSearchMatches,
      ].some(Boolean),
    isFetching:
      tasksQuery.isFetching || isQueryDebouncing || isHydratingSearchMatches,
    error:
      firstPageError ??
      (isPullRequestNumberQuery ? activityIndex.error : null) ??
      taskContexts.error,
    hostId,
    readPagePeerId,
    sort: effectiveSearch.sort,
    createdSortAvailable,
    currentUserId,
    localContextMatchKey: JSON.stringify(localTaskIds),
    activityRefreshScope,
    refetch,
    refetchTasks: refetchCloudTasksKeepingPages,
    fetchNextPage,
    fetchAllItems,
    hasUnloadedItems,
    // Pagination follows the plain cloud query; id-fetched local matches are
    // complete per query (not paginated). Keep the guard so "Show more"
    // cannot fetch against a stale request during debouncing / placeholder
    // handoff.
    hasNextPage:
      hasNextPage && !isQueryDebouncing && !tasksQuery.isPlaceholderData,
    isFetchingNextPage,
    // Passed through unsuppressed by the debounce, unlike the completeness
    // statement above: this describes a REQUEST that is genuinely outstanding
    // right now, not a claim about the rows on screen, so a caller must not be
    // told "nothing is coming" while the previous page's cloud half is still
    // in flight.
    cloudPagePending: isCloudPagePending,
  };
}

const EMPTY_REPOS: ReadonlyArray<string> = [];
const EMPTY_WORKSPACE_REFS: ReadonlyArray<HistoryWorkspaceRef> = [];

export interface HistoryFetchResult {
  items: ReadonlyArray<HistoryItem>;
  availableRepos: ReadonlyArray<string>;
  availableWorkspaces: ReadonlyArray<HistoryWorkspaceRef>;
  totalCount: number;
  facets: HistoryFacets;
  worktreesByEpicId: ReadonlyMap<string, readonly WorktreeHostEntryV12[]>;
  /**
   * The host's own statement about what this page is (`epic.listTasks@1.5`).
   *
   * `null` when the host did not say - an older host, or a pre-`@1.5`
   * negotiation - and that must be read as "unknown", never as complete. The
   * render sites only ever ADD a caveat from this, so an absent statement
   * leaves exactly today's rendering.
   */
  completeness: ListTasksCompleteness | null;
  /**
   * The chat-host filter is active but the serving peer cannot apply it, so
   * `items` is deliberately EMPTY rather than unfiltered. Render an
   * explanation, never an empty-history message.
   */
  chatHostFilterUnsupported: boolean;
  /**
   * No listing was requested at all: this session holds no cloud verdict and
   * the negotiated host predates the local-first `epic.listTasks` leg, so it
   * can only answer by spending the account's cloud credential.
   *
   * `items` is EMPTY because nothing was asked, not because nothing exists.
   * Render the explanation ahead of every other empty branch - both "No tasks
   * yet" and a loading skeleton are false statements here, and this is the
   * only field that can tell them apart from the truth.
   */
  hostRequiresCloudToList: boolean;
}

export interface HistoryFacets {
  readonly repos: ReadonlyArray<HistoryRepoFacet>;
  readonly workspaces: ReadonlyArray<HistoryWorkspaceFacet>;
  /** `null` when the peer did not report the group at all. */
  readonly chatHosts: ReadonlyArray<HistoryChatHostFacet> | null;
  readonly ownershipScopes: ReadonlyArray<HistoryOwnershipFacet>;
}

export interface HistoryChatHostFacet {
  readonly hostId: string;
  readonly count: number;
}

export interface HistoryRepoFacet {
  readonly label: string;
  readonly count: number;
}

export interface HistoryWorkspaceFacet {
  readonly workspace: HistoryWorkspaceRef;
  readonly count: number;
}

export interface HistoryOwnershipFacet {
  readonly value: HistoryOwnershipScope;
  readonly count: number;
}

const EMPTY_FACETS: HistoryFacets = {
  repos: [],
  workspaces: [],
  chatHosts: null,
  ownershipScopes: [],
};

function mapHistoryFacets(
  facets: NonNullable<ListTasksResponse["facets"]> | undefined,
): HistoryFacets {
  if (facets === undefined) return EMPTY_FACETS;
  return {
    repos: facets.repos.map((facet) => ({
      label: `${facet.repoIdentifier.owner}/${facet.repoIdentifier.repo}`,
      count: facet.count,
    })),
    workspaces: facets.workspaces.map((facet) => ({
      workspace: facet.workspaceIdentifier,
      count: facet.count,
    })),
    // Absence is preserved as `null` rather than flattened to `[]`. It is the
    // only signal that the CLOUD tier (which has no version negotiation of its
    // own - an old server's body schema just drops unknown request keys)
    // could not evaluate the filter, and `[]` would read as a truthful
    // "no host owns any chat".
    chatHosts: facets.chatHosts ?? null,
    ownershipScopes: facets.ownershipScopes,
  };
}

function settledHistoryItems(
  items: ReadonlyArray<HistoryItem>,
  contextExtrasCount: number,
  sort: HistorySortOption,
  query: string,
): ReadonlyArray<HistoryItem> {
  // Host-synthesized local homes belong on page one, while later cloud pages
  // remain cloud-owned. Sort the loaded union by the durable key even when a
  // filter or picker disables the optimistic active-row overlay.
  if (sort === "recent" || sort === "created-desc") {
    return sortProjectedHistoryItems(items, sort, query);
  }
  if (contextExtrasCount > 0) {
    return sortProjectedHistoryItems(items, sort, query);
  }
  return prioritizePinnedHistoryItems(items);
}

function projectHistoryItems(
  items: ReadonlyArray<HistoryItem>,
  search: HistorySearchState,
): ReadonlyArray<HistoryItem> {
  const filtered = filterHistoryItemsLocally(items, search);
  const query = search.query.trim();
  let searched: ReadonlyArray<HistoryItem> = filtered;
  if (query.length > 0) {
    const matches = new Fuse(filtered, LOCAL_FUSE_OPTIONS)
      .search(query)
      .map((result) => result.item);
    if (
      search.sort === "recent" &&
      filtered.some((item) => item.recentAtMs === undefined)
    ) {
      // Fuse supplies fuzzy membership while a previous page is displayed,
      // but its relevance order must not replace the old peer's Recent order.
      const matchIds = new Set(matches.map((item) => item.id));
      searched = filtered.filter((item) => matchIds.has(item.id));
    } else {
      searched = matches;
    }
  }
  return sortProjectedHistoryItems(searched, search.sort, query);
}

function filterHistoryItemsLocally(
  items: ReadonlyArray<HistoryItem>,
  search: HistorySearchState,
): ReadonlyArray<HistoryItem> {
  const filtered = filterHistoryItems(items, {
    repoNames: search.repos,
    repoMatchMode: search.repoMode,
    workspaces: search.workspaces,
    workspaceMatchMode: search.workspaceMode,
    // Rows carry the caller's own chat hosts, so the host filter is
    // re-applied locally: to id-fetched worktree/PR matches, which never went
    // through the server's filter, and to cached rows while a request for a
    // newly-toggled host is still in flight.
    chatHosts: search.chatHosts,
    chatHostMatchMode: search.chatHostMode,
    ownershipScopes: search.ownershipScopes,
  });
  const selectedTaskKinds = Array.from(new Set(search.taskKinds ?? []));
  const selectedLabelKeys = Array.from(
    new Set(search.labelNames?.map(labelNameKey) ?? []),
  );
  if (selectedTaskKinds.length === 0 && selectedLabelKeys.length === 0) {
    return filtered;
  }

  return filtered.filter((item) => {
    const itemLabelKeys = new Set(
      item.organization?.labels.map((label) => labelNameKey(label.name)) ?? [],
    );
    const matches = [
      ...selectedTaskKinds.map((taskKind) =>
        itemMatchesTaskKind(item, taskKind),
      ),
      ...selectedLabelKeys.map((key) => itemLabelKeys.has(key)),
    ];
    return search.labelMode === "all"
      ? matches.every(Boolean)
      : matches.some(Boolean);
  });
}

function itemMatchesTaskKind(item: HistoryItem, taskKind: TaskKind): boolean {
  if (item.taskType !== "epic") return false;
  if (taskKind === "factory") {
    return item.isLocalHome !== true && item.kind === "factory";
  }
  return item.isLocalHome === true || item.kind !== "factory";
}

/**
 * The workspace filter options.
 *
 * An empty server array means the server did not facet at all, so the options
 * come entirely from the rows. A `partial` one means it faceted a DIFFERENT
 * set from the rows, so the locally-held rows' workspaces are unioned in - or
 * a device-only workspace has no option to select even though its epic is on
 * screen. Otherwise the server's own list stands.
 */
function availableFilterWorkspaces(
  serverWorkspaces: ReadonlyArray<HistoryWorkspaceRef>,
  allItems: ReadonlyArray<HistoryItem>,
  unionLocalOptions: boolean,
): ReadonlyArray<HistoryWorkspaceRef> {
  if (serverWorkspaces.length === 0) return collectHistoryWorkspaces(allItems);
  if (!unionLocalOptions) return serverWorkspaces;
  return unionSortedWorkspaces(
    serverWorkspaces,
    collectHistoryWorkspaces(allItems),
  );
}

/** Repo filter options, on the same three-way rule as the workspaces above. */
function availableFilterRepos(
  serverRepos: ReadonlyArray<string>,
  allItems: ReadonlyArray<HistoryItem>,
  unionLocalOptions: boolean,
): ReadonlyArray<string> {
  if (serverRepos.length === 0) return collectHistoryRepos(allItems);
  if (!unionLocalOptions) return serverRepos;
  return unionSortedLabels(serverRepos, collectHistoryRepos(allItems));
}

/** Server-provided labels first (their order is the server's ranking), then
 * any label only the locally-held rows carry. */
function unionSortedLabels(
  serverLabels: ReadonlyArray<string>,
  localLabels: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const seen = new Set(serverLabels);
  const extras = localLabels.filter((label) => !seen.has(label));
  return extras.length === 0 ? serverLabels : [...serverLabels, ...extras];
}

/** Same ranking rule as {@link unionSortedLabels}: the server's order is
 * the ranking, local-only workspaces are appended. `dedupSortWorkspaces`
 * re-sorts the whole set and is reserved for {@link collectHistoryWorkspaces},
 * which has no server ranking to preserve. */
function unionSortedWorkspaces(
  serverWorkspaces: ReadonlyArray<HistoryWorkspaceRef>,
  localWorkspaces: ReadonlyArray<HistoryWorkspaceRef>,
): ReadonlyArray<HistoryWorkspaceRef> {
  const seen = new Set(serverWorkspaces.map(workspaceKey));
  const extras = localWorkspaces.filter(
    (workspace) => !seen.has(workspaceKey(workspace)),
  );
  return extras.length === 0
    ? serverWorkspaces
    : [...serverWorkspaces, ...extras];
}

function collectHistoryWorkspaces(
  items: ReadonlyArray<HistoryItem>,
): ReadonlyArray<HistoryWorkspaceRef> {
  return dedupSortWorkspaces(...items.map((item) => item.linkedWorkspaces));
}

function sortProjectedHistoryItems(
  items: ReadonlyArray<HistoryItem>,
  sort: HistorySortOption,
  query: string,
): ReadonlyArray<HistoryItem> {
  if ((sort === "relevance" && query.length > 0) || sort === "last-viewed") {
    return prioritizePinnedHistoryItems(items);
  }
  // A pre-1.7 peer strips the activity key after ordering its page. Falling
  // back to task edits here would reverse that authoritative server order.
  // With no common key, preserve the loaded sequence within pin partitions.
  if (
    (sort === "recent" || sort === "relevance") &&
    items.some((item) => item.recentAtMs === undefined)
  ) {
    return prioritizePinnedHistoryItems(items);
  }
  return sortHistoryItems(items, sort);
}
