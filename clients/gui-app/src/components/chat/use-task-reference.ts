import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type {
  GetTaskContextsResponse,
  TaskContextResult,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  cachedLookupTitle,
  isSettledTaskLoss,
  pickWindowTaskTitle,
  resolveTaskReference,
  taskReferenceLookupCacheIdentity,
  verdictOf,
  type TaskReference,
} from "@/components/chat/task-reference-resolution";
import { useTaskRecordRequester } from "@/hooks/epic/use-task-record-requester";
import { useHostQueryWithResponseMap } from "@/hooks/host/use-host-query";
import {
  readEpicTitlesFromCloudTaskCaches,
  subscribeToCloudTaskListCaches,
  subscribeToTaskContextsCaches,
  type CloudEpicTasksCacheScope,
} from "@/lib/cloud-epic-tasks-query/cache";
import { useRegisteredEpicTitles } from "@/lib/epic-selectors";
import type { HostRpcRegistry } from "@/lib/host";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  clearTaskLoss,
  currentTaskLossSequence,
  recordTaskLoss,
  taskLossFor,
  useTaskLossRegister,
  type TaskLoss,
} from "@/stores/epics/task-loss-register-store";

/**
 * The id as a task's: see {@link TaskReference}.
 *
 * What the window has learned about losing the task comes first: a deletion
 * or an answer that it is out of reach settles it as no task, whatever title is
 * still held anywhere. Then what the window holds: a mounted task's live
 * title, the cached task lists, and any cached title lookup (the tab strip's,
 * over the open tabs). Only an id none of them names is looked up, under the
 * chip's own key, which lives for the session; the lookup stops once its
 * answer settles the task, and asks again when the person may have lost it.
 */
export function useTaskReference(
  taskId: string,
  hostClient: HostClient<HostRpcRegistry>,
): TaskReference {
  const taskIds = useMemo(() => [taskId], [taskId]);
  const [liveTitle] = useRegisteredEpicTitles(taskIds);
  const queryClient = useQueryClient();
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  // The window's client names no host on Traycer cloud, which holds the task
  // record itself.
  const lookupClient = useTaskRecordRequester(hostClient);
  const hostId = useRequesterHostId(lookupClient);
  const loss = useTaskLossRegister((state) =>
    taskLossFor(state, userId, hostId, taskId),
  );
  const scope = useMemo<CloudEpicTasksCacheScope | null>(
    () => (userId === null ? null : { hostId: null, userId }),
    [userId],
  );
  const subscribeToLists = useCallback(
    (onStoreChange: () => void) =>
      scope === null
        ? () => undefined
        : subscribeToCloudTaskListCaches(queryClient, scope, onStoreChange),
    [queryClient, scope],
  );
  const listTitle = useSyncExternalStore(subscribeToLists, () =>
    scope === null
      ? null
      : (readEpicTitlesFromCloudTaskCaches(queryClient, scope, taskIds)[
          taskId
        ] ?? null),
  );
  const subscribeToLookups = useCallback(
    (onStoreChange: () => void) =>
      scope === null
        ? () => undefined
        : subscribeToTaskContextsCaches(queryClient, scope, onStoreChange),
    [queryClient, scope],
  );
  const lookupTitle = useSyncExternalStore(subscribeToLookups, () =>
    scope === null ? null : cachedLookupTitle(queryClient, scope, taskId),
  );
  const windowTitle = pickWindowTaskTitle(liveTitle, listTitle, lookupTitle);
  const settledLoss = isSettledTaskLoss(loss);
  const recheck = loss?.loss === "recheck";
  const params = useMemo(() => ({ taskIds: [taskId] }), [taskId]);
  // Disabled, the query still reads its own cached answer, which is how a
  // lookup the chip started is kept once the window names the task.
  const ownLookup = useHostQueryWithResponseMap<
    HostRpcRegistry,
    "epic.getTaskContexts",
    GetTaskContextsResponse,
    number
  >({
    client: lookupClient,
    method: "epic.getTaskContexts",
    params,
    cacheKeyIdentity: taskReferenceLookupCacheIdentity(userId),
    preflight: cloudVerdictPreflight("epic.getTaskContexts"),
    captureRequestContext: currentTaskLossSequence,
    mapResponse: ({ response, requestContext }) =>
      userId === null || requestContext === undefined
        ? response
        : admitOwnAnswer(response, {
            userId,
            hostId,
            taskId,
            sentAt: requestContext,
          }),
    options: {
      // A settled answer is kept, not re-read on every reconnect: only one
      // that settles nothing, or a possible loss, asks again.
      enabled: (query) =>
        cloudAuthorized &&
        userId !== null &&
        !settledLoss &&
        (recheck ||
          (verdictOf(query.state.data?.tasks[taskId]) === null &&
            windowTitle === null)),
      staleTime: (query) =>
        verdictOf(query.state.data?.tasks[taskId]) === null ? 0 : Infinity,
      gcTime: Infinity,
    },
  });
  return resolveTaskReference({
    settledLoss,
    liveTitle,
    windowTitle,
    ownLookupAnswer: ownLookup.data?.tasks[taskId],
  });
}

/**
 * The chip's own answer as it may be cached. Nothing makes a deleted task
 * reachable again, and an answer to a read sent before the window learned the
 * task was out of reach, or may have been lost, is not admitted for it, so
 * it settles nothing and is read again; a settling answer is recorded, and
 * one finding the task forgets what was learned before the read was sent.
 */
function admitOwnAnswer(
  response: GetTaskContextsResponse,
  read: {
    readonly userId: string;
    readonly hostId: string | null;
    readonly taskId: string;
    readonly sentAt: number;
  },
): GetTaskContextsResponse {
  const { userId, hostId, taskId, sentAt } = read;
  const loss = taskLossFor(
    useTaskLossRegister.getState(),
    userId,
    hostId,
    taskId,
  );
  if (
    loss !== null &&
    (loss.loss === "gone" || (loss.loss === "denied" && loss.sequence > sentAt))
  ) {
    return {
      ...response,
      tasks: { ...response.tasks, [taskId]: answerFor(loss.loss) },
    };
  }
  const verdict = verdictOf(response.tasks[taskId]);
  if (verdict === null) return response;
  if (loss?.loss === "recheck" && loss.sequence > sentAt) {
    return {
      ...response,
      tasks: Object.fromEntries(
        Object.entries(response.tasks).filter(([id]) => id !== taskId),
      ),
    };
  }
  if (verdict.kind === "found") {
    clearTaskLoss(userId, hostId, taskId, sentAt);
  } else {
    recordTaskLoss({ hostId, userId }, [taskId], verdict.kind);
  }
  return response;
}

function answerFor(loss: Exclude<TaskLoss, "recheck">): TaskContextResult {
  return loss === "gone"
    ? { status: "confirmed-absent" }
    : { status: "unknown", reason: "denied" };
}
