import {
  notifyManager,
  type QueryCacheNotifyEvent,
  type QueryClient,
} from "@tanstack/react-query";

/**
 * A query added, removed or updated. Observer events (an observer mounting,
 * its options or result moving) fire on ordinary renders and never change
 * what a cache read answers.
 */
export function movesQueryState(event: QueryCacheNotifyEvent): boolean {
  return (
    event.type === "added" ||
    event.type === "removed" ||
    event.type === "updated"
  );
}

/**
 * Calls `onChange` when a query whose key `matches` is added, removed or
 * updated, for a reader of every such query. A component builds its query
 * while it renders, and that query may be one of these, so `onChange` goes
 * through the query library's own scheduler and never runs inside the event.
 */
export function subscribeToQueryFamily(
  queryClient: QueryClient,
  matches: (queryKey: readonly unknown[]) => boolean,
  onChange: () => void,
): () => void {
  const notify = notifyManager.batchCalls(onChange);
  return queryClient.getQueryCache().subscribe((event) => {
    if (!movesQueryState(event)) return;
    const queryKey: unknown = event.query.queryKey;
    if (Array.isArray(queryKey) && matches(queryKey)) notify();
  });
}
