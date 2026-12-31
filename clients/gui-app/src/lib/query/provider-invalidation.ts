import type { QueryClient, QueryKey } from "@tanstack/react-query";

type Listener = (key: QueryKey) => void;
const observers = new WeakMap<QueryClient, Set<Listener>>();

/** A private read has no cache entry. An invalidation can match an empty
 * cache or an already stale query, neither of which emits a query update. */
export function observeProviderInvalidations(
  client: QueryClient,
  hostId: string,
  retire: () => void,
) {
  const group = observers.get(client) ?? new Set<Listener>();
  observers.set(client, group);
  const listener = (key: QueryKey) => {
    if (key.length < 2 || key[1] === hostId) retire();
  };
  group.add(listener);
  return () => {
    group.delete(listener);
  };
}

export function noteProviderInvalidation(client: QueryClient, key: QueryKey) {
  const group = observers.get(client);
  if (!group?.size) return;
  if (
    key.length > 2 &&
    key[2] !== "providers.list" &&
    key[2] !== "agent.gui.listHarnesses"
  )
    return;
  for (const listener of group) listener(key);
}
