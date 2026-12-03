import { useEffect } from "react";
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

/** The tasks each read last asked about, by its key: what an answer covers. */
const askedByKey = new Map<string, string>();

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
  const keyHash = JSON.stringify(queryKey);
  const asking = JSON.stringify(taskIds);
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
        preflight();
        askedByKey.set(keyHash, asking);
        const answers = await Promise.all(
          batches(taskIds).map((taskIds) =>
            client.requestWithSignal(
              "epic.getTaskContexts",
              { taskIds: [...taskIds] },
              signal,
            ),
          ),
        );
        return mergedTaskContexts(answers);
      },
      enabled,
      staleTime: TASK_CONTEXT_TITLE_STALE_TIME_MS,
    }),
  });
  const { data, isFetching, refetch } = query;
  // Asks again once the tasks differ from what the answer shown was asked
  // about; the first answer is the query's own.
  useEffect(() => {
    if (!enabled || data === undefined || isFetching) return;
    if (askedByKey.get(keyHash) === asking) return;
    void refetch();
  }, [asking, data, enabled, isFetching, keyHash, refetch]);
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
