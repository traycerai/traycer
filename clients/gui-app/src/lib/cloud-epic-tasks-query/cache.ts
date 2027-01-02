import {
  notifyManager,
  type Query,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import {
  movesQueryState,
  subscribeToQueryFamily,
} from "@/lib/query/subscribe-to-query-family";
import type {
  GetTaskContextsResponse,
  ListPinnedTasksResponse,
  ListTaskLight,
  ListTasksResponse,
  TaskContextResult,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { TaskHome } from "@traycer/protocol/environment/environment-operations";
import { isFoundTaskContext } from "@traycer/protocol/host/epic/unary-schemas";
import { isAssistantTaskId } from "@traycer/protocol/host/epic/assistant-task";
import type { TaskKind } from "@traycer/protocol/host/epic/task-kind";
import {
  cloudListTasksRequestSchema,
  type CloudTaskFilters,
} from "@traycer/protocol/host/organization/schemas";
import type { ListCloudTasksRequest } from "@/lib/cloud-epic-tasks-query/query";
import {
  cloudEpicTasksHasPendingReopen,
  cloudEpicTasksHasPendingResetReopen,
  cloudEpicTasksKeptFetchCommits,
  cloudEpicTasksKeptPagesResetEpoch,
  cloudEpicTasksPageIdentityFromQueryKey,
  deletedCloudEpicTasksPageEpicIdsForScope,
  endCloudEpicTasksKeptPagesRead,
  endCloudEpicTasksKeptPagesReadsForScope,
  invalidateCloudEpicTasksPagesForDeletedEpics,
  resetCloudEpicTasksPagesForScope,
  markCloudEpicTasksNextDispatchKeepsPages,
  markCloudEpicTasksNextDispatchResetsPages,
  patchCloudEpicTasksPages,
  readCloudEpicTasksFirstPageKeepingPages,
} from "@/stores/epics/cloud-epic-tasks-pages-store";
import {
  isCloudEpicTasksQueryKey,
  isEpicListPinnedQueryKey,
  isEpicPinReadingQueryKey,
  isEpicTaskContextsQueryKey,
  queryKeys,
} from "@/lib/query-keys";
import { taskReferenceLookupTaskId } from "@/lib/query-keys/host-query-keys";
import {
  recordTaskLoss,
  taskLossFor,
  useTaskLossRegister,
} from "@/stores/epics/task-loss-register-store";
import {
  isDeletedEpicTask,
  removeDeletedEpicsFromCloudTasksResponse,
  setEpicLocalHomeInCloudTasksResponse,
  setEpicPinnedInCloudTasksResponse,
} from "@/lib/cloud-epic-tasks-query/response-patches";
import { applyTabTitles } from "@/lib/cloud-epic-tasks-query/tab-titles";
import { taskListRequestByAnswer } from "@/lib/epics/host-task-reads";
import {
  taskOwningTeamId,
  tasksIncludeTeamTask,
} from "@/lib/epics/team-task-owner";

export {
  removeDeletedEpicsFromCloudTasksResponse,
  setEpicLocalHomeInCloudTasksResponse,
  setEpicPinnedInCloudTasksResponse,
} from "@/lib/cloud-epic-tasks-query/response-patches";

export interface CloudEpicTasksCacheScope {
  readonly hostId: string | null;
  readonly userId: string;
}

export async function restartCurrentTasksPinReads(
  queryClient: QueryClient,
  scope: CloudEpicTasksCacheScope,
): Promise<void> {
  const matchesScope = (query: Query): boolean =>
    epicPinReadingQueryKeyMatchesScope(query.queryKey, scope);
  await queryClient.cancelQueries(
    { predicate: matchesScope },
    { revert: false },
  );
  await queryClient.invalidateQueries({ predicate: matchesScope });
}

export function removeDeletedEpicsFromCloudTaskCaches(
  queryClient: QueryClient,
  scope: CloudEpicTasksCacheScope,
  epicIds: ReadonlyArray<string>,
): void {
  forgetTaskRows(queryClient, scope, epicIds, "gone");
}

export function hideDeniedTask(
  queryClient: QueryClient,
  userId: string,
  taskId: string,
) {
  forgetTaskRows(queryClient, { hostId: null, userId }, [taskId], "denied");
}

function forgetTaskRows(
  queryClient: QueryClient,
  scope: CloudEpicTasksCacheScope,
  epicIds: readonly string[],
  reason: "gone" | "denied",
) {
  const deletedEpicIds = new Set(epicIds);
  if (deletedEpicIds.size === 0) return;
  // An access change invalidates pages but must not install a deletion
  // tombstone. A later authorized fetch can show this task again.
  if (reason === "denied") {
    resetCloudEpicTasksPagesForScope(scope.hostId, scope.userId);
    void queryClient.cancelQueries(
      { predicate: (q) => holdsTaskIds(q.queryKey, scope) },
      { revert: false },
    );
  } else
    invalidateCloudEpicTasksPagesForDeletedEpics(
      scope.hostId,
      scope.userId,
      epicIds,
    );
  for (const [
    queryKey,
    response,
  ] of queryClient.getQueriesData<ListTasksResponse>({
    predicate: (query) =>
      cloudEpicTasksQueryKeyMatchesScope(query.queryKey, scope) ||
      cloudEpicTasksLastKnownQueryKeyMatchesScope(query.queryKey, scope) ||
      epicPinReadingQueryKeyMatchesScope(query.queryKey, scope),
  })) {
    if (response === undefined) continue;
    const next = removeDeletedEpicsFromCloudTasksResponse(
      response,
      deletedEpicIds,
      scope.userId,
    );
    if (next === response) continue;
    queryClient.setQueryData<ListTasksResponse>(queryKey, next);
  }
  if (scope.hostId === null) {
    const predicate = (query: Query) =>
      epicListPinnedQueryKeyMatchesScope(query.queryKey, scope);
    void queryClient.cancelQueries({ predicate }, { revert: false });
    patchMatchingQueries(
      queryClient,
      predicate,
      (response: ListPinnedTasksResponse) => {
        const tasks = response.tasks.filter(
          (task) => !isDeletedEpicTask(task, deletedEpicIds),
        );
        return tasks.length === response.tasks.length
          ? response
          : { ...response, tasks };
      },
    );
    void queryClient.invalidateQueries({ predicate });
  }
  // In-flight title lookups cannot supersede a newer loss.
  recordTaskLoss(scope, epicIds, reason);
  patchMatchingQueries(
    queryClient,
    (query) => epicTaskContextsQueryKeyMatchesScope(query.queryKey, scope),
    (response: GetTaskContextsResponse) =>
      replaceTaskContexts(
        response,
        deletedEpicIds,
        reason === "gone"
          ? {
              status: "confirmed-absent",
            }
          : { status: "unknown", reason: "denied" },
      ),
  );
}

/**
 * A signal that the person may have lost a task (an open task's session
 * losing access, which a moved room or a failed sign-in also raise): every
 * cached title lookup in `scope` forgets what it said about `taskIds` and is
 * read again, and a task chip asks afresh even where a title is held. Only
 * that answer settles whether the task is still reachable.
 */
export function recheckTaskContextAnswers(
  queryClient: QueryClient,
  scope: CloudEpicTasksCacheScope,
  taskIds: ReadonlyArray<string>,
): void {
  if (taskIds.length === 0) return;
  const lost = new Set(taskIds);
  recordTaskLoss(scope, taskIds, "recheck");
  const holding = (query: Query): boolean =>
    epicTaskContextsQueryKeyMatchesScope(query.queryKey, scope) &&
    taskIds.some((taskId) =>
      Object.hasOwn(
        queryClient.getQueryData<GetTaskContextsResponse>(query.queryKey)
          ?.tasks ?? {},
        taskId,
      ),
    );
  // A chip's lookup still waiting for its first answer holds nothing yet:
  // it is cancelled and read again too, so the answer that counts is sent
  // after the signal (invalidating alone keeps a first read in flight).
  const ownLookups = queryClient.getQueryCache().findAll({
    predicate: (query) => taskReferenceLookupReadsAny(query, scope, lost),
  });
  const affected = [
    ...queryClient.getQueryCache().findAll({ predicate: holding }),
    ...ownLookups,
  ];
  patchMatchingQueries(
    queryClient,
    holding,
    (response: GetTaskContextsResponse) =>
      replaceTaskContexts(response, lost, null),
  );
  void (async (): Promise<void> => {
    await queryClient.cancelQueries({
      predicate: (query) => ownLookups.includes(query),
    });
    await queryClient.invalidateQueries({
      predicate: (query) => affected.includes(query),
    });
  })();
}

/**
 * `response` with each of `taskIds` it holds answered `outcome`, or left out
 * when `outcome` is `null`.
 */
function replaceTaskContexts(
  response: GetTaskContextsResponse,
  taskIds: ReadonlySet<string>,
  outcome: TaskContextResult | null,
): GetTaskContextsResponse {
  const held = Object.keys(response.tasks).filter((taskId) =>
    taskIds.has(taskId),
  );
  if (held.length === 0) return response;
  if (outcome === null) {
    return {
      ...response,
      tasks: Object.fromEntries(
        Object.entries(response.tasks).filter(
          ([taskId]) => !taskIds.has(taskId),
        ),
      ),
    };
  }
  const tasks = { ...response.tasks };
  for (const taskId of held) tasks[taskId] = outcome;
  return { ...response, tasks };
}

function taskReferenceLookupReadsAny(
  query: Query,
  scope: CloudEpicTasksCacheScope,
  taskIds: ReadonlySet<string>,
): boolean {
  const taskId = taskReferenceLookupTaskId(query.queryKey);
  return (
    taskId !== null &&
    taskIds.has(taskId) &&
    epicTaskContextsQueryKeyMatchesScope(query.queryKey, scope)
  );
}

/** Preserve unrelated batch answers while admitting scoped task tombstones. */
export function admitTaskContextsWrite(
  queryKey: readonly unknown[],
  value: unknown,
): unknown {
  if (
    !isEpicTaskContextsQueryKey(queryKey) ||
    typeof queryKey[4] !== "string" ||
    value === null ||
    typeof value !== "object" ||
    !("tasks" in value) ||
    value.tasks === null ||
    typeof value.tasks !== "object"
  )
    return value;
  const userId = queryKey[4];
  const hostId = typeof queryKey[1] === "string" ? queryKey[1] : null;
  const state = useTaskLossRegister.getState();
  const tasks: Record<string, unknown> = { ...value.tasks };
  let changed = false;
  for (const taskId of Object.keys(tasks)) {
    if (taskLossFor(state, userId, hostId, taskId)?.loss === "gone") {
      tasks[taskId] = { status: "confirmed-absent" };
      changed = true;
    }
  }
  return changed ? { ...value, tasks } : value;
}

/**
 * Admission for list-specific History first-page deliveries and the settled
 * fallback writer. The primary Query repeats this ledger at TanStack's cache
 * write boundary so a delete landing after early delivery cannot resurrect a
 * row. Generic host RPC APIs are intentionally outside this module's scope;
 * production callers of this History delivery path use the admitted helpers.
 */
export function admitCloudEpicTasksFirstPage(
  response: ListTasksResponse,
  scope: CloudEpicTasksCacheScope,
): ListTasksResponse {
  return removeDeletedEpicsFromCloudTasksResponse(
    response,
    deletedCloudEpicTasksPageEpicIdsForScope(scope.hostId, scope.userId),
    scope.userId,
  );
}

/** Writes a settled fallback through the same first-page admission boundary. */
export function writeCloudEpicTasksLastKnown(
  queryClient: QueryClient,
  scope: { readonly hostId: string; readonly userId: string },
  response: ListTasksResponse,
): void {
  queryClient.setQueryData<ListTasksResponse>(
    queryKeys.cloudEpicTasksLastKnown(scope.hostId, scope.userId),
    admitCloudEpicTasksFirstPage(response, scope),
  );
}

export function readEpicTitlesFromCloudTaskCaches(
  queryClient: QueryClient,
  scope: CloudEpicTasksCacheScope,
  epicIds: ReadonlyArray<string>,
): Record<string, string> {
  const targetEpicIds = new Set(epicIds);
  if (targetEpicIds.size === 0) return {};
  const titles: Record<string, string> = {};
  for (const [, response] of queryClient.getQueriesData<ListTasksResponse>({
    predicate: (query) =>
      cloudEpicTasksQueryKeyMatchesScope(query.queryKey, scope) ||
      epicPinReadingQueryKeyMatchesScope(query.queryKey, scope),
  })) {
    if (response === undefined) continue;
    for (const task of response.tasks) {
      const light = task.epic?.light;
      if (light === null || light === undefined) continue;
      if (!targetEpicIds.has(light.id)) continue;
      if (Object.hasOwn(titles, light.id)) continue;
      const title = normalizeEpicTitle(light.title);
      if (title === null) continue;
      titles[light.id] = title;
    }
  }
  return titles;
}

/**
 * Calls `onChange` for a cache event on a task list
 * `readEpicTitlesFromCloudTaskCaches` reads for `scope`, and for no other: a
 * render reading that scan through `useSyncExternalStore` re-runs it only when
 * one of its own sources moved, not on every query in the app.
 */
export function subscribeToCloudTaskListCaches(
  queryClient: QueryClient,
  scope: CloudEpicTasksCacheScope,
  onChange: () => void,
): () => void {
  return subscribeToQueryFamily(
    queryClient,
    (queryKey) =>
      cloudEpicTasksQueryKeyMatchesScope(queryKey, scope) ||
      epicPinReadingQueryKeyMatchesScope(queryKey, scope),
    onChange,
  );
}

/**
 * The team that owns `epicId` as the cached task lists read it: the first
 * cached row's `taskOwningTeamId`. `null` when no cached row names the epic, or
 * the row names no team.
 */
export function readEpicOwningTeamIdFromCloudTaskCaches(
  queryClient: QueryClient,
  scope: CloudEpicTasksCacheScope,
  epicId: string,
): string | null {
  for (const [, response] of queryClient.getQueriesData<ListTasksResponse>({
    predicate: (query) =>
      cloudEpicTasksQueryKeyMatchesScope(query.queryKey, scope) ||
      epicPinReadingQueryKeyMatchesScope(query.queryKey, scope),
  })) {
    if (response === undefined) continue;
    const task = response.tasks.find(
      (candidate) => candidate.epic?.light?.id === epicId,
    );
    if (task !== undefined) return taskOwningTeamId(task.epic?.permission);
  }
  return null;
}

/**
 * Whether any cached task row for the person is owned by `teamId`. `false` when
 * nothing cached says so.
 */
export function cloudTaskCachesIncludeTeamTask(
  queryClient: QueryClient,
  scope: CloudEpicTasksCacheScope,
  teamId: string,
): boolean {
  return queryClient
    .getQueriesData<ListTasksResponse>({
      predicate: (query) =>
        cloudEpicTasksQueryKeyMatchesScope(query.queryKey, scope) ||
        epicPinReadingQueryKeyMatchesScope(query.queryKey, scope),
    })
    .some(
      ([, response]) =>
        response !== undefined && tasksIncludeTeamTask(response.tasks, teamId),
    );
}

export function updateEpicTitleInCloudTaskCaches(
  queryClient: QueryClient,
  scope: CloudEpicTasksCacheScope,
  epicId: string,
  title: string,
): void {
  const normalizedTitle = normalizeEpicTitle(title);
  if (normalizedTitle === null) return;
  for (const [
    queryKey,
    response,
  ] of queryClient.getQueriesData<ListTasksResponse>({
    predicate: (query) =>
      cloudEpicTasksQueryKeyMatchesScope(query.queryKey, scope) ||
      epicPinReadingQueryKeyMatchesScope(query.queryKey, scope),
  })) {
    if (response === undefined) continue;
    const next = updateEpicTitleInTasksList(response, epicId, normalizedTitle);
    if (next === response) continue;
    queryClient.setQueryData<ListTasksResponse>(queryKey, next);
  }
  patchCloudEpicTasksPages(scope.hostId, scope.userId, (page) =>
    updateEpicTitleInTasksList(page, epicId, normalizedTitle),
  );
  // `epic.listPinned` is account-wide and `staleTime: Infinity`: a rename sent
  // to the task's session host can update a task listed on the pool or another
  // serving computer, so patch every serving tier's entry for this viewer.
  patchMatchingQueries(
    queryClient,
    (query) =>
      epicListPinnedQueryKeyMatchesScope(query.queryKey, {
        hostId: null,
        userId: scope.userId,
      }),
    (response: ListPinnedTasksResponse) =>
      updateEpicTitleInTasksList(response, epicId, normalizedTitle),
  );
  // Batch-title entries (`epic.getTaskContexts`) are a second copy of the same
  // ListTaskLight rows. Patch them in the same write so rename never leaves a
  // stale owner chip in Settings ▸ Worktrees.
  updateEpicTitleInTaskContextsCaches(
    queryClient,
    scope,
    epicId,
    normalizedTitle,
  );
}

export function reconcileAuthoritativeEpicTitleInCloudTaskCaches(
  queryClient: QueryClient,
  scope: CloudEpicTasksCacheScope,
  epicId: string,
  title: string,
): void {
  if (normalizeEpicTitle(title) === null) return;
  applyTabTitles(scope.userId, (tab) =>
    tab.epicId === epicId ? title : undefined,
  );
  updateEpicTitleInCloudTaskCaches(queryClient, scope, epicId, title);
  void restartCurrentTasksPinReads(queryClient, scope);
}

/**
 * Clears active kept-pages holds in `scope` and records a resetting reopen
 * mark on every cached `cloud.listTasks` query in `scope` independently of
 * TanStack's `isInvalidated` flag, so neither a later title cache patch nor an
 * older local-first follow-up can consume the reset before a fresh read
 * commits.
 */
export function markCloudEpicTasksResettingInvalidationForScope(
  queryClient: QueryClient,
  scope: CloudEpicTasksCacheScope,
): void {
  endCloudEpicTasksKeptPagesReadsForScope(scope.hostId, scope.userId);
  const queries = queryClient.getQueryCache().findAll({
    predicate: (query) =>
      cloudEpicTasksQueryKeyMatchesScope(query.queryKey, scope),
  });
  for (const query of queries) {
    const identity = cloudEpicTasksPageIdentityFromQueryKey(query.queryKey);
    if (identity !== null) {
      markCloudEpicTasksNextDispatchResetsPages(identity);
    }
  }
}

export async function rereadEpicTitlesFromHost(
  queryClient: QueryClient,
  scope: CloudEpicTasksCacheScope,
): Promise<void> {
  markCloudEpicTasksResettingInvalidationForScope(queryClient, scope);
  const predicate = (query: Query): boolean =>
    cloudEpicTasksQueryKeyMatchesScope(query.queryKey, scope) ||
    epicTaskContextsQueryKeyMatchesScope(query.queryKey, scope);
  await queryClient.cancelQueries({ predicate }, { revert: false });
  // Mark again synchronously before invalidating: a History marker arriving
  // during the async cancel above could otherwise start a fresh kept-pages
  // hold that `invalidateQueries` would inherit.
  markCloudEpicTasksResettingInvalidationForScope(queryClient, scope);
  await queryClient.invalidateQueries({ predicate });
}

/**
 * Whether `filters` ask for a server-side organization filter (labels, task
 * kind, or environment). Such lists route through `organization.history`,
 * suppress unprovable local rows, and reset retained pages on refresh.
 */
export function hasOrganizationFilters(
  filters: CloudTaskFilters | null,
): boolean {
  return Boolean(
    filters?.labelNames?.length ||
    filters?.taskKinds?.length ||
    filters?.environmentIds?.length,
  );
}

/**
 * Narrower subset of {@link hasOrganizationFilters}: whether `filters` depend
 * on task labels. Label catalog and task-label edits invalidate only queries
 * matching this predicate so environment-only or type-only lists stay cached.
 */
export function hasLabelFilters(filters: CloudTaskFilters | null): boolean {
  return Boolean(filters?.labelNames?.length);
}

/**
 * Orders where newer activity or creation pushes older rows off the bottom of
 * page 1 without reshuffling every page boundary: `recent` and `created-desc`,
 * with no organization filter. `relevance`, `last-viewed`, `oldest`, title
 * sorts, and organization-filtered lists still reset.
 */
export function cloudEpicTasksRequestKeepsPages(
  request: ListCloudTasksRequest,
): boolean {
  return (
    !hasOrganizationFilters(request.filters) &&
    (request.sort === "recent" || request.sort === "created-desc")
  );
}

function cloudEpicTasksRequestFromQueryKey(
  queryKey: readonly unknown[],
): ListCloudTasksRequest | null {
  const parsed = cloudListTasksRequestSchema.safeParse(queryKey[3]);
  if (!parsed.success || parsed.data.cursor !== undefined) return null;
  const {
    cursor: _cursor,
    localFirstPhase: _localFirstPhase,
    ...request
  } = parsed.data;
  return request;
}

interface ActiveHistoryInvalidationRefresh {
  readonly startEpoch: number;
  pendingFollowUp: boolean;
}

const activeHistoryInvalidationRefreshes = new WeakMap<
  Query,
  ActiveHistoryInvalidationRefresh
>();

/** Read through a call: another marker sets the flag while a refetch is awaited. */
function followUpRequested(state: ActiveHistoryInvalidationRefresh): boolean {
  return state.pendingFollowUp;
}

function markInactiveQueryStaleKeepingPages(
  queryClient: QueryClient,
  query: Query,
  identity: string,
): void {
  // Preserve an unstarted raw resetting invalidation (no reopen intent entry)
  // instead of turning it into a kept-pages reopen. Recorded `"reset"` intents
  // keep their reset priority inside `markCloudEpicTasksNextDispatchKeepsPages`
  // while still advancing freshness coverage.
  if (
    query.state.fetchStatus === "idle" &&
    query.state.isInvalidated &&
    !cloudEpicTasksHasPendingReopen(identity)
  ) {
    return;
  }
  markCloudEpicTasksNextDispatchKeepsPages(identity);
  if (!query.state.isInvalidated) {
    void queryClient.invalidateQueries({
      queryKey: query.queryKey,
      exact: true,
      refetchType: "none",
    });
  }
}

function queryStillCurrentForKeptRefresh(
  queryClient: QueryClient,
  query: Query,
  identity: string,
  startEpoch: number,
): boolean {
  return (
    cloudEpicTasksKeptPagesResetEpoch(identity) === startEpoch &&
    queryClient.getQueryCache().get(query.queryHash) === query
  );
}

async function awaitInFlightFetch(query: Query): Promise<void> {
  if (query.state.fetchStatus !== "idle" && query.promise !== undefined) {
    await query.promise.catch(() => undefined);
  }
}

function executeKeptRefetch(
  queryClient: QueryClient,
  query: Query,
  identity: string,
): Promise<boolean> {
  const previousPromise = query.promise;
  return readCloudEpicTasksFirstPageKeepingPages(identity, async () => {
    const refetchPromise = queryClient.refetchQueries(
      { queryKey: query.queryKey, exact: true, type: "active" },
      { cancelRefetch: false },
    );
    const dispatched = query.promise !== previousPromise;
    await refetchPromise;
    // TanStack's `refetchQueries` resolves immediately when a fetch enters
    // `"paused"` (e.g., retry paused while the document is hidden). Wait on
    // the retryer promise itself so the driver yields instead of spinning.
    if (query.state.fetchStatus === "paused" && query.promise !== undefined) {
      await query.promise.catch(() => undefined);
    }
    return dispatched;
  });
}

async function runKeptRefreshStep(input: {
  readonly queryClient: QueryClient;
  readonly query: Query;
  readonly identity: string;
  readonly state: ActiveHistoryInvalidationRefresh;
}): Promise<void> {
  const { queryClient, query, identity, state } = input;
  if (
    !queryStillCurrentForKeptRefresh(
      queryClient,
      query,
      identity,
      state.startEpoch,
    )
  ) {
    return;
  }
  // Wait for any already-in-flight or paused fetch (which may have read an
  // older snapshot, be a manual refresh, or be paused while the document is
  // hidden) without cancelling it.
  await awaitInFlightFetch(query);
  if (
    !queryStillCurrentForKeptRefresh(
      queryClient,
      query,
      identity,
      state.startEpoch,
    )
  ) {
    return;
  }
  state.pendingFollowUp = false;
  if (!query.isActive()) {
    markInactiveQueryStaleKeepingPages(queryClient, query, identity);
    return;
  }
  const beforeCommits = cloudEpicTasksKeptFetchCommits(identity);
  const beforeErrors = query.state.errorUpdateCount;
  const dispatched = await executeKeptRefetch(queryClient, query, identity);
  if (
    !queryStillCurrentForKeptRefresh(
      queryClient,
      query,
      identity,
      state.startEpoch,
    )
  ) {
    return;
  }
  const committed = cloudEpicTasksKeptFetchCommits(identity) > beforeCommits;
  const errored = query.state.errorUpdateCount > beforeErrors;
  if (errored) {
    // Terminal error leaves the query invalidated (`isInvalidated: true`).
    // Keep the reopen intent so a later mount/recovery read preserves retained
    // pages unless an explicit reset supersedes it.
    markCloudEpicTasksNextDispatchKeepsPages(identity);
  }
  if (!query.isActive()) {
    if (!committed || followUpRequested(state)) {
      markInactiveQueryStaleKeepingPages(queryClient, query, identity);
    }
    return;
  }
  if (errored) {
    if (followUpRequested(state)) {
      return runKeptRefreshStep(input);
    }
    return;
  }
  if ((dispatched && !committed) || followUpRequested(state)) {
    return runKeptRefreshStep(input);
  }
}

async function driveActiveHistoryInvalidationRefresh(input: {
  readonly queryClient: QueryClient;
  readonly query: Query;
  readonly identity: string;
  readonly state: ActiveHistoryInvalidationRefresh;
}): Promise<void> {
  const { query, state } = input;
  try {
    await runKeptRefreshStep(input);
  } finally {
    if (activeHistoryInvalidationRefreshes.get(query) === state) {
      activeHistoryInvalidationRefreshes.delete(query);
    }
  }
}

function enlistQueryInHistoryInvalidationRefresh(
  queryClient: QueryClient,
  query: Query,
): void {
  const request = cloudEpicTasksRequestFromQueryKey(query.queryKey);
  const identity = cloudEpicTasksPageIdentityFromQueryKey(query.queryKey);
  if (
    request === null ||
    identity === null ||
    !cloudEpicTasksRequestKeepsPages(request)
  ) {
    if (identity !== null) endCloudEpicTasksKeptPagesRead(identity);
    void queryClient.invalidateQueries({
      queryKey: query.queryKey,
      exact: true,
    });
    return;
  }
  const currentEpoch = cloudEpicTasksKeptPagesResetEpoch(identity);
  const active = activeHistoryInvalidationRefreshes.get(query);
  if (active !== undefined && active.startEpoch === currentEpoch) {
    active.pendingFollowUp = true;
    return;
  }
  if (query.isActive()) {
    const state: ActiveHistoryInvalidationRefresh = {
      startEpoch: currentEpoch,
      pendingFollowUp: false,
    };
    activeHistoryInvalidationRefreshes.set(query, state);
    void driveActiveHistoryInvalidationRefresh({
      queryClient,
      query,
      identity,
      state,
    });
    return;
  }
  markInactiveQueryStaleKeepingPages(queryClient, query, identity);
}

/**
 * Starts or enlists an active follow-up refresh for one query when a committed
 * fetch left a newer pending reopen mark uncovered (e.g., History mounted and
 * joined an older cold, resetting, or kept prefetch while a newer marker or
 * resetting invalidation arrived).
 */
export function followUpUncoveredHistoryInvalidation(
  queryClient: QueryClient,
  queryKey: readonly unknown[],
  identity: string,
): void {
  if (!cloudEpicTasksHasPendingReopen(identity)) return;
  const query = queryClient.getQueryCache().find({ queryKey, exact: true });
  if (query === undefined || !query.isActive()) return;
  if (cloudEpicTasksHasPendingResetReopen(identity)) {
    // Another continuation on the settled fetch (such as
    // `epic-access-coordinator`'s `pendingHistoryRechecks`) may already have
    // dispatched the post-reset refetch; do not cancel or duplicate it.
    if (query.state.fetchStatus !== "idle") return;
    void queryClient.invalidateQueries(
      { queryKey, exact: true },
      { cancelRefetch: false },
    );
    return;
  }
  enlistQueryInHistoryInvalidationRefresh(queryClient, query);
}

/**
 * Restarts in-flight FIRST `epic.getTaskContexts` fetches whose key `matches`,
 * so a response requested before a change cannot become the cached answer after
 * it: those entries hold no data yet, and the stale time would keep the late
 * answer.
 *
 * `refetchQueries({ cancelRefetch: true })` alone is NOT enough: TanStack only
 * cancels a running fetch on refetch when the query already has data, and
 * otherwise hands back the running promise - the very read being replaced.
 * Cancelling on its own would strand the entry pending and idle, so a fresh
 * fetch always follows. The entries themselves are kept, so their observers
 * receive the replacement. A query with no observer is skipped by
 * `refetchQueries` and left pending, which is harmless: the next observer to
 * mount fetches it from scratch.
 */
export async function restartInFlightFirstTaskContextsReads(
  queryClient: QueryClient,
  matches: (queryKey: readonly unknown[]) => boolean,
): Promise<void> {
  const firstReads = new Set(
    queryClient.getQueryCache().findAll({
      fetchStatus: "fetching",
      predicate: (query) =>
        query.state.data === undefined && matches(query.queryKey),
    }),
  );
  if (firstReads.size === 0) return;
  const restarted = { predicate: (query: Query) => firstReads.has(query) };
  // `revert: true`: with no data to keep, reverting returns the entry to
  // pending-idle quietly, where `revert: false` would dispatch the
  // cancellation as a query ERROR (and log it).
  await queryClient.cancelQueries(restarted, { revert: true });
  void queryClient.refetchQueries(restarted);
}

/**
 * Refreshes every cached `cloud.listTasks` query in `scope` when an account
 * History invalidation marker moves:
 * - Active kept-pages-eligible queries refetch in place while keeping retained
 *   "Show more" tails, coalescing follow-up markers that arrive mid-flight and
 *   preserving staleness (or retrying on observer handoff) if an unmount aborts
 *   the fetch before it commits.
 * - Inactive kept-pages-eligible queries are marked stale (`refetchType:
 *   "none"`) with a kept-pages reopen mark so reopening History refreshes page
 *   1 without collapsing retained tails - unless an earlier resetting
 *   invalidation already marked the query stale.
 * - Non-eligible queries (organization-filtered or non-append-top sorts) are
 *   invalidated normally so their retained tails reset.
 */
export function refreshCloudEpicTasksOnHistoryInvalidation(
  queryClient: QueryClient,
  scope: CloudEpicTasksCacheScope,
): void {
  const isTaskContexts = (queryKey: readonly unknown[]): boolean =>
    epicTaskContextsQueryKeyMatchesScope(queryKey, scope);
  void queryClient.invalidateQueries({
    predicate: (query) => isTaskContexts(query.queryKey),
  });
  void restartInFlightFirstTaskContextsReads(queryClient, isTaskContexts);
  const queries = queryClient.getQueryCache().findAll({
    predicate: (query) =>
      cloudEpicTasksQueryKeyMatchesScope(query.queryKey, scope),
  });
  for (const query of queries) {
    enlistQueryInHistoryInvalidationRefresh(queryClient, query);
  }
}

/**
 * Invalidates only label-filtered `cloud.listTasks` queries in `scope` when
 * label catalog or task labels change. Unfiltered, type-only, and
 * environment-only lists overlay labels client-side and do not need a refetch.
 */
export function invalidateOrganizationFilteredCloudEpicTasks(
  queryClient: QueryClient,
  scope: CloudEpicTasksCacheScope,
): void {
  void queryClient.invalidateQueries({
    predicate: (query) => {
      if (!cloudEpicTasksQueryKeyMatchesScope(query.queryKey, scope)) {
        return false;
      }
      const request = cloudEpicTasksRequestFromQueryKey(query.queryKey);
      return request !== null && hasLabelFilters(request.filters);
    },
  });
}

/**
 * Patches every matching `epic.getTaskContexts` cache entry for `epicId`.
 * Invoked from `updateEpicTitleInCloudTaskCaches` so all rename call sites
 * keep both cache families coherent without a second call.
 */
export function updateEpicTitleInTaskContextsCaches(
  queryClient: QueryClient,
  scope: CloudEpicTasksCacheScope,
  epicId: string,
  title: string,
): void {
  const normalizedTitle = normalizeEpicTitle(title);
  if (normalizedTitle === null) return;
  for (const [
    queryKey,
    response,
  ] of queryClient.getQueriesData<GetTaskContextsResponse>({
    predicate: (query) =>
      epicTaskContextsQueryKeyMatchesScope(query.queryKey, scope),
  })) {
    if (response === undefined) continue;
    const next = updateEpicTitleInTaskContextsResponse(
      response,
      epicId,
      normalizedTitle,
    );
    if (next === response) continue;
    // A live session reapplies its title on every older host answer. Without
    // the original request the task list would ask again after each patch.
    const request = taskListRequestByAnswer.get(response);
    if (request !== undefined) taskListRequestByAnswer.set(next, request);
    patchTaskContexts(queryClient, queryKey, next);
  }
}

/**
 * Writes a patched `epic.getTaskContexts` answer. A write marks the query
 * fresh, but a patch answers only its own field: an entry that waits for a new
 * read, such as the owner after a move, goes on waiting for it.
 */
function patchTaskContexts(
  queryClient: QueryClient,
  queryKey: QueryKey,
  next: GetTaskContextsResponse,
): void {
  const waiting = queryClient.getQueryState(queryKey)?.isInvalidated === true;
  queryClient.setQueryData<GetTaskContextsResponse>(queryKey, next);
  if (!waiting) return;
  void queryClient.invalidateQueries({
    queryKey,
    exact: true,
    refetchType: "none",
  });
}

export interface CachedTaskContext {
  readonly task: ListTaskLight;
  readonly localHomed: boolean;
  /** Undefined where no environment owns it, and from an older host. */
  readonly ownerEnvironmentId: string | undefined;
}

/**
 * A task's context from whichever cached `epic.getTaskContexts` batch already
 * resolved it. Several surfaces batch the same lookup under different id sets
 * (the tab strip asks for every open tab at once), so a single-task reader
 * can start from their answer instead of waiting on its own round trip. Of
 * several batches that hold the task, the newest answers.
 */
export function findCachedTaskContext(
  queryClient: QueryClient,
  scope: CloudEpicTasksCacheScope,
  taskId: string,
): CachedTaskContext | null {
  const newestFirst = queryClient
    .getQueryCache()
    .findAll({
      predicate: (query) =>
        epicTaskContextsQueryKeyMatchesScope(query.queryKey, scope),
    })
    .sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt);
  for (const { queryKey } of newestFirst) {
    const response =
      queryClient.getQueryData<GetTaskContextsResponse>(queryKey);
    const resolution = response?.tasks[taskId];
    if (response === undefined || !isFoundTaskContext(resolution)) continue;
    return {
      task: resolution.task,
      localHomed: response.localHomedTaskIds?.includes(taskId) === true,
      ownerEnvironmentId: response.ownerEnvironmentIdByTaskId?.[taskId],
    };
  }
  return null;
}

/**
 * The ids of the tasks the person's cached task lists and found
 * `epic.getTaskContexts` answers hold (across every host), lower-cased and
 * sorted, with the id as cached beside each. Built once and shared by every
 * reader for that person, and rebuilt on the first read after a cache event on
 * one of those queries: a transcript holding many id-shaped tokens resolves
 * each against this, instead of walking the query cache once per token.
 */
interface HeldTaskIds {
  homes: readonly TaskHome[] | null;
  entries: ReadonlyArray<readonly [lowerCased: string, taskId: string]> | null;
  readonly listeners: Set<() => void>;
}

const heldTaskIdsByClient = new WeakMap<
  QueryClient,
  Map<string, HeldTaskIds>
>();

/**
 * One query-cache listener per client, installed with its first index and
 * kept for the client's life, so no reader ever sees an index built before a
 * change it did not hear about: the listener drops the index inside the cache
 * event itself, before anything can read again. Its readers are told through
 * the query library's scheduler, since the event may come as a component
 * renders.
 */
function heldTaskIdsFor(queryClient: QueryClient, userId: string): HeldTaskIds {
  let byUserId = heldTaskIdsByClient.get(queryClient);
  if (byUserId === undefined) {
    const created = new Map<string, HeldTaskIds>();
    queryClient.getQueryCache().subscribe((event) => {
      if (!movesQueryState(event)) return;
      const queryKey: unknown = event.query.queryKey;
      if (!Array.isArray(queryKey)) return;
      for (const [heldUserId, held] of created) {
        if (!holdsTaskIds(queryKey, { hostId: null, userId: heldUserId })) {
          continue;
        }
        held.entries = null;
        held.homes = null;
        for (const listener of held.listeners) listener();
      }
    });
    heldTaskIdsByClient.set(queryClient, created);
    byUserId = created;
  }
  let held = byUserId.get(userId);
  if (held === undefined) {
    held = { homes: null, entries: null, listeners: new Set() };
    byUserId.set(userId, held);
  }
  return held;
}

function holdsTaskIds(
  queryKey: readonly unknown[],
  scope: CloudEpicTasksCacheScope,
): boolean {
  return (
    cloudEpicTasksQueryKeyMatchesScope(queryKey, scope) ||
    epicPinReadingQueryKeyMatchesScope(queryKey, scope) ||
    epicTaskContextsQueryKeyMatchesScope(queryKey, scope)
  );
}

/** Only apply a home to the task its response actually resolved. */
export function cachedTaskHomes(
  client: QueryClient,
  userId: string,
): readonly TaskHome[] {
  const held = heldTaskIdsFor(client, userId);
  if (held.homes) return held.homes;
  const scope = { hostId: null, userId };
  const homes: TaskHome[] = [];
  for (const [, page] of client.getQueriesData<ListTasksResponse>({
    predicate: (q) => cloudEpicTasksQueryKeyMatchesScope(q.queryKey, scope),
  })) {
    if (page) collectListedHomes(page, homes);
  }
  for (const [, page] of client.getQueriesData<GetTaskContextsResponse>({
    predicate: (q) => epicTaskContextsQueryKeyMatchesScope(q.queryKey, scope),
  })) {
    if (!page?.homeByTaskId) continue;
    for (const [id, home] of Object.entries(page.homeByTaskId)) {
      if (
        id === home.taskId &&
        isFoundTaskContext(page.tasks[id]) &&
        !page.localHomedTaskIds?.includes(id)
      )
        homes.push(home);
    }
  }
  held.homes = homes;
  return homes;
}

export function collectListedHomes(page: ListTasksResponse, homes: TaskHome[]) {
  for (const row of page.tasks) {
    const home = row.taskHome;
    if (home && home.taskId === row.epic?.light?.id && row.home !== "local")
      homes.push(home);
  }
}

function scanHeldTaskIds(
  queryClient: QueryClient,
  scope: CloudEpicTasksCacheScope,
): ReadonlyArray<readonly [string, string]> {
  const taskIds = new Set<string>();
  for (const [, response] of queryClient.getQueriesData<ListTasksResponse>({
    predicate: (query) =>
      cloudEpicTasksQueryKeyMatchesScope(query.queryKey, scope) ||
      epicPinReadingQueryKeyMatchesScope(query.queryKey, scope),
  })) {
    if (response === undefined) continue;
    for (const task of response.tasks) {
      const taskId = task.epic?.light?.id;
      if (taskId !== undefined) taskIds.add(taskId);
    }
  }
  for (const [
    ,
    response,
  ] of queryClient.getQueriesData<GetTaskContextsResponse>({
    predicate: (query) =>
      epicTaskContextsQueryKeyMatchesScope(query.queryKey, scope),
  })) {
    if (response === undefined) continue;
    for (const [taskId, resolution] of Object.entries(response.tasks)) {
      // An answer that did not find its task (gone, out of reach, unknown)
      // names no task the person can open.
      if (isFoundTaskContext(resolution)) taskIds.add(taskId);
    }
  }
  return [...taskIds]
    .map((taskId): readonly [string, string] => [taskId.toLowerCase(), taskId])
    .sort(([a], [b]) => compareCodeUnits(a, b));
}

/** The order `<` reads strings in, which the prefix search below relies on. */
function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/**
 * Up to two ids `prefix` begins (ignoring case) among the tasks the person's
 * cached task lists and cached `epic.getTaskContexts` batches found: two is
 * enough to tell one task from several.
 */
export function findCachedTaskIdsByPrefix(
  queryClient: QueryClient,
  userId: string,
  prefix: string,
): ReadonlySet<string> {
  const held = heldTaskIdsFor(queryClient, userId);
  held.entries ??= scanHeldTaskIds(queryClient, { hostId: null, userId });
  const entries = held.entries;
  const normalizedPrefix = prefix.toLowerCase();
  let low = 0;
  let high = entries.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (entries[middle][0] < normalizedPrefix) low = middle + 1;
    else high = middle;
  }
  const matches = new Set<string>();
  for (
    let index = low;
    index < entries.length && matches.size < 2;
    index += 1
  ) {
    const [lowerCased, taskId] = entries[index];
    if (!lowerCased.startsWith(normalizedPrefix)) break;
    matches.add(taskId);
  }
  return matches;
}

/**
 * A task's kind from the same cached lists and batches, or `null` while none
 * names it; the person's assistant task is known by its id. The answers a
 * surface is watching come first: a change of kind re-reads only those.
 */
export function findCachedTaskKind(
  queryClient: QueryClient,
  userId: string,
  taskId: string,
): TaskKind | null {
  if (isAssistantTaskId(taskId, userId)) return "assistant";
  const scope = { hostId: null, userId };
  const watchedThenNewest = queryClient
    .getQueryCache()
    .findAll({ predicate: ({ queryKey }) => holdsTaskIds(queryKey, scope) })
    .sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt)
    .sort((a, b) => Number(b.isActive()) - Number(a.isActive()));
  for (const { queryKey } of watchedThenNewest) {
    const kind = isEpicTaskContextsQueryKey(queryKey)
      ? queryClient.getQueryData<GetTaskContextsResponse>(queryKey)
          ?.taskKindByTaskId?.[taskId]?.kind
      : queryClient
          .getQueryData<ListTasksResponse>(queryKey)
          ?.tasks.find((task) => task.epic?.light?.id === taskId)?.kind;
    if (kind !== undefined) return kind;
  }
  return null;
}

/**
 * Calls `onChange` when what {@link findCachedTaskIdsByPrefix} and
 * {@link findCachedTaskKind} read for `userId` may have moved, and for no
 * other cache event.
 */
export function subscribeToCachedTaskIds(
  queryClient: QueryClient,
  userId: string,
  onChange: () => void,
): () => void {
  const held = heldTaskIdsFor(queryClient, userId);
  const listener = notifyManager.batchCalls(onChange);
  held.listeners.add(listener);
  return () => {
    held.listeners.delete(listener);
  };
}

/**
 * Calls `onChange` for a cache event on an `epic.getTaskContexts` batch
 * `findCachedTaskContext` reads for `scope`, and for no other.
 */
export function subscribeToTaskContextsCaches(
  queryClient: QueryClient,
  scope: CloudEpicTasksCacheScope,
  onChange: () => void,
): () => void {
  return subscribeToQueryFamily(
    queryClient,
    (queryKey) => epicTaskContextsQueryKeyMatchesScope(queryKey, scope),
    onChange,
  );
}

export function setEpicPinnedInCloudTaskCaches(
  queryClient: QueryClient,
  scope: CloudEpicTasksCacheScope,
  epicId: string,
  pinned: boolean,
): void {
  patchMatchingQueries(
    queryClient,
    // The pin READING cache is enrolled here, which covers the optimistic patch
    // and its rollback in one place - `onError` inverts the bit through this
    // same function. With `staleTime: Infinity`, a missed write can leave the
    // rendered pin stale.
    (query) =>
      cloudEpicTasksQueryKeyMatchesScope(query.queryKey, scope) ||
      epicPinReadingQueryKeyMatchesScope(query.queryKey, scope),
    (response: ListTasksResponse) =>
      setEpicPinnedInCloudTasksResponse(response, epicId, pinned),
  );
  setEpicPinnedInTaskContextsCaches(queryClient, scope, epicId, pinned);
}

export function setEpicPinnedInTaskContextsCaches(
  queryClient: QueryClient,
  scope: CloudEpicTasksCacheScope,
  epicId: string,
  pinned: boolean,
): void {
  for (const [
    queryKey,
    response,
  ] of queryClient.getQueriesData<GetTaskContextsResponse>({
    predicate: (query) =>
      epicTaskContextsQueryKeyMatchesScope(query.queryKey, scope),
  })) {
    if (response === undefined) continue;
    const next = setEpicPinnedInTaskContextsResponse(response, epicId, pinned);
    if (next !== response) patchTaskContexts(queryClient, queryKey, next);
  }
}

/**
 * Keeps the cached `home` marker in step with what the epic's own stream says
 * - `s4-promotion-task-list-invalidation`.
 *
 * `epic.listTasks` is `staleTime: Infinity` and manual-refresh-only, so a row's
 * `home` is frozen at whatever the page said when it loaded. Two writes made
 * that stale on purpose:
 *
 *  - `epic.create` patches its returned `TaskLight` straight into the cache,
 *    and that type has nowhere to carry `home` - so a local-first epic entered
 *    the list looking cloud-backed from the instant it was created.
 *  - promotion completing flips the epic to cloud-durable, and nothing told
 *    the list; the row kept `home: "local"`.
 *
 * Both surface the same way: History offers (or withholds) the cloud-only pin
 * action for a row whose real home is the opposite, and pin is one of the
 * mutations that patches this cache - so using it cannot self-heal the marker.
 * The open epic's `cloudSyncStatus` frames are the authority the list lacks.
 */
export function setEpicLocalHomeInCloudTaskCaches(
  queryClient: QueryClient,
  scope: CloudEpicTasksCacheScope,
  epicId: string,
  localHome: boolean,
): void {
  patchMatchingQueries(
    queryClient,
    (query) =>
      cloudEpicTasksQueryKeyMatchesScope(query.queryKey, scope) ||
      cloudEpicTasksLastKnownQueryKeyMatchesScope(query.queryKey, scope),
    (response: ListTasksResponse) =>
      setEpicLocalHomeInCloudTasksResponse(response, epicId, localHome),
  );
}

function patchMatchingQueries<TResponse>(
  queryClient: QueryClient,
  predicate: (query: Query) => boolean,
  patch: (response: TResponse) => TResponse,
): void {
  for (const [queryKey, response] of queryClient.getQueriesData<TResponse>({
    predicate,
  })) {
    if (response === undefined) continue;
    const next = patch(response);
    if (next === response) continue;
    queryClient.setQueryData<TResponse>(queryKey, next);
  }
}

function setEpicPinnedInTaskContextsResponse(
  response: GetTaskContextsResponse,
  epicId: string,
  pinned: boolean,
): GetTaskContextsResponse {
  const entry = Object.entries(response.tasks).find(
    ([, resolution]) =>
      isFoundTaskContext(resolution) &&
      resolution.task.epic?.light?.id === epicId,
  );
  if (entry === undefined) return response;
  const [taskId, resolution] = entry;
  if (
    !isFoundTaskContext(resolution) ||
    (resolution.task.pinned ?? false) === pinned
  ) {
    return response;
  }
  return {
    ...response,
    tasks: {
      ...response.tasks,
      [taskId]: {
        ...resolution,
        task: { ...resolution.task, pinned },
      },
    },
  };
}

/**
 * Local pin readings also supply Current tasks rows. Enroll them in title and
 * delete patches as well as pin writes; authoritative renames cancel and
 * restart in-flight reads so a delayed initial page cannot undo the write.
 * New local epics re-key the owning host's population instead of fabricating
 * a pin reading from a create response. Home changes likewise re-key that
 * population. History pagination and last-viewed ordering do not apply here.
 */
export function epicPinReadingQueryKeyMatchesScope(
  queryKey: readonly unknown[],
  scope: CloudEpicTasksCacheScope,
): boolean {
  return (
    isEpicPinReadingQueryKey(queryKey) &&
    (scope.hostId === null || queryKey[1] === scope.hostId) &&
    queryKey[4] === scope.userId
  );
}

export function cloudEpicTasksQueryKeyMatchesScope(
  queryKey: readonly unknown[],
  scope: CloudEpicTasksCacheScope,
): boolean {
  return (
    isCloudEpicTasksQueryKey(queryKey) &&
    queryKey[0] === "host" &&
    (scope.hostId === null || queryKey[1] === scope.hostId) &&
    queryKey[5] === scope.userId
  );
}

function cloudEpicTasksLastKnownQueryKeyMatchesScope(
  queryKey: readonly unknown[],
  scope: CloudEpicTasksCacheScope,
): boolean {
  return (
    queryKey[0] === "host" &&
    (scope.hostId === null || queryKey[1] === scope.hostId) &&
    queryKey[2] === "cloud.listTasks.lastKnown" &&
    queryKey[3] === scope.userId
  );
}

export function cloudEpicTasksLastViewedQueryKeyMatchesScope(
  queryKey: readonly unknown[],
  scope: CloudEpicTasksCacheScope,
): boolean {
  if (!cloudEpicTasksQueryKeyMatchesScope(queryKey, scope)) return false;
  const request = queryKey[3];
  return (
    request !== null &&
    typeof request === "object" &&
    "sort" in request &&
    request.sort === "last-viewed"
  );
}

/**
 * Scope match for `epic.getTaskContexts` keys:
 * `["host", hostId, "epic.getTaskContexts", { taskIds }, userId]`.
 */
export function epicTaskContextsQueryKeyMatchesScope(
  queryKey: readonly unknown[],
  scope: CloudEpicTasksCacheScope,
): boolean {
  return (
    isEpicTaskContextsQueryKey(queryKey) &&
    (scope.hostId === null || queryKey[1] === scope.hostId) &&
    queryKey[4] === scope.userId
  );
}

/**
 * Scope match for `epic.listPinned` keys:
 * `["host", servingHostId, "epic.listPinned", params, userId]`.
 */
export function epicListPinnedQueryKeyMatchesScope(
  queryKey: readonly unknown[],
  scope: CloudEpicTasksCacheScope,
): boolean {
  return (
    isEpicListPinnedQueryKey(queryKey) &&
    (scope.hostId === null || queryKey[1] === scope.hostId) &&
    queryKey[4] === scope.userId
  );
}

function updateEpicTitleInTasksList<
  TResponse extends { readonly tasks: readonly ListTaskLight[] },
>(response: TResponse, epicId: string, title: string): TResponse {
  const tasks = response.tasks.map((task) => {
    const next = updateEpicTitleInListTaskLight(task, epicId, title);
    return next ?? task;
  });
  const changed = tasks.some((task, index) => task !== response.tasks[index]);
  return changed ? { ...response, tasks } : response;
}

function updateEpicTitleInTaskContextsResponse(
  response: GetTaskContextsResponse,
  epicId: string,
  title: string,
): GetTaskContextsResponse {
  let changed = false;
  const tasks: Record<string, TaskContextResult> = {};
  for (const [taskId, resolution] of Object.entries(response.tasks)) {
    if (!isFoundTaskContext(resolution)) {
      tasks[taskId] = resolution;
      continue;
    }
    const next = updateEpicTitleInListTaskLight(resolution.task, epicId, title);
    if (next === null) {
      tasks[taskId] = resolution;
      continue;
    }
    changed = true;
    tasks[taskId] = { ...resolution, task: next };
  }
  return changed ? { ...response, tasks } : response;
}

/**
 * Returns a new row with the epic title updated, or `null` when the row does
 * not carry `epicId` / already has `title` (identity-preserving skip).
 */
function updateEpicTitleInListTaskLight(
  task: ListTaskLight,
  epicId: string,
  title: string,
): ListTaskLight | null {
  const epic = task.epic;
  const light = epic?.light;
  if (epic === null || epic === undefined) return null;
  if (light === null || light === undefined) return null;
  if (light.id !== epicId || light.title === title) return null;
  return {
    ...task,
    epic: {
      ...epic,
      light: {
        ...light,
        title,
      },
    },
  };
}

function normalizeEpicTitle(title: string): string | null {
  const trimmed = title.trim();
  return trimmed.length > 0 ? trimmed : null;
}
