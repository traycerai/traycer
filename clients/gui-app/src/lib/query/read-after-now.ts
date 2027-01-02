import {
  CancelledError,
  notifyManager,
  type QueryClient,
} from "@tanstack/react-query";

/**
 * Calls `onAnswer` once, at the first good answer to a read that the entry
 * `queryHash` names begins after this call, whoever starts it. The answer to a
 * read already under way does not count, nor does data the app put there
 * itself, and after a failed read the wait goes on to the next good one.
 * Returns the stop.
 */
export function onReadAfterNow(input: {
  readonly queryClient: QueryClient;
  readonly queryHash: string;
  readonly onAnswer: () => void;
  /** Replace one cancelled read if nobody else does. Errors follow the query retry policy. */
  readonly retryOnce?: () => void;
}): () => void {
  const { queryClient, queryHash, onAnswer } = input;
  let retry = input.retryOnce;
  let begun = false;
  let stopped = false;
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
  const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.query.queryHash !== queryHash) return;
    const { action } = event;
    if (action.type === "fetch") begun = true;
    else if (!begun) return;
    else if (action.type === "success" && action.manual !== true) {
      retry = undefined;
      answered();
    } else if (
      retry &&
      ((action.type === "error" && action.error instanceof CancelledError) ||
        (action.type === "setState" && action.state.fetchStatus === "idle"))
    ) {
      // A cancellation with revert restores the cached status, even "success".
      // Give the cancelling caller a turn to start its own replacement.
      begun = false;
      notifyManager.schedule(() => {
        if (stopped || begun || !retry) return;
        if (queryClient.getQueryCache().get(queryHash) !== event.query) return;
        const refetch = retry;
        retry = undefined;
        refetch();
      });
    }
  });
  return stop;
}

/**
 * Reads the entry `queryHash` names now, in place of a read already under way.
 * Returns the stop, for before the read has begun.
 */
export function readNow(input: {
  readonly queryClient: QueryClient;
  readonly queryHash: string;
  readonly refetch: () => void;
}): () => void {
  const { queryClient, queryHash, refetch } = input;
  let stopped = false;
  // A read that has its answer but has not stored it yet ignores the cancel.
  // That old answer is stored by the time the cancel resolves, so it comes
  // before the new read begins.
  const cancelled = queryClient
    .getQueryCache()
    .get(queryHash)
    ?.cancel({ revert: true });
  void Promise.resolve(cancelled).then(() => {
    if (!stopped) refetch();
  });
  return () => {
    stopped = true;
  };
}
