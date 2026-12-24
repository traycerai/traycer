import { notifyManager, type QueryClient } from "@tanstack/react-query";

/**
 * Reads the entry `queryHash` names again and calls `onAnswer` once, at the
 * first good answer to a read begun after this call. An answer already on its
 * way does not count, and after a failed read the wait goes on to the next
 * good one. Returns the stop.
 */
export function readAfterNow(input: {
  readonly queryClient: QueryClient;
  readonly queryHash: string;
  readonly refetch: () => void;
  readonly onAnswer: () => void;
}): () => void {
  const { queryClient, queryHash, refetch, onAnswer } = input;
  const cache = queryClient.getQueryCache();
  let stopped = false;
  let unsubscribe = (): void => undefined;
  const stop = (): void => {
    stopped = true;
    unsubscribe();
  };
  // Scheduled with the query's observers, so one render has both the answer
  // and the end of the wait.
  const answered = notifyManager.batchCalls((): void => {
    if (stopped) return;
    stop();
    onAnswer();
  });
  const ask = (): void => {
    if (stopped) return;
    const answers = cache.get(queryHash)?.state.dataUpdateCount ?? 0;
    unsubscribe = cache.subscribe(({ query }) => {
      if (
        query.queryHash === queryHash &&
        query.state.dataUpdateCount > answers
      )
        answered();
    });
    refetch();
  };
  // A read that has its answer but has not stored it yet ignores the cancel.
  // Its answer is stored by the time the cancel resolves, so it is not counted.
  const cancelled = cache.get(queryHash)?.cancel({ revert: true });
  void Promise.resolve(cancelled).then(ask);
  return stop;
}
