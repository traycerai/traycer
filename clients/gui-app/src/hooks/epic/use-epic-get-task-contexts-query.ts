import { useMemo } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import {
  GET_TASK_CONTEXTS_MAX_IDS,
  isFoundTaskContext,
  type GetTaskContextsResponse,
  type TaskContextResult,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { useTaskRecordRequester } from "@/hooks/epic/use-task-record-requester";
import { useHostClient, type HostRpcRegistry } from "@/lib/host";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { useHostQueries } from "@/hooks/host/use-host-queries";
import {
  foundTaskContextRows,
  taskContextHomeAnswers,
} from "@/lib/epics/host-task-reads";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import {
  withHistoryRowPeer,
  withHistorySyncPending,
  type HistoryListedTask,
} from "@/lib/history-composition/history-row-peer";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";

/**
 * Title backfills can stay fresh longer than destructive existence checks.
 * Live titles follow the open session. History explicitly refetches
 * mounted batches when reconciling off-page activity.
 */
export const TASK_CONTEXT_TITLE_STALE_TIME_MS = 5 * 60_000;

export interface EpicTaskContextRefetchBatch {
  readonly taskIds: readonly string[];
  readonly refetch: () => Promise<void>;
}

export interface EpicTaskContexts {
  readonly tasksById: ReadonlyMap<string, HistoryListedTask>;
  readonly resolutionsById: ReadonlyMap<string, TaskContextResult>;
  readonly pendingTaskIds: ReadonlySet<string>;
  /** Refreshes each mounted context batch once, including inside staleTime. */
  readonly refetch: () => Promise<void>;
  /** Individual query batches so shared History scopes can dedupe by key. */
  readonly refetchBatches: readonly EpicTaskContextRefetchBatch[];
  /**
   * Keep @1.3's localHomedTaskIds alongside tasks so local search hits
   * retain their home. The additivity check treats z.record values as
   * opaque, so the marker must travel separately. Older hosts can omit it.
   * Use homeAnsweredTaskIds to distinguish unknown from known non-local.
   */
  readonly localHomedTaskIds: ReadonlySet<string>;
  /**
   * The ids a batch answered about home: those in `tasks` of a batch whose
   * response carried `localHomedTaskIds`. One of these not in
   * `localHomedTaskIds` is known not to be local. An id outside it has no
   * answer: an older host or negotiation sent no marker, or the host could
   * not decide the id and left it out of `tasks`.
   */
  readonly homeAnsweredTaskIds: ReadonlySet<string>;
  /** Rows whose response affirmatively reported their home status. */
  readonly taskIdsWithHomeAnswer: ReadonlySet<string>;
  /**
   * Found task IDs whose batch came from a `@1.6+` peer that sent the
   * authoritative `ownerEnvironmentIdByTaskId` sibling map. Absent IDs come
   * from older peers that stripped explicit owner environment IDs.
   */
  readonly ownerEnvironmentAnsweredTaskIds: ReadonlySet<string>;
  readonly isFetching: boolean;
  /**
   * Some batch has not answered yet. Unlike `isFetching`, a background
   * refetch of a batch that already answered does not count, so a caller can
   * tell "no answer yet" apart from "answered, and refreshing".
   */
  readonly isPending: boolean;
  readonly error: Error | null;
}

type CombinedTaskContexts = Omit<EpicTaskContexts, "refetchBatches"> & {
  readonly batchRefetches: readonly (() => Promise<void>)[];
};

export interface UseEpicGetTaskContextsOptions {
  readonly hostId?: string | null | undefined;
  /**
   * Require cloud authorization separately. An unverified session may have
   * a local user ID, but getTaskContexts can contact the account's servers
   * for any ID it cannot resolve locally. Already gated callers pass true.
   */
  readonly enabled: boolean;
}

/**
 * Resolves task ids to their cloud `ListTaskLight` contexts via cap-sized
 * `epic.getTaskContexts` batches. Only `found` rows enter `tasksById`;
 * `resolutionsById` carries the host's other verdicts. Cache identity is
 * scoped by `userId` because permission-dependent responses must not leak
 * across account switches; the hook stays disabled until a user is known.
 * An older host without the method degrades to an empty map, not an error.
 *
 * Enable only with cloud authorization, a known user and a nonempty ID list.
 */
export function useEpicGetTaskContexts(
  taskIds: readonly string[],
  userId: string | null,
  options: UseEpicGetTaskContextsOptions,
): EpicTaskContexts {
  const client = useHostClient();
  // With no host named, the app's client: on Traycer cloud it names none, and
  // the cloud answers task titles itself.
  const appClient = useTaskRecordRequester(client);
  const { hostId } = options;
  const requester = useMemo(() => {
    if (hostId === undefined) return appClient;
    return hostId === null ? null : client.createRequesterForHostId(hostId);
  }, [appClient, client, hostId]);
  return useEpicGetTaskContextsForClient(requester, taskIds, userId, options);
}

/**
 * {@link useEpicGetTaskContexts} on `client`'s host: a tab reads through its
 * own host's client (`useTabHostClient`), not the app's.
 */
export function useEpicGetTaskContextsForClient(
  client: HostClient<HostRpcRegistry> | null,
  taskIds: readonly string[],
  userId: string | null,
  options: UseEpicGetTaskContextsOptions,
): EpicTaskContexts {
  // The requester is pinned, and useHostQueries keys this batch by that
  // requester's peer. Reusing its answer cannot reattribute it to a new peer.
  const { hostId } = useReactiveHostReadiness(client);
  const requests = useMemo(
    () =>
      chunkTaskIds(taskIds, GET_TASK_CONTEXTS_MAX_IDS).map((chunk) => ({
        method: "epic.getTaskContexts" as const,
        params: { taskIds: [...chunk] },
      })),
    [taskIds],
  );
  const combined = useHostQueries<
    HostRpcRegistry,
    "epic.getTaskContexts",
    CombinedTaskContexts
  >({
    client,
    requests,
    cacheKeyIdentity: userId === null ? undefined : userId,
    // `options.enabled` is the verdict at render; this is the verdict at
    // dispatch, which a retry episode already running at demotion needs.
    preflight: cloudVerdictPreflight("epic.getTaskContexts"),
    options: {
      enabled: options.enabled && userId !== null && taskIds.length > 0,
      staleTime: TASK_CONTEXT_TITLE_STALE_TIME_MS,
    },
    combine: (results) => combineTaskContextResults(results, requests, hostId),
  });
  return {
    ...combined,
    refetchBatches: requests.map((request, index) => ({
      taskIds: request.params.taskIds,
      refetch: combined.batchRefetches[index],
    })),
  };
}

function combineTaskContextResults(
  results: Array<UseQueryResult<GetTaskContextsResponse, HostRpcError>>,
  requests: ReadonlyArray<{
    readonly params: { readonly taskIds: readonly string[] };
  }>,
  hostId: string | null,
): CombinedTaskContexts {
  const tasksById = new Map<string, HistoryListedTask>();
  const resolutionsById = new Map<string, TaskContextResult>();
  const pendingTaskIds = new Set<string>();
  const localHomedTaskIds = new Set<string>();
  const homeAnsweredTaskIds = new Set<string>();
  const taskIdsWithHomeAnswer = new Set<string>();
  const ownerEnvironmentAnsweredTaskIds = new Set<string>();
  const batchRefetches = results.map((result) => async () => {
    await result.refetch();
  });
  for (const [index, result] of results.entries()) {
    if (result.data === undefined) {
      if (result.isFetching) {
        for (const taskId of requests[index]?.params.taskIds ?? [])
          pendingTaskIds.add(taskId);
      }
      continue;
    }
    for (const [taskId, resolution] of Object.entries(result.data.tasks)) {
      resolutionsById.set(taskId, resolution);
      if (taskContextResponseSaysHome(resolution, result.data)) {
        taskIdsWithHomeAnswer.add(taskId);
      }
    }
    // A row is attributed to the requester's own host, so only a known host
    // lists one.
    if (hostId !== null) {
      const pending = new Set(result.data.syncPendingTaskIds);
      const answeredOwner =
        result.data.ownerEnvironmentIdByTaskId !== undefined;
      for (const [taskId, task] of foundTaskContextRows(result.data)) {
        tasksById.set(
          taskId,
          withHistorySyncPending(withHistoryRowPeer(task, hostId), pending),
        );
        if (answeredOwner) ownerEnvironmentAnsweredTaskIds.add(taskId);
      }
    }
    addHomeAnswers(result.data, { localHomedTaskIds, homeAnsweredTaskIds });
  }
  return {
    tasksById,
    resolutionsById,
    pendingTaskIds,
    refetch: async () => {
      await Promise.all(batchRefetches.map((refetch) => refetch()));
    },
    batchRefetches,
    localHomedTaskIds,
    homeAnsweredTaskIds,
    taskIdsWithHomeAnswer,
    ownerEnvironmentAnsweredTaskIds,
    isFetching: results.some((result) => result.isFetching),
    isPending: results.some((result) => result.isPending),
    // Older host: method unsupported → degrade silently to an empty map.
    error:
      results
        .map((result) => result.error)
        .find(
          (error): error is HostRpcError =>
            error !== null && !isUnservedMethodCode(error.code),
        ) ?? null,
  };
}

/**
 * One batch's word on where its tasks live, into the combined sets. Kept per
 * batch: only a batch that carries the marker answers for its ids.
 */
function addHomeAnswers(
  data: GetTaskContextsResponse,
  into: {
    readonly localHomedTaskIds: Set<string>;
    readonly homeAnsweredTaskIds: Set<string>;
  },
): void {
  for (const taskId of data.localHomedTaskIds ?? []) {
    into.localHomedTaskIds.add(taskId);
  }
  for (const taskId of taskContextHomeAnswers(
    data.tasks,
    data.localHomedTaskIds,
  )?.keys() ?? []) {
    into.homeAnsweredTaskIds.add(taskId);
  }
}

function taskContextResponseSaysHome(
  resolution: TaskContextResult,
  response: GetTaskContextsResponse,
): boolean {
  return (
    resolution.status === "confirmed-absent" ||
    (isFoundTaskContext(resolution) && response.localHomedTaskIds !== undefined)
  );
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
