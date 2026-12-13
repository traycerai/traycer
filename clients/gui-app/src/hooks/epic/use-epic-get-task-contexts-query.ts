import { useMemo } from "react";
import {
  activeLabelsRequest,
  isTransientTaskAnswer,
  labelsLookup,
  TaskContextBatchError,
} from "@/hooks/epic/use-open-task-context-reads";
import { singleTaskReadLoss } from "@/lib/cloud-epic-tasks-query/cache";
import { unansweredLoss } from "@/lib/epics/open-task-pin-reading";
import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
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
  TASK_CONTEXT_TITLE_STALE_TIME_MS,
  foundTaskContextRows,
  foundForTask,
  taskContextHomeAnswers,
} from "@/lib/epics/host-task-reads";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import {
  withHistoryRowPeer,
  type HistoryListedTask,
} from "@/lib/history-composition/history-row-peer";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";

export { TASK_CONTEXT_TITLE_STALE_TIME_MS } from "@/lib/epics/host-task-reads";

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
   * The subset of `tasksById` the host marked local-homed - `@1.3`'s
   * `localHomedTaskIds` sibling.
   *
   * Carried rather than dropped because `tasks` is a `z.record`, so the home
   * marker could NOT be added to the row itself (the additivity gate treats a
   * record's value schema as opaque). A consumer that projects only
   * `response.tasks` therefore loses the one fact the minor was added to
   * carry, and a context-only search hit - a local epic matched by branch,
   * path, or PR - reads as cloud-backed.
   *
   * Empty means the host said nothing (an older host, or an `@1.0`
   * negotiation), which reads as cloud-or-unknown and never as local.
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
  /** A menu reopens the addressed task's lookup if a later loss withdrew it. */
  readonly menu?: "labels" | "pin" | "local-pin" | undefined;
  /**
   * Whether this caller may SPEND the account's cloud capability on the batch.
   *
   * Required, and deliberately not derived here from the auth store: `userId`
   * below is an ADMISSION fact (`admitsLocalPlane` resolves one for an
   * `unverified` session, off this device's credentials file), and reading it
   * as an authorization is exactly the conflation this parameter exists to
   * break. `epic.getTaskContexts` reaches the account's servers for every id it
   * cannot answer locally, so a caller that passes a widened identity has to
   * state the cloud half separately - the value is
   * `authorizesCloudCapability(status)` at every current call site.
   *
   * A caller that has already gated its whole surface on the verdict passes
   * `true`; what is not available is omitting the question.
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
 * `options.enabled` is the cloud-authorization half and is ANDed with the two
 * intrinsic gates below rather than replacing either - a known user and a
 * non-empty id list are still required of an authorized caller.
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
  const queryClient = useQueryClient();
  const retry = queryClient.getDefaultOptions().queries?.retry;
  const requests = useMemo(
    () =>
      chunkTaskIds(taskIds, GET_TASK_CONTEXTS_MAX_IDS).map((chunk) => ({
        method: "epic.getTaskContexts" as const,
        params: { taskIds: [...chunk] },
        ...(options.menu === "labels" &&
        taskIds.length === 1 &&
        hostId !== null &&
        userId !== null
          ? { batch: labelsLookup(hostId, userId, taskIds[0]) }
          : {}),
      })),
    [taskIds, options.menu, hostId, userId],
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
      // A joined read already used the batch's retry policy, including
      // transport exhaustion. A direct Labels request keeps the app policy.
      ...(options.menu === "labels" && typeof retry === "function"
        ? {
            retry: (count: number, error: HostRpcError) =>
              !(error instanceof TaskContextBatchError) && retry(count, error),
          }
        : {}),
      refetchOnMount: (query) => {
        if (options.menu === undefined || taskIds.length !== 1) return true;
        const { data } = query.state;
        const loss = unansweredLoss(data, singleTaskReadLoss(query.queryKey));
        if (loss !== null) return loss.loss === "gone" ? false : "always";
        const id = taskIds[0];
        const row = data?.tasks[id];
        if (options.menu === "labels") {
          if (
            (row === undefined || isTransientTaskAnswer(row)) &&
            activeLabelsRequest(queryClient, { client, hostId, userId }, id) !==
              undefined
          )
            return "always";
        } else {
          if (!foundForTask(row, id)) return "always";
          // A team computer can report the viewer's pin only for local tasks.
          const canReadPin =
            options.menu === "pin" || data?.localHomedTaskIds?.includes(id);
          if (canReadPin && row.task.pinned === undefined) return "always";
        }
        return true;
      },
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
      for (const [taskId, task] of foundTaskContextRows(result.data)) {
        tasksById.set(taskId, withHistoryRowPeer(task, hostId));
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
