import { useMemo } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import {
  GET_TASK_CONTEXTS_MAX_IDS,
  isFoundTaskContext,
  type GetTaskContextsResponse,
  type ListTaskLight,
  type TaskContextResult,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { useHostClient, type HostRpcRegistry } from "@/lib/host";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { useHostQueries } from "@/hooks/host/use-host-queries";

/**
 * Default stale window for the title/context readers of
 * `epic.getTaskContexts`. Most callers render a Task title next to an id,
 * so a fetch per mount buys nothing. History explicitly refetches its mounted
 * batches while reconciling an off-page activity key. This default is much
 * longer than the existence reconciler's window
 * (`epic-tab-existence-reconciler.tsx`), which checks destructive existence.
 * A rename still lands promptly:
 * the epic's own Y.Doc drives every surface that shows a live title, and this
 * batch only backfills ids no cloud-tasks page has cached.
 */
export const TASK_CONTEXT_TITLE_STALE_TIME_MS = 5 * 60_000;

export interface EpicTaskContextRefetchBatch {
  readonly taskIds: readonly string[];
  readonly refetch: () => Promise<void>;
}

export interface EpicTaskContexts {
  readonly tasksById: ReadonlyMap<string, ListTaskLight>;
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
  return useEpicGetTaskContextsForClient(
    useHostClient(),
    taskIds,
    userId,
    options,
  );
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
    combine: (results) => combineTaskContextResults(results, requests),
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
): CombinedTaskContexts {
  const tasksById = new Map<string, ListTaskLight>();
  const resolutionsById = new Map<string, TaskContextResult>();
  const pendingTaskIds = new Set<string>();
  const localHomedTaskIds = new Set<string>();
  const homeAnsweredTaskIds = new Set<string>();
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
      if (isFoundTaskContext(resolution)) {
        // The frozen row cannot carry activity (`@1.4`) or kind and look
        // (`@1.5`), so they come in sibling maps; put back on the row, a
        // context row reads like a list row. A fact the host did not send is
        // left off.
        const recentAt = result.data.recentAtByTaskId?.[taskId];
        tasksById.set(taskId, {
          ...resolution.task,
          ...(recentAt === undefined ? {} : { recentAt }),
          ...result.data.taskKindByTaskId?.[taskId],
        });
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
    isFetching: results.some((result) => result.isFetching),
    isPending: results.some((result) => result.isPending),
    // Older host: method unsupported → degrade silently to an empty map.
    error:
      results
        .map((result) => result.error)
        .find(
          (error): error is HostRpcError =>
            error !== null && error.code !== "E_HOST_UNSUPPORTED",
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

/**
 * What one `epic.getTaskContexts` answer says about where its tasks live: for
 * each id in `tasks`, whether the host keeps it only on its computer. `null`
 * for an answer with no home marker (an older host or negotiation), which
 * says nothing about any id. An id the host could not decide is not in
 * `tasks`, so it has no entry.
 */
export function taskContextHomeAnswers(
  tasks: Readonly<Record<string, unknown>>,
  localHomedTaskIds: ReadonlyArray<string> | undefined,
): ReadonlyMap<string, boolean> | null {
  if (localHomedTaskIds === undefined) return null;
  const local = new Set(localHomedTaskIds);
  return new Map(
    Object.keys(tasks).map((taskId) => [taskId, local.has(taskId)]),
  );
}
