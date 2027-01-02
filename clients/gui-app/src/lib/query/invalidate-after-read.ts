import type { QueryClient, QueryKey } from "@tanstack/react-query";

const followUps = new WeakMap<object, Promise<void>>();

/** Keep the answer already on its way and owe at most one later read. */
export function invalidateAfterRead(
  client: QueryClient,
  queryKey: QueryKey,
): Promise<void> {
  const cache = client.getQueryCache();
  const query = cache.find({ queryKey, exact: true });
  if (query === undefined) return Promise.resolve();
  const refresh = () =>
    client.invalidateQueries(
      { queryKey, exact: true },
      { cancelRefetch: false },
    );
  const pending =
    query.state.fetchStatus === "idle" ? undefined : query.promise;
  if (pending === undefined) return refresh();
  const queued = followUps.get(query);
  if (queued !== undefined) return queued;
  const recheck = (): Promise<void> => {
    followUps.delete(query);
    return cache.get(query.queryHash) === query ? refresh() : Promise.resolve();
  };
  const next = pending.then(recheck, recheck);
  followUps.set(query, next);
  return next;
}
