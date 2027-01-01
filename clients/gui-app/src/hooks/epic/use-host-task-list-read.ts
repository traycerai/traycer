import { useEffect, useState } from "react";
import { queryOptions, useQuery } from "@tanstack/react-query";
import {
  GET_TASK_CONTEXTS_MAX_IDS,
  type GetTaskContextsResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { TASK_CONTEXT_TITLE_STALE_TIME_MS } from "@/hooks/epic/use-epic-get-task-contexts-query";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import {
  mergedTaskContexts,
  taskListRequestByAnswer,
} from "@/lib/epics/host-task-reads";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { taskListReadKey } from "@/lib/query-keys/host-query-keys";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

const preflight = cloudVerdictPreflight("epic.getTaskContexts");

/**
 * What each failed request asked about, and in which round of asking, by its
 * error: the same tasks are asked again only once the next round begins, so
 * a failure is never retried in a loop.
 */
const askedForFailure = new WeakMap<object, string>();

/**
 * How long a failed read waits before the next round asks again, round by
 * round; every later round waits the last of these.
 */
const RETRY_DELAYS_MS = [5_000, 15_000, 45_000, 60_000] as const;

/**
 * Keep the task list's own latest answer per host and account while
 * changed IDs refetch. Use that host's client and check cloud permission
 * again at dispatch.
 */
export function useHostTaskListRead(
  hostId: string,
  taskIds: ReadonlyArray<string>,
  userId: string | null,
): GetTaskContextsResponse | undefined {
  const client = useHostClientForHostId(hostId);
  const readiness = useReactiveHostReadiness(client);
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const queryKey = taskListReadKey(hostId, userId ?? "");
  const asking = JSON.stringify(taskIds);
  const [retry, setRetry] = useState({ asking, round: 0 });
  const round = retry.asking === asking ? retry.round : 0;
  const askingInRound = `${round}:${asking}`;
  const enabled =
    cloudAuthorized &&
    client !== null &&
    readiness.canExecute &&
    userId !== null &&
    taskIds.length > 0;
  const query = useQuery({
    // Including task IDs in the key could revive an older, still-fresh
    // answer when the list returns to a previous set of IDs.
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    ...queryOptions({
      queryKey,
      queryFn: async ({ signal }) => {
        if (client === null) throw new Error("No client for the host.");
        try {
          preflight();
          const answers = await Promise.all(
            batches(taskIds).map((taskIds) =>
              client.requestWithSignal(
                "epic.getTaskContexts",
                { taskIds: [...taskIds] },
                signal,
              ),
            ),
          );
          const answer = mergedTaskContexts(answers);
          taskListRequestByAnswer.set(answer, asking);
          return answer;
        } catch (error) {
          if (typeof error === "object" && error !== null) {
            askedForFailure.set(error, askingInRound);
          }
          throw error;
        }
      },
      enabled,
      staleTime: TASK_CONTEXT_TITLE_STALE_TIME_MS,
      // Each answer stays its own object: what it was asked hangs on it, and
      // sharing would hand back an older, equal one with an older ask.
      structuralSharing: false,
    }),
  });
  const { data, error, isFetching, refetch } = query;
  // A new request whenever the open tasks differ from what the answer shown
  // was asked about, or, with none shown, whenever there are open tasks;
  // not again in the same round for the very tasks whose request just
  // failed. A title change preserves which tasks the answer covered.
  const shownAsked =
    data === undefined ? undefined : taskListRequestByAnswer.get(data);
  const failedAsked = error === null ? undefined : askedForFailure.get(error);
  const failedInRound = failedAsked === askingInRound;
  const needsAsk =
    enabled && !isFetching && shownAsked !== asking && !failedInRound;
  useEffect(() => {
    if (needsAsk) void refetch();
  }, [needsAsk, refetch]);
  // A failed round opens the next after its delay (`RETRY_DELAYS_MS`). No
  // timer is held while the read cannot be made (no client for the host, or
  // its connection down: a reconnect asks again through `enabled`), once the
  // hook is gone, or once an answer is shown for these tasks.
  const waitsToRetry =
    enabled && !isFetching && failedInRound && shownAsked !== asking;
  useEffect(() => {
    if (!waitsToRetry) return undefined;
    const delay = RETRY_DELAYS_MS[Math.min(round, RETRY_DELAYS_MS.length - 1)];
    const timer = setTimeout(() => {
      setRetry({ asking, round: round + 1 });
    }, delay);
    return () => {
      clearTimeout(timer);
    };
  }, [asking, round, waitsToRetry]);
  return data;
}

function batches(
  taskIds: ReadonlyArray<string>,
): ReadonlyArray<ReadonlyArray<string>> {
  return Array.from(
    { length: Math.ceil(taskIds.length / GET_TASK_CONTEXTS_MAX_IDS) },
    (_value, index) =>
      taskIds.slice(
        index * GET_TASK_CONTEXTS_MAX_IDS,
        (index + 1) * GET_TASK_CONTEXTS_MAX_IDS,
      ),
  );
}
