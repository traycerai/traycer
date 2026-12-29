import type {
  InvalidateQueryFilters,
  Query,
  QueryClient,
  QueryKey,
} from "@tanstack/react-query";
import {
  ListReadActivity,
  isListRead,
  type ListRead,
  type ListReason,
} from "@traycer/protocol/common/list-read";
import { appLogger } from "@/lib/logger";

export const listActivity = new ListReadActivity((counts) => {
  // The logger caps arrays at 20 and redacts credential-like field names.
  const rows = Object.entries(counts).map(([counter, count]) => ({
    counter,
    count,
  }));
  for (let i = 0; i < rows.length; i += 20)
    appLogger.info("[list reads]", { rows: rows.slice(i, i + 20) });
});

// A staleTime=0 fetchQuery joins a pending promise without calling queryFn.
export function noteListJoin(
  client: QueryClient,
  key: QueryKey,
  read: ListRead,
) {
  const status = client.getQueryState(key)?.fetchStatus;
  if (status === "fetching" || status === "paused") {
    listActivity.count(read, "trigger", 1);
    listActivity.count(read, "join", 1);
  }
}

// QueryClient starts refetches synchronously. Do not store a trigger on a
// shared query: another observer can start the next fetch before this settles.
type ListTrigger = ListRead | "mutation" | "reconcile";
const triggers = new WeakMap<QueryClient, ListTrigger>();
export function withListTrigger<T>(
  client: QueryClient,
  read: ListTrigger,
  start: () => Promise<T>,
): Promise<T> {
  const previous = triggers.get(client);
  triggers.set(client, read);
  try {
    return start();
  } finally {
    if (previous) triggers.set(client, previous);
    else triggers.delete(client);
  }
}

// A failed read sets the same stale flag as an invalidation and can suppress
// the next invalidate event. Mark the call itself, keeping each observer's
// caller when the same prefix refetches both registry and sandbox lists.
export function invalidateListAfterMutation(
  client: QueryClient,
  filters: InvalidateQueryFilters,
): Promise<void> {
  return withListTrigger(client, "mutation", () =>
    client.invalidateQueries(filters),
  );
}

// Like the focus predicate this runs synchronously before an observer fetch.
// Keep the default true (fetch only when stale) and expire unused marks.
const mounting = new WeakSet<object>();
export function listOnMount(query: object): true {
  mounting.add(query);
  queueMicrotask(() => mounting.delete(query));
  return true;
}

const focusing = new WeakSet<object>();
export function listOnFocus(query: object): true {
  focusing.add(query);
  queueMicrotask(() => focusing.delete(query));
  return true;
}

function fetchTrigger(
  query: Query | undefined,
  explicit: ListTrigger | undefined,
  source: ListRead,
): ListRead {
  const triggered = (reason: ListReason) => {
    const label = `${source.split(":")[0]}:${reason}`;
    return isListRead(label) ? label : source;
  };
  if (query?.state.fetchFailureCount) return triggered("retry");
  if (explicit) return isListRead(explicit) ? explicit : triggered(explicit);
  if (!query) return source;
  if (focusing.delete(query)) return triggered("focus");
  if (mounting.delete(query)) return triggered("mount");
  if (source.endsWith(":timer") && !query.getObserversCount())
    return triggered("user-action");
  if (
    query.state.data === undefined &&
    query.getObserversCount() &&
    (source.endsWith(":timer") || source.endsWith(":user-action"))
  )
    return triggered("cold-start");
  return source;
}

export function listQueryRead(
  client: QueryClient,
  queryKey: QueryKey,
  meta: Record<string, unknown> | undefined,
) {
  const attribution = meta?.listRead;
  const source = isListRead(attribution)
    ? attribution
    : "sandbox-query:user-action";
  const query = client
    .getQueryCache()
    .get(client.defaultQueryOptions({ queryKey }).queryHash);
  const read = fetchTrigger(query, triggers.get(client), source);
  listActivity.count(read, "trigger", 1);
  listActivity.count(
    read,
    "observers",
    query?.observers.filter((o) => o.getCurrentResult().isEnabled).length ?? 0,
  );
  return read;
}

export function trackListObservers(client: QueryClient) {
  client.getQueryCache().subscribe((event) => {
    if (event.type !== "observerAdded") return;
    const { query } = event;
    const [domain, list, key] = query.queryKey as QueryKey;
    if (
      domain !== "auth" ||
      list !== "registered-hosts" ||
      (key !== "sandboxes" && typeof key !== "object")
    )
      return;
    const result = event.observer.getCurrentResult();
    if (!result.isEnabled) return;
    const read =
      key === "sandboxes"
        ? "sandbox-query:user-action"
        : "registry-query:user-action";
    if (query.state.fetchStatus === "fetching" && result.isStale) {
      listActivity.count(read, "join", 1);
    } else if (query.state.data !== undefined && !result.isStale) {
      listActivity.count(read, "cache", 1);
    }
  });
}
