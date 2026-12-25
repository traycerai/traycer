import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import type { WorktreeHostEntryV14 } from "@traycer/protocol/host/index";
import {
  GET_TASK_CONTEXTS_MAX_IDS,
  isFoundTaskContext,
  type GetTaskContextsResponse,
  type ListTaskLight,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { type HostRpcRegistry } from "@/lib/host";
import { useHostQueries } from "@/hooks/host/use-host-queries";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { TASK_CONTEXT_TITLE_STALE_TIME_MS } from "@/hooks/epic/use-epic-get-task-contexts-query";
import { useCloudEpicTasksQuery } from "@/hooks/epics/use-cloud-epic-tasks-query";
import {
  readEpicTitlesFromCloudTaskCaches,
  subscribeToCloudTaskListCaches,
} from "@/lib/cloud-epic-tasks-query/cache";
import {
  decodeStringMapSnapshot,
  encodeStringMapSnapshot,
} from "@/lib/string-map-snapshot";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";

const EMPTY_TASK_TITLES: ReadonlyMap<string, string> = new Map();

/** The Task title of every owner `epicId` on the listing: {@link useTaskTitles}. */
export function useWorktreeTaskTitles(
  client: HostClient<HostRpcRegistry> | null,
  worktrees: readonly WorktreeHostEntryV14[],
  cloudAuthorized: boolean,
): ReadonlyMap<string, string> {
  const epicIds = useMemo(
    () => worktrees.flatMap(({ owners }) => owners.map(({ epicId }) => epicId)),
    [worktrees],
  );
  return useTaskTitles(client, epicIds, cloudAuthorized);
}

/**
 * Resolves each of `taskIds` to its Task title in two tiers:
 *
 * 1. **Tier 1 (free):** scan cloud epic-tasks caches the app already maintains
 *    for the signed-in user (`readEpicTitlesFromCloudTaskCaches`). Scope is
 *    `hostId: null` so an epic cached under any host still resolves. We warm
 *    those caches with the shared first-page query History/home use.
 * 2. **Tier 2:** one (or cap-sized) `epic.getTaskContexts` batch for the
 *    still-unresolved ids, keyed by `(hostId, userId, sorted id set)` via the
 *    host-query wrapper. `null` (deleted / not permitted) stays absent → the
 *    chip renderer keeps the muted "Owner unresolved" demotion. Older hosts
 *    that lack the method fail with `E_HOST_UNSUPPORTED` and we fall back to
 *    tier 1 only (today's behavior). Generic/network errors leave rows
 *    unresolved without a new failure surface.
 */
export function useTaskTitles(
  client: HostClient<HostRpcRegistry> | null,
  taskIds: readonly string[],
  /**
   * The live cloud verdict (`authorizesCloudCapability`). Tier 2 is a
   * CAPABILITY SPEND: `epic.getTaskContexts` consults the cloud for ids the
   * host cannot resolve locally, so merely viewing the Worktrees panel while
   * `unverified` would spend the retained credential after the verdict was
   * withdrawn. Tier 1 reads caches and spends nothing, so it stays on.
   */
  cloudAuthorized: boolean,
): ReadonlyMap<string, string> {
  const queryClient = useQueryClient();
  const epicIds = useMemo(
    () =>
      [...new Set(taskIds)].sort((left, right) => left.localeCompare(right)),
    [taskIds],
  );
  // Only warm the shared cloud-tasks cache when something actually needs a title.
  const cloud = useCloudEpicTasksQuery(undefined, {
    enabled: epicIds.length > 0,
  });
  const userId = cloud.currentUserId;

  // The title scan reads the query cache directly, so it is read as a VALUE
  // through the change channel of the task lists it scans rather than re-run
  // behind a discarded trigger dependency.
  const subscribeToTitleSources = useCallback(
    (onStoreChange: () => void) =>
      userId === null
        ? () => undefined
        : subscribeToCloudTaskListCaches(
            queryClient,
            { hostId: null, userId },
            onStoreChange,
          ),
    [queryClient, userId],
  );
  const tier1Snapshot = useSyncExternalStore(subscribeToTitleSources, () =>
    userId === null || epicIds.length === 0
      ? ""
      : encodeStringMapSnapshot(
          Object.entries(
            readEpicTitlesFromCloudTaskCaches(
              queryClient,
              { hostId: null, userId },
              epicIds,
            ),
          ),
        ),
  );
  const tier1Titles = useMemo(
    () =>
      tier1Snapshot.length === 0
        ? EMPTY_TASK_TITLES
        : decodeStringMapSnapshot(tier1Snapshot),
    [tier1Snapshot],
  );

  const unresolvedIds = useMemo(
    () => epicIds.filter((id) => !tier1Titles.has(id)),
    [epicIds, tier1Titles],
  );

  const batchRequests = useMemo(
    () =>
      chunkTaskIds(unresolvedIds, GET_TASK_CONTEXTS_MAX_IDS).map((taskIds) => ({
        method: "epic.getTaskContexts" as const,
        params: { taskIds: [...taskIds] },
      })),
    [unresolvedIds],
  );

  const tier2Titles = useHostQueries<
    HostRpcRegistry,
    "epic.getTaskContexts",
    ReadonlyMap<string, string>
  >({
    client,
    requests: batchRequests,
    cacheKeyIdentity: userId === null ? undefined : userId,
    preflight: cloudVerdictPreflight("epic.getTaskContexts"),
    options: {
      enabled: cloudAuthorized && userId !== null && unresolvedIds.length > 0,
      // Same presentation-only window as the History reader: the Settings
      // panel remounts on every open, and a title next to a worktree row does
      // not need a round trip each time.
      staleTime: TASK_CONTEXT_TITLE_STALE_TIME_MS,
    },
    combine: combineTaskContextTitleResults,
  });

  return useMemo(() => {
    if (userId === null || epicIds.length === 0) return EMPTY_TASK_TITLES;
    if (tier2Titles.size === 0) return tier1Titles;
    const merged = new Map(tier1Titles);
    for (const [id, title] of tier2Titles) {
      if (!merged.has(id)) merged.set(id, title);
    }
    return merged;
  }, [userId, epicIds, tier1Titles, tier2Titles]);
}

function combineTaskContextTitleResults(
  results: Array<UseQueryResult<GetTaskContextsResponse, HostRpcError>>,
): ReadonlyMap<string, string> {
  // Older host: method unsupported → stay on tier 1 only (no throw).
  if (
    results.some(
      (result) =>
        result.error !== null && isUnservedMethodCode(result.error.code),
    )
  ) {
    return EMPTY_TASK_TITLES;
  }
  const titles = new Map<string, string>();
  for (const result of results) {
    if (result.data === undefined) continue;
    for (const title of titlesFromTaskContextsResponse(result.data)) {
      if (!titles.has(title.id)) titles.set(title.id, title.title);
    }
  }
  return titles;
}

function titlesFromTaskContextsResponse(
  response: GetTaskContextsResponse,
): ReadonlyArray<{ readonly id: string; readonly title: string }> {
  return Object.values(response.tasks).flatMap((task) => {
    const extracted = isFoundTaskContext(task)
      ? titleFromListTaskLight(task.task)
      : null;
    return extracted === null ? [] : [extracted];
  });
}

function titleFromListTaskLight(
  task: ListTaskLight,
): { readonly id: string; readonly title: string } | null {
  const light = task.epic?.light;
  if (light === null || light === undefined) return null;
  const title = light.title.trim();
  if (title.length === 0) return null;
  return { id: light.id, title };
}

function chunkTaskIds(
  ids: readonly string[],
  maxPerChunk: number,
): ReadonlyArray<ReadonlyArray<string>> {
  if (ids.length === 0) return [];
  return Array.from(
    { length: Math.ceil(ids.length / maxPerChunk) },
    (_value, index) =>
      ids.slice(index * maxPerChunk, (index + 1) * maxPerChunk),
  );
}
