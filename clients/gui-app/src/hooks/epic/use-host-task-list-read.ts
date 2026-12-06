import { useEffect, useState } from "react";
import { queryOptions, useQuery } from "@tanstack/react-query";
import {
  GET_TASK_CONTEXTS_MAX_IDS,
  type GetTaskContextsResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { TASK_CONTEXT_TITLE_STALE_TIME_MS } from "@/hooks/epic/use-epic-get-task-contexts-query";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { mergedTaskContexts } from "@/lib/epics/host-task-reads";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { taskListReadKey } from "@/lib/query-keys/host-query-keys";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

const preflight = cloudVerdictPreflight("epic.getTaskContexts");

/**
 * What each answer was asked about, held by the answer itself and written
 * only as it comes back: a request cancelled or failed records nothing, and
 * the answer shown stands for exactly the tasks it was asked about, an id
 * the host left undecided included.
 */
const askedForAnswer = new WeakMap<GetTaskContextsResponse, string>();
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
 * The task list's one read of host `hostId`'s open tasks `taskIds`, for
 * `userId`: its own latest answer and nothing else. One entry per host and
 * account (`taskListReadKey`), so when the tasks it asks about change it asks
 * again and keeps showing its previous answer meanwhile, and no answer from
 * another read of the cache can stand in for it. Through that host's own
 * client, with today's cloud admission and dispatch-time verdict.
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
  // The round of asking for these tasks: a new set of tasks starts at 0.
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
    // The tasks asked about are deliberately absent from the key: one entry
    // per host and account is what keeps this read's answer its own latest
    // (an entry per list of ids would hand back an older answer, still fresh,
    // for a list asked before). A change of tasks asks again (below). The
    // client is the host's in the key already.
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
          askedForAnswer.set(answer, asking);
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
  // failed. An answer patched in place (a rename) has no ask recorded, so it
  // is asked once.
  const shownAsked = data === undefined ? undefined : askedForAnswer.get(data);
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
    const delay =
      RETRY_DELAYS_MS[Math.min(round, RETRY_DELAYS_MS.length - 1)];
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
