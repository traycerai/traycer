import {
  replaceEqualDeep,
  useQueries,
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
import { stampHostRpcMethod } from "@/lib/host-rpc-policy/host-method-policy-table";
import { queryKeys } from "@/lib/query-keys";
import { withHostQueryErrorBoundary } from "@/lib/query/host-query-error-boundary";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

const method = "epic.getTaskContexts";
const preflight = cloudVerdictPreflight(method);

export function openTaskContextReadKey(
  hostId: string | null,
  userId: string,
  taskId: string,
) {
  // Presentation reads can share with each other. The destructive tab
  // existence check must obtain its own fresh verdict.
  return [
    ...queryKeys.hostEpicTaskContexts(hostId, userId, [taskId]),
    "open-task-read",
  ] as const;
}

type Requester = HostRequester<HostRpcRegistry>;

export function useOpenTaskContextReads<T>(
  client: Requester | null,
  hostId: string | null,
  userId: string | null,
  taskIds: readonly string[],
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
  const result = useQueries({
    queries: taskIds.map((taskId) => ({
      queryKey: openTaskContextReadKey(hostId, userId ?? "", taskId),
      queryFn: ({ signal }: { readonly signal: AbortSignal }) =>
        withHostQueryErrorBoundary(method, () => {
          if (client === null || hostId === null || userId === null) {
            throw new Error("No host or account for the task context read.");
          }
          return requestOpenTaskContext(client, hostId, userId, taskId, signal);
        }),
      enabled: ready,
      staleTime: Infinity,
      structuralSharing: shareTaskAnswer,
      meta: stampHostRpcMethod(undefined, method),
    })),
    combine,
  });
  return { result, ready };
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
  hostId: string,
  userId: string,
  taskId: string,
  signal: AbortSignal,
): Promise<GetTaskContextsResponse> {
  let byScope = pending.get(client);
  if (byScope === undefined) {
    byScope = new Map();
    pending.set(client, byScope);
  }
  const scope = JSON.stringify([hostId, userId]);
  const { promise, resolve, reject } =
    Promise.withResolvers<GetTaskContextsResponse>();
  const read = { taskId, signal, resolve, reject };
  const sameScope = byScope.get(scope);
  if (sameScope !== undefined) {
    sameScope.push(read);
    return promise;
  }
  const queued: Read[] = [read];
  byScope.set(scope, queued);
  queueMicrotask(() => {
    byScope.delete(scope);
    const live = queued.filter((read) => {
      if (!read.signal.aborted) return true;
      read.reject(read.signal.reason);
      return false;
    });
    for (const reads of chunkOpenTaskReads(live)) {
      void dispatch(client, hostId, userId, reads);
    }
  });
  return promise;
}

async function dispatch(
  client: Requester,
  hostId: string,
  userId: string,
  reads: readonly Read[],
): Promise<void> {
  const batch = new AbortController();
  const abortIfUnused = () => {
    if (reads.every((read) => read.signal.aborted)) batch.abort();
  };
  for (const read of reads)
    read.signal.addEventListener("abort", abortIfUnused);
  try {
    preflight();
    if (
      client.getActiveHostId() !== hostId ||
      client.getRequestContextUserId() !== userId
    ) {
      throw new HostRpcError({
        code: "RPC_ERROR",
        message: "The host or account changed before the task context read.",
        requestId: "client-pre-flight",
        method,
        fatalDetails: null,
      });
    }
    const response = await client.requestWithSignal(
      method,
      {
        taskIds: reads.map((read) => read.taskId),
      },
      batch.signal,
    );
    for (const read of reads) {
      if (read.signal.aborted) read.reject(read.signal.reason);
      else read.resolve(taskAnswer(response, read.taskId));
    }
  } catch (error) {
    for (const read of reads) read.reject(error);
  } finally {
    for (const read of reads)
      read.signal.removeEventListener("abort", abortIfUnused);
  }
}

function taskAnswer(
  response: GetTaskContextsResponse,
  taskId: string,
): GetTaskContextsResponse {
  const recentAt = response.recentAtByTaskId?.[taskId];
  const kind = response.taskKindByTaskId?.[taskId];
  return {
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

// The list needs the raw latest answer. Pin controls can retain their prior
// reading across a transient failure. The projection follows the lifetime of
// the shared query data.
const pinReadings = new WeakMap<
  GetTaskContextsResponse,
  GetTaskContextsResponse
>();

export function pinContextReading(data: GetTaskContextsResponse | undefined) {
  return data === undefined ? undefined : (pinReadings.get(data) ?? data);
}

function shareTaskAnswer(previous: unknown, incoming: unknown): unknown {
  const shared = replaceEqualDeep(previous, incoming);
  if (isTaskContextsResponse(shared)) {
    const previousPin = isTaskContextsResponse(previous)
      ? pinContextReading(previous)
      : previous;
    const read = keepAnsweredOverTransientUnknown(previousPin, shared);
    if (read !== shared && isTaskContextsResponse(read))
      pinReadings.set(shared, read);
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
