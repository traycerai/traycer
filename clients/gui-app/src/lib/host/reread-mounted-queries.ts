import type { QueryClient, QueryKey } from "@tanstack/react-query";

/**
 * Refetches the mounted reads under `queryKey` with reads sent after this
 * call, for a caller that knows their answer changed.
 *
 * Invalidation alone joins a first fetch with no cached data, whose answer may
 * predate the change. Cancelling first makes the refetch a read sent after it.
 * Only observed reads are cancelled, as only they are refetched; a caller that
 * must keep its own answer reads under a key of its own. A read that already
 * holds data is left to the invalidation, whose own cancel hands anyone
 * awaiting it the replacement's answer rather than the data it held.
 */
export async function rereadMountedQueries(
  queryClient: QueryClient,
  queryKey: QueryKey,
): Promise<void> {
  await queryClient.cancelQueries({
    queryKey,
    type: "active",
    predicate: (query) => query.state.data === undefined,
  });
  await queryClient.invalidateQueries({ queryKey });
}

/**
 * {@link rereadMountedQueries} for changes that arrive in bursts. It cancels
 * nothing, so a burst cannot hold an answer back: a change that finds a read
 * under way, whoever began it, waits for that read and sends one more, and the
 * changes after it join that one.
 */
export function queryRereader(
  queryClient: QueryClient,
  queryKey: QueryKey,
): () => void {
  const joins = { cancelRefetch: false };
  let rereadWaits = false;
  return () => {
    if (rereadWaits) return;
    if (queryClient.isFetching({ queryKey }) === 0) {
      void queryClient.invalidateQueries({ queryKey }, joins);
      return;
    }
    rereadWaits = true;
    void queryClient
      .refetchQueries({ queryKey, fetchStatus: "fetching" }, joins)
      .then(() => {
        rereadWaits = false;
        return queryClient.invalidateQueries({ queryKey }, joins);
      });
  };
}
