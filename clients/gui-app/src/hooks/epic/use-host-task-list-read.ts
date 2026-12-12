import { useEffect } from "react";
import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import type { GetTaskContextsResponse } from "@traycer/protocol/host/epic/unary-schemas";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { mergedTaskContexts } from "@/lib/epics/host-task-reads";
import {
  openTaskContextReadKey,
  useOpenTaskContextReads,
} from "./use-open-task-context-reads";

const RETRY_DELAYS_MS = [5_000, 15_000, 45_000, 60_000] as const;

/** The serving host's current answers for the tasks this list displays. */
export function useHostTaskListRead(
  hostId: string,
  taskIds: readonly string[],
  userId: string | null,
): GetTaskContextsResponse | undefined {
  const client = useHostClientForHostId(hostId);
  const queryClient = useQueryClient();
  const {
    result: { answer, failures },
    ready,
  } = useOpenTaskContextReads(
    client,
    hostId,
    userId,
    taskIds,
    combineTaskListReads,
  );

  // Retry only failed reads while the list is mounted and able to ask.
  useEffect(() => {
    if (!ready || userId === null || failures.length === 0) return;
    const retries = failures.map(({ index, at }) => {
      const key = openTaskContextReadKey(hostId, userId, taskIds[index]);
      const count = queryClient.getQueryState(key)?.errorUpdateCount ?? 1;
      const delay =
        RETRY_DELAYS_MS[
          Math.min(Math.max(count - 1, 0), RETRY_DELAYS_MS.length - 1)
        ];
      return { key, due: at + delay };
    });
    const earliest = Math.min(...retries.map((retry) => retry.due));
    const timer = window.setTimeout(
      () => {
        for (const { key, due } of retries) {
          if (due > Date.now()) continue;
          const state = queryClient.getQueryState(key);
          if (state?.status === "error" && state.fetchStatus === "idle") {
            void queryClient.refetchQueries(
              { type: "active", queryKey: key, exact: true },
              { cancelRefetch: false },
            );
          }
        }
      },
      Math.max(earliest - Date.now(), 0),
    );
    return () => window.clearTimeout(timer);
  }, [hostId, queryClient, ready, failures, taskIds, userId]);

  return answer;
}

function combineTaskListReads(
  reads: ReadonlyArray<UseQueryResult<GetTaskContextsResponse>>,
) {
  const answers: GetTaskContextsResponse[] = [];
  const failures: Array<{ index: number; at: number }> = [];
  reads.forEach((read, index) => {
    if (read.data !== undefined) answers.push(read.data);
    if (read.isError && !read.isFetching)
      failures.push({ index, at: read.errorUpdatedAt });
  });
  return {
    answer: answers.length === 0 ? undefined : mergedTaskContexts(answers),
    failures,
  };
}
