import { TASK_CONTEXT_TITLE_STALE_TIME_MS } from "./use-epic-get-task-contexts-query";
import { useEffect, useMemo, useRef } from "react";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import { useQueryClient } from "@tanstack/react-query";
import type { GetTaskContextsResponse } from "@traycer/protocol/host/epic/unary-schemas";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import {
  mergedTaskContexts,
  type TaskListContexts,
} from "@/lib/epics/host-task-reads";
import { openTaskContextReadKey } from "@/lib/query-keys/host-query-keys";
import {
  useOpenTaskContextReads,
  type OpenTaskReadResult,
} from "./use-open-task-context-reads";

interface RetrySeries {
  readonly dataUpdates: number;
  readonly firstError: number;
  consumed: number;
}

const RETRY_DELAYS_MS = [5_000, 15_000, 45_000, 60_000] as const;

/** The serving host's current answers for the tasks this list displays. */
export function useHostTaskListRead(
  hostId: string,
  requestedIds: readonly string[],
  userId: string | null,
): TaskListContexts | undefined {
  // An inline array must not re-project a withdrawn answer on every render.
  const taskIds = useStableValue(
    requestedIds,
    (a, b) => a.length === b.length && a.every((id, index) => id === b[index]),
  );
  const client = useHostClientForHostId(hostId);
  const queryClient = useQueryClient();
  const {
    result: { answers, failures },
    ready,
  } = useOpenTaskContextReads(
    { client, hostId, userId },
    taskIds,
    TASK_CONTEXT_TITLE_STALE_TIME_MS,
    combineTaskListReads,
  );

  // A retained observer does not remount when a sibling is added. At that
  // boundary also check the age of the answers already visible in the list.
  // A reorder, a render, or the passage of time alone starts no work.
  const previousIds = useRef<ReadonlySet<string> | null>(null);
  useEffect(() => {
    const previous = previousIds.current;
    if (!ready || userId === null) {
      previousIds.current = null;
      return;
    }
    if (
      previous !== null &&
      previous.size === taskIds.length &&
      taskIds.every((id) => previous.has(id))
    )
      return;
    previousIds.current = new Set(taskIds);
    if (previous === null) return;
    const expired = new Set(
      taskIds.flatMap((id) => {
        if (!previous.has(id)) return [];
        const state = queryClient.getQueryState(
          openTaskContextReadKey(hostId, userId, id),
        );
        return state?.status === "success" &&
          state.fetchStatus === "idle" &&
          Date.now() - state.dataUpdatedAt >= TASK_CONTEXT_TITLE_STALE_TIME_MS
          ? [state]
          : [];
      }),
    );
    if (expired.size > 0) {
      void queryClient.refetchQueries(
        { type: "active", predicate: (query) => expired.has(query.state) },
        { cancelRefetch: false },
      );
    }
  }, [hostId, queryClient, ready, taskIds, userId]);

  // One timer for the earliest failed read. errorUpdateCount is cumulative
  // for the cache entry, so count only failures since its last answer.
  const retries = useRef(new Map<string, RetrySeries>());
  useEffect(() => {
    const previous = retries.current;
    const current = new Map<string, RetrySeries>();
    retries.current = current;
    if (!ready || userId === null || failures.length === 0) return;
    const due = failures.flatMap(({ index, at, fetching }) => {
      const key = openTaskContextReadKey(hostId, userId, taskIds[index]);
      const state = queryClient.getQueryState(key);
      if (state === undefined) return [];
      const id = JSON.stringify(key);
      const last = previous.get(id);
      const series =
        last?.dataUpdates === state.dataUpdateCount
          ? last
          : {
              dataUpdates: state.dataUpdateCount,
              firstError: state.errorUpdateCount,
              consumed: 0,
            };
      current.set(id, series);
      if (fetching || series.consumed === state.errorUpdateCount) return [];
      const step = Math.min(
        Math.max(state.errorUpdateCount - series.firstError, 0),
        RETRY_DELAYS_MS.length - 1,
      );
      return [
        {
          key,
          time: at + RETRY_DELAYS_MS[step],
          errorCount: state.errorUpdateCount,
          series,
        },
      ];
    });
    if (due.length === 0) return;
    const earliest = Math.min(...due.map((retry) => retry.time));
    const timer = window.setTimeout(
      () => {
        // Each refetchQueries filters the entire cache, even for an exact
        // key. Resolve the due entries through the client's own hash and
        // make one pass. A newer failure has its own deadline.
        const now = Date.now();
        const failed = new Set(
          due.flatMap(({ key, time, errorCount, series }) => {
            if (time > now) return [];
            const state = queryClient.getQueryState(key);
            if (
              state?.status !== "error" ||
              state.fetchStatus !== "idle" ||
              state.errorUpdateCount !== errorCount
            )
              return [];
            // Cancellation can restore this same error, including its old
            // timestamp. Its deadline has already bought one attempt.
            series.consumed = errorCount;
            return [state];
          }),
        );
        if (failed.size === 0) return;
        void queryClient.refetchQueries(
          { type: "active", predicate: (query) => failed.has(query.state) },
          { cancelRefetch: false },
        );
      },
      Math.max(earliest - Date.now(), 0),
    );
    return () => window.clearTimeout(timer);
  }, [hostId, queryClient, ready, failures, taskIds, userId]);

  // A held refresh and an equal reply affect retry bookkeeping but do
  // not change the rows this host reports to the list.
  const visible = useStableValue(answers, sameAnswers);
  return useMemo(
    () => (visible.length === 0 ? undefined : mergedTaskContexts(visible)),
    [visible],
  );
}

function sameAnswers(
  previous: readonly GetTaskContextsResponse[],
  current: readonly GetTaskContextsResponse[],
): boolean {
  return (
    previous.length === current.length &&
    previous.every((answer, index) => answer === current[index])
  );
}

function combineTaskListReads(reads: ReadonlyArray<OpenTaskReadResult>) {
  const answers: GetTaskContextsResponse[] = [];
  const failures: Array<{ index: number; at: number; fetching: boolean }> = [];
  reads.forEach((read, index) => {
    if (read.data !== undefined) answers.push(read.data);
    if (
      read.isError ||
      (read.isFetching && read.errorUpdatedAt > read.dataUpdatedAt)
    )
      failures.push({
        index,
        at: read.errorUpdatedAt,
        fetching: read.isFetching,
      });
  });
  return {
    answers,
    failures,
  };
}
