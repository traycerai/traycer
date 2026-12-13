import {
  foundForTask,
  isTaskContextsResponse,
} from "@/lib/epics/host-task-reads";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import { waitForTaskRetry } from "@/lib/epics/open-task-read-backoff";
import {
  currentTaskLossSequence,
  type TaskLoss,
  taskLossFor,
  useTaskLossRegister,
} from "@/stores/epics/task-loss-register-store";
import { useMemo } from "react";
import {
  pinContextReading,
  committedPinForRefresh,
  noteAnsweredLoss,
  unansweredLoss,
  carriesAnsweredLoss,
  copyAnsweredLoss,
  retainPinReading,
} from "@/lib/epics/open-task-pin-reading";
import { withHostQueryErrorBoundary } from "@/lib/query/host-query-error-boundary";
import {
  CancelledError,
  hashKey,
  replaceEqualDeep,
  useQueryClient,
  type UseQueryResult,
  type QueryFunctionContext,
  type QueryClient,
} from "@tanstack/react-query";
import type {
  HostClient,
  HostRequester,
} from "@traycer-clients/shared/host-client/host-client";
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
import {
  OPEN_TASK_READ_TAG,
  openTaskContextReadKey,
} from "@/lib/query-keys/host-query-keys";
import { copyTaskContextSource } from "@traycer-clients/shared/host-transport/task-context-source";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

const method = "epic.getTaskContexts";
const preflight = cloudVerdictPreflight(method);

type Requester = HostRequester<HostRpcRegistry> &
  Partial<Pick<HostClient<HostRpcRegistry>, "getAuthorityRegistry">>;

export type OpenTaskReadResult = Pick<
  UseQueryResult<GetTaskContextsResponse>,
  | "data"
  | "status"
  | "isFetching"
  | "isError"
  | "error"
  | "errorUpdatedAt"
  | "dataUpdatedAt"
>;

interface TaskReadScope {
  readonly client: Requester | null;
  readonly hostId: string | null;
  readonly userId: string | null;
}

export function useOpenTaskContextReads<T>(
  { client, hostId, userId }: TaskReadScope,
  taskIds: readonly string[],
  staleTime: number,
  combine: (reads: ReadonlyArray<OpenTaskReadResult>) => T,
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
          dispatch: (requester, context) => {
            if (hostId === null || userId === null) {
              throw new Error("No host or account for the task context read.");
            }
            return requestOpenTaskContext(
              requester,
              { hostId, userId, retry },
              taskId,
              context,
            );
          },
        },
      })),
    [hostId, userId, taskIds, retry],
  );
  // One subscription per reader. A chip can withdraw access after the
  // request resolves, including between projection and cache publication.
  // Apply its verdict before either the raw list or the retained pin is read.
  const losses = useTaskLossRegister((state) =>
    userId === null ? undefined : state.byUserId[userId],
  );
  const combineVisible = useMemo(() => {
    if (userId === null || losses === undefined) return combine;
    const state = { byUserId: { [userId]: losses } };
    return (reads: readonly OpenTaskReadResult[]) =>
      combine(
        reads.map((read, index) => {
          const taskId = taskIds[index];
          if (read.data === undefined || !Object.hasOwn(losses, taskId))
            return read;
          const loss = unansweredLoss(
            read.data,
            taskLossFor(state, userId, hostId, taskId),
          );
          if (loss === null) return read;
          return {
            ...read,
            data: withdrawnAnswer(read.data, taskId, loss.loss),
          };
        }),
      );
  }, [combine, hostId, losses, taskIds, userId]);
  const reads = useHostQueries<HostRpcRegistry, typeof method>({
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
        "error",
        "errorUpdatedAt",
        "dataUpdatedAt",
      ],
      ...(retry === null ? {} : { retry: false }),
      structuralSharing: shareTaskAnswer,
    },
  });
  // QueriesObserver runs its combine synchronously on each individual
  // publication. Project the batch once in React instead. Keep the result
  // stable on a parent render when none of the observed fields changed.
  const visible = useStableValue(reads, sameReadings);
  const result = useMemo(
    () => combineVisible(visible),
    [combineVisible, visible],
  );
  return { result, ready };
}

function sameReadings(
  held: readonly OpenTaskReadResult[],
  reads: readonly OpenTaskReadResult[],
) {
  return (
    held.length === reads.length &&
    reads.every((read, i) => {
      const old = held[i];
      return (
        old.data === read.data &&
        old.status === read.status &&
        old.isFetching === read.isFetching &&
        old.isError === read.isError &&
        old.error === read.error &&
        old.errorUpdatedAt === read.errorUpdatedAt &&
        old.dataUpdatedAt === read.dataUpdatedAt
      );
    })
  );
}

// One rejection fans out to many Queries. Their errorUpdatedAt values
// can cross clock ticks, but the request has a single retry deadline.
export class TaskContextBatchError extends HostRpcError {
  readonly failedAtMs = Date.now();

  constructor(error: HostRpcError) {
    super(error);
    this.cause = error;
  }
}

interface Scope {
  readonly hostId: string;
  readonly userId: string;
  readonly retry: ((failureCount: number, error: Error) => boolean) | null;
}

type Read = {
  readonly lossSequence: number;
  readonly client: Requester;
  readonly taskId: string;
  readonly context: QueryFunctionContext;
  readonly resolve: (data: GetTaskContextsResponse) => void;
  readonly reject: (error: unknown) => void;
};

// Only requests waiting for this microtask live here. TanStack owns the
// answers, cancellation and per-task freshness.
// The window and an explicitly named requester can be different routing
// views of one client. Only views sharing its authority can share the RPC.
const pending = new WeakMap<object, Map<string, Read[]>>();

// Opening a menu can start a Pin retry just before Labels mounts. The
// Labels query can join that live fetch without adopting the strip's cache
// lifetime or its retained pin. No entry survives the request.
const activeReads = new WeakMap<readonly unknown[], Read>();

function authorityOf(client: Requester) {
  return client.getAuthorityRegistry?.() ?? client;
}

export function activeLabelsRequest(
  queryClient: QueryClient,
  { client, hostId, userId }: TaskReadScope,
  taskId: string,
): Promise<unknown> | undefined {
  if (client === null || hostId === null || userId === null) return undefined;
  const key = openTaskContextReadKey(hostId, userId, taskId);
  const query = queryClient.getQueryCache().get(hashKey(key));
  const read = query && activeReads.get(query.queryKey);
  const live = query?.promise;
  const loss = taskLossFor(
    useTaskLossRegister.getState(),
    userId,
    hostId,
    taskId,
  );
  if (
    read !== undefined &&
    live !== undefined &&
    !read.context.signal.aborted &&
    (loss === null || loss.sequence <= read.lossSequence) &&
    authorityOf(read.client) === authorityOf(client)
  ) {
    return live;
  }
  return undefined;
}

export function labelsLookup(
  hostId: string,
  userId: string,
  taskId: string,
): NonNullable<HostRequestSpec<HostRpcRegistry, typeof method>["batch"]> {
  return {
    hostId,
    tag: null,
    dispatch: async (client, context) => {
      const stillAddressed = () =>
        client.getActiveHostId() === hostId &&
        client.getRequestContextUserId() === userId;
      if (!stillAddressed()) throw new CancelledError({ revert: true });
      const current = () =>
        activeLabelsRequest(context.client, { client, hostId, userId }, taskId);
      let live = current();
      while (live !== undefined) {
        try {
          const result = await live;
          if (isTaskContextsResponse(result)) return result;
          break;
        } catch (error) {
          if (!(error instanceof CancelledError)) throw error;
        }
        // A recovery or field update may have replaced the joined read.
        // Follow only a new request from the same authority. If the strip
        // actually left, Labels still needs its own answer.
        context.signal.throwIfAborted();
        preflight();
        if (!stillAddressed()) throw new CancelledError({ revert: true });
        const next = current();
        if (next === live) break;
        live = next;
      }
      return client.requestWithSignal(
        method,
        { taskIds: [taskId] },
        context.signal,
      );
    },
  };
}

function requestOpenTaskContext(
  client: Requester,
  scope: Scope,
  taskId: string,
  context: QueryFunctionContext,
): Promise<GetTaskContextsResponse> {
  const authority = authorityOf(client);
  let byScope = pending.get(authority);
  if (byScope === undefined) {
    byScope = new Map();
    pending.set(authority, byScope);
  }
  const key = JSON.stringify([scope.hostId, scope.userId]);
  const { promise, resolve, reject } =
    Promise.withResolvers<GetTaskContextsResponse>();
  const read: Read = {
    lossSequence: currentTaskLossSequence(),
    client,
    taskId,
    context,
    resolve,
    reject,
  };
  activeReads.set(context.queryKey, read);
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
      if (!read.context.signal.aborted) return true;
      if (activeReads.get(read.context.queryKey) === read)
        activeReads.delete(read.context.queryKey);
      read.reject(read.context.signal.reason);
      return false;
    });
    for (const reads of chunkOpenTaskReads(live)) {
      void dispatch(scope, reads);
    }
  });
  return promise;
}

async function dispatch(scope: Scope, reads: readonly Read[]): Promise<void> {
  const batch = new AbortController();
  const abortIfUnused = () => {
    if (reads.every((read) => read.context.signal.aborted)) batch.abort();
  };
  for (const read of reads)
    read.context.signal.addEventListener("abort", abortIfUnused);
  try {
    let sentAt = 0;
    const ask = () =>
      withHostQueryErrorBoundary(method, () => {
        preflight();
        sentAt = currentTaskLossSequence();
        const live = reads.filter((read) => !read.context.signal.aborted);
        const client = live.at(0)?.client;
        if (
          client === undefined ||
          live.some(
            (read) =>
              read.client.getActiveHostId() !== scope.hostId ||
              read.client.getRequestContextUserId() !== scope.userId,
          )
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
            taskIds: live.map((read) => read.taskId),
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
      await waitForTaskRetry(
        reads.map((read) => read.context),
        batch.signal,
      );
      batch.signal.throwIfAborted();
      response = await ask();
    }
    for (const read of reads) {
      if (read.context.signal.aborted) read.reject(read.context.signal.reason);
      else read.resolve(taskAnswer(response, read, scope, sentAt));
    }
  } catch (error) {
    if (error instanceof CancelledError) {
      // A rejected queryFn alone does not revert a Query. Cancel the live
      // attempts together, leaving a first read pending and idle.
      const live = reads.filter((read) => !read.context.signal.aborted);
      const keys = new Set(live.map((read) => read.context.queryKey));
      const clients = new Set(live.map((read) => read.context.client));
      for (const queryClient of clients) {
        void queryClient.cancelQueries(
          { predicate: (query) => keys.has(query.queryKey) },
          { revert: true },
        );
      }
    }
    const failure =
      error instanceof HostRpcError ? new TaskContextBatchError(error) : error;
    for (const read of reads) read.reject(failure);
  } finally {
    for (const read of reads) {
      if (activeReads.get(read.context.queryKey) === read)
        activeReads.delete(read.context.queryKey);
      read.context.signal.removeEventListener("abort", abortIfUnused);
    }
  }
}

function withdrawnAnswer(
  response: GetTaskContextsResponse,
  taskId: string,
  loss: "gone" | "denied" | "recheck",
): GetTaskContextsResponse {
  // A lost task has no local home. Preserve marker support so the list can
  // still distinguish cloud and local homes for the other tasks.
  const tasks: GetTaskContextsResponse["tasks"] = {};
  if (loss === "gone") tasks[taskId] = { status: "confirmed-absent" };
  if (loss === "denied")
    tasks[taskId] = { status: "unknown", reason: "denied" };
  return {
    tasks,
    ...(response.localHomedTaskIds === undefined
      ? {}
      : { localHomedTaskIds: [] }),
  };
}

function withCommittedPin(
  row: GetTaskContextsResponse["tasks"][string],
  committedPin: boolean | undefined,
) {
  if (
    committedPin === undefined ||
    !isFoundTaskContext(row) ||
    row.task.pinned === committedPin
  )
    return row;
  return { ...row, task: { ...row.task, pinned: committedPin } };
}

function taskAnswer(
  response: GetTaskContextsResponse,
  read: Read,
  scope: Scope,
  sentAt: number,
): GetTaskContextsResponse {
  const { taskId } = read;
  // A chip can learn a denial or deletion without cancelling this request.
  // An earlier found row cannot undo a later scoped loss.
  const loss = taskLossFor(
    useTaskLossRegister.getState(),
    scope.userId,
    scope.hostId,
    taskId,
  );
  if (loss !== null && (loss.loss === "gone" || loss.sequence > sentAt)) {
    return withdrawnAnswer(response, taskId, loss.loss);
  }
  // Do not project another task's row or any home, kind or activity
  // evidence alongside it. Treat an incomplete found arm as unanswered.
  const row = response.tasks[taskId];
  if (isFoundTaskContext(row) && !foundForTask(row, taskId)) {
    return { tasks: {} };
  }
  const recentAt = response.recentAtByTaskId?.[taskId];
  const kind = response.taskKindByTaskId?.[taskId];
  const answer: GetTaskContextsResponse = {
    tasks: Object.hasOwn(response.tasks, taskId)
      ? {
          [taskId]: withCommittedPin(
            row,
            committedPinForRefresh(read.context.queryKey),
          ),
        }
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
  if (loss !== null && answersLoss(loss.loss, taskId, answer.tasks[taskId])) {
    noteAnsweredLoss(answer, loss);
  }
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

export function isTransientTaskAnswer(
  row: TaskContextResolution | undefined,
): boolean {
  return row?.status === "unknown" && !ACCESS_ANSWER_REASONS.has(row.reason);
}

function answersLoss(
  loss: TaskLoss,
  taskId: string,
  row: TaskContextResolution | undefined,
): boolean {
  if (isFoundTaskContext(row)) return foundForTask(row, taskId);
  // A fresh negative settles a recheck and carries its own home evidence.
  // A missing row or transport failure cannot settle it.
  return (
    loss === "recheck" &&
    (row?.status === "confirmed-absent" ||
      (row?.status === "unknown" && ACCESS_ANSWER_REASONS.has(row.reason)))
  );
}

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
    if (!isTransientTaskAnswer(resolution) || !isFoundTaskContext(earlier)) {
      continue;
    }
    tasks ??= { ...incoming.tasks };
    tasks[taskId] = earlier;
  }
  return tasks === null ? incoming : { ...incoming, tasks };
}

function shareTaskAnswer(previous: unknown, incoming: unknown): unknown {
  // A write to a retained pin is already projected. Its raw list response
  // is intentionally equal, but this change must still reach pin observers.
  // A re-grant can also have the same bytes as a withdrawn reading.
  if (
    isTaskContextsResponse(incoming) &&
    (pinContextReading(incoming) !== incoming || carriesAnsweredLoss(incoming))
  )
    return incoming;
  const shared = replaceEqualDeep(previous, incoming);
  if (isTaskContextsResponse(shared) && isTaskContextsResponse(incoming)) {
    copyTaskContextSource(incoming, shared);
    const previousPin = isTaskContextsResponse(previous)
      ? pinContextReading(previous)
      : previous;
    const read = keepAnsweredOverTransientUnknown(previousPin, shared);
    if (read !== shared && isTaskContextsResponse(read)) {
      retainPinReading(shared, read);
      // This retained pin is evidence for exactly the same earlier loss.
      // A newer loss, including a deletion, still withdraws it.
      copyAnsweredLoss(previous, shared);
    }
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
