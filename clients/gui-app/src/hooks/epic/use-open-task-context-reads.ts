import {
  currentTaskLossSequence,
  taskLossFor,
  useTaskLossRegister,
} from "@/stores/epics/task-loss-register-store";
import { useMemo } from "react";
import {
  pinContextReading,
  retainPinReading,
} from "@/lib/epics/open-task-pin-reading";
import { withHostQueryErrorBoundary } from "@/lib/query/host-query-error-boundary";
import {
  CancelledError,
  replaceEqualDeep,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  GET_TASK_CONTEXTS_MAX_IDS,
  isFoundTaskContext,
  type TaskContextResolution,
  type TaskContextUnknownReason,
  type GetTaskContextsResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import type { HostRpcRegistry } from "@/lib/host";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import {
  useHostQueries,
  type HostRequestSpec,
} from "@/hooks/host/use-host-queries";
import { OPEN_TASK_READ_TAG } from "@/lib/query-keys/host-query-keys";
import { copyTaskContextSource } from "@traycer-clients/shared/host-transport/task-context-source";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

const method = "epic.getTaskContexts";
const preflight = cloudVerdictPreflight(method);

type Requester = HostRequester<HostRpcRegistry>;

export function useOpenTaskContextReads<T>(
  {
    client,
    hostId,
    userId,
  }: {
    readonly client: Requester | null;
    readonly hostId: string | null;
    readonly userId: string | null;
  },
  taskIds: readonly string[],
  staleTime: number,
  combine: (reads: ReadonlyArray<UseQueryResult<GetTaskContextsResponse>>) => T,
) {
  const readiness = useReactiveHostReadiness(client);
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const ready =
    client !== null &&
    hostId !== null &&
    userId !== null &&
    cloudAuthorized &&
    readiness.canExecute &&
    readiness.hostId === hostId &&
    readiness.requestContextUserId === userId;
  const policy = useQueryClient().getDefaultOptions().queries?.retry;
  const retry = typeof policy === "function" ? policy : null;
  const requests = useMemo<HostRequestSpec<HostRpcRegistry, typeof method>[]>(
    () =>
      taskIds.map((taskId) => ({
        method,
        params: { taskIds: [taskId] },
        batch: {
          hostId,
          tag: OPEN_TASK_READ_TAG,
          dispatch: (requester, signal) => {
            if (hostId === null || userId === null) {
              throw new Error("No host or account for the task context read.");
            }
            return requestOpenTaskContext(
              requester,
              { hostId, userId, retry },
              taskId,
              signal,
            );
          },
        },
      })),
    [hostId, userId, taskIds, retry],
  );
  const result = useHostQueries<HostRpcRegistry, typeof method, T>({
    client,
    cacheKeyIdentity: userId ?? "",
    requests,
    options: {
      enabled: ready,
      // Check age at TanStack's normal decision points, including mount
      // and re-enable. Neither reader consumes isStale, so an idle tab
      // needs no timer just to update that field five minutes later.
      staleTime: (query) =>
        ready && query.isStaleByTime(staleTime) ? 0 : Infinity,
      notifyOnChangeProps: [
        "data",
        "status",
        "isFetching",
        "isError",
        "errorUpdatedAt",
        "dataUpdatedAt",
      ],
      ...(retry === null ? {} : { retry: false }),
      structuralSharing: shareTaskAnswer,
    },
    combine,
  });
  return { result, ready };
}

interface Scope {
  readonly hostId: string;
  readonly userId: string;
  readonly retry: ((failureCount: number, error: Error) => boolean) | null;
}

type Read = {
  readonly taskId: string;
  readonly signal: AbortSignal;
  readonly resolve: (data: GetTaskContextsResponse) => void;
  readonly reject: (error: unknown) => void;
};

// Only requests waiting for this microtask live here. TanStack owns the
// answers, cancellation and per-task freshness.
const pending = new WeakMap<Requester, Map<string, Read[]>>();

function requestOpenTaskContext(
  client: Requester,
  scope: Scope,
  taskId: string,
  signal: AbortSignal,
): Promise<GetTaskContextsResponse> {
  let byScope = pending.get(client);
  if (byScope === undefined) {
    byScope = new Map();
    pending.set(client, byScope);
  }
  const key = JSON.stringify([scope.hostId, scope.userId]);
  const { promise, resolve, reject } =
    Promise.withResolvers<GetTaskContextsResponse>();
  const read = { taskId, signal, resolve, reject };
  const sameScope = byScope.get(key);
  if (sameScope !== undefined) {
    sameScope.push(read);
    return promise;
  }
  const queued: Read[] = [read];
  byScope.set(key, queued);
  queueMicrotask(() => {
    byScope.delete(key);
    const live = queued.filter((read) => {
      if (!read.signal.aborted) return true;
      read.reject(read.signal.reason);
      return false;
    });
    for (const reads of chunkOpenTaskReads(live)) {
      void dispatch(client, scope, reads);
    }
  });
  return promise;
}

async function dispatch(
  client: Requester,
  scope: Scope,
  reads: readonly Read[],
): Promise<void> {
  const batch = new AbortController();
  const abortIfUnused = () => {
    if (reads.every((read) => read.signal.aborted)) batch.abort();
  };
  for (const read of reads)
    read.signal.addEventListener("abort", abortIfUnused);
  try {
    let sentAt = 0;
    const ask = () =>
      withHostQueryErrorBoundary(method, () => {
        preflight();
        sentAt = currentTaskLossSequence();
        if (
          client.getActiveHostId() !== scope.hostId ||
          client.getRequestContextUserId() !== scope.userId
        ) {
          throw new HostRpcError({
            code: "RPC_ERROR",
            message:
              "The host or account changed before the task context read.",
            requestId: "client-pre-flight",
            method,
            fatalDetails: null,
          });
        }
        return client.requestWithSignal(
          method,
          {
            taskIds: reads
              .filter((read) => !read.signal.aborted)
              .map((read) => read.taskId),
          },
          batch.signal,
        );
      });
    let response: GetTaskContextsResponse;
    try {
      response = await ask();
    } catch (error) {
      // The app allows one retry of an eligible failure. A timer per
      // Query would split this one wire call into up to fifty retries.
      if (
        error instanceof CancelledError ||
        !(error instanceof Error) ||
        !scope.retry?.(0, error)
      )
        throw error;
      await waitForBatchRetry(batch.signal);
      batch.signal.throwIfAborted();
      response = await ask();
    }
    for (const read of reads) {
      if (read.signal.aborted) read.reject(read.signal.reason);
      else read.resolve(taskAnswer(response, read.taskId, scope, sentAt));
    }
  } catch (error) {
    for (const read of reads) read.reject(error);
  } finally {
    for (const read of reads)
      read.signal.removeEventListener("abort", abortIfUnused);
  }
}

function waitForBatchRetry(signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve) => {
    const timer = window.setTimeout(finish, 1_000);
    function finish() {
      window.clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    }
    signal.addEventListener("abort", finish, { once: true });
  });
}

function taskAnswer(
  response: GetTaskContextsResponse,
  taskId: string,
  scope: Scope,
  sentAt: number,
): GetTaskContextsResponse {
  // A chip can learn a denial or deletion without cancelling this request.
  // An earlier found row cannot undo a later scoped loss.
  const loss = taskLossFor(
    useTaskLossRegister.getState(),
    scope.userId,
    scope.hostId,
    taskId,
  );
  if (loss?.loss === "gone")
    return { tasks: { [taskId]: { status: "confirmed-absent" } } };
  if (loss !== null && loss.sequence > sentAt) {
    return loss.loss === "denied"
      ? { tasks: { [taskId]: { status: "unknown", reason: "denied" } } }
      : { tasks: {} };
  }
  const recentAt = response.recentAtByTaskId?.[taskId];
  const kind = response.taskKindByTaskId?.[taskId];
  const answer = {
    tasks: Object.hasOwn(response.tasks, taskId)
      ? { [taskId]: response.tasks[taskId] }
      : {},
    ...(response.localHomedTaskIds === undefined
      ? {}
      : {
          localHomedTaskIds: response.localHomedTaskIds.includes(taskId)
            ? [taskId]
            : [],
        }),
    ...(recentAt === undefined
      ? {}
      : { recentAtByTaskId: { [taskId]: recentAt } }),
    ...(kind === undefined ? {} : { taskKindByTaskId: { [taskId]: kind } }),
  };
  copyTaskContextSource(response, answer);
  return answer;
}

/**
 * `unknown` reasons that are an ANSWER about access rather than a failure to
 * answer: the account lost the task, or was never shown it. Keeping an earlier
 * `found` over one of these would leave a live Pin control on a task the
 * account can no longer write, so they replace it like `confirmed-absent`.
 */
const ACCESS_ANSWER_REASONS: ReadonlySet<TaskContextUnknownReason> =
  new Set<TaskContextUnknownReason>(["denied", "not-found-or-not-permitted"]);

/** A transient lookup failure does not withdraw an already-read pin. */
export function keepAnsweredOverTransientUnknown(
  previous: unknown,
  incoming: unknown,
): unknown {
  if (!isTaskContextsResponse(previous) || !isTaskContextsResponse(incoming)) {
    return incoming;
  }
  let tasks: Record<string, TaskContextResolution> | null = null;
  for (const [taskId, resolution] of Object.entries(incoming.tasks)) {
    // Typed as possibly absent: a record index is, whatever the record's type
    // says, and `isFoundTaskContext` takes the absence.
    const earlier: TaskContextResolution | undefined = previous.tasks[taskId];
    if (
      resolution.status !== "unknown" ||
      ACCESS_ANSWER_REASONS.has(resolution.reason) ||
      !isFoundTaskContext(earlier)
    ) {
      continue;
    }
    tasks ??= { ...incoming.tasks };
    tasks[taskId] = earlier;
  }
  return tasks === null ? incoming : { ...incoming, tasks };
}

function isTaskContextsResponse(
  value: unknown,
): value is GetTaskContextsResponse {
  return (
    value !== null &&
    typeof value === "object" &&
    "tasks" in value &&
    value.tasks !== null &&
    typeof value.tasks === "object"
  );
}

function shareTaskAnswer(previous: unknown, incoming: unknown): unknown {
  // A write to a retained pin is already projected. Its raw list response
  // is intentionally equal, but this change must still reach pin observers.
  if (
    isTaskContextsResponse(incoming) &&
    pinContextReading(incoming) !== incoming
  )
    return incoming;
  const shared = replaceEqualDeep(previous, incoming);
  if (isTaskContextsResponse(shared) && isTaskContextsResponse(incoming)) {
    copyTaskContextSource(incoming, shared);
    const previousPin = isTaskContextsResponse(previous)
      ? pinContextReading(previous)
      : previous;
    const read = keepAnsweredOverTransientUnknown(previousPin, shared);
    if (read !== shared && isTaskContextsResponse(read))
      retainPinReading(shared, read);
  }
  return shared;
}

export function chunkOpenTaskReads<T>(
  ids: readonly T[],
): ReadonlyArray<ReadonlyArray<T>> {
  return Array.from(
    { length: Math.ceil(ids.length / GET_TASK_CONTEXTS_MAX_IDS) },
    (_value, index) =>
      ids.slice(
        index * GET_TASK_CONTEXTS_MAX_IDS,
        (index + 1) * GET_TASK_CONTEXTS_MAX_IDS,
      ),
  );
}
