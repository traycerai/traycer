import type { QueryClient, QueryKey } from "@tanstack/react-query";
import {
  ListReadActivity,
  isListRead,
  type ListRead,
} from "@traycer/protocol/common/list-read";
import { appLogger } from "@/lib/logger";

export const listActivity = new ListReadActivity((counts) =>
  appLogger.info("[list reads]", counts),
);

// QueryClient starts refetches synchronously. Do not store a trigger on a
// shared query: another observer can start the next fetch before this settles.
const triggers = new WeakMap<QueryClient, ListRead>();
export function withListTrigger(
  client: QueryClient,
  read: ListRead,
  start: () => Promise<void>,
): Promise<void> {
  const previous = triggers.get(client);
  triggers.set(client, read);
  try {
    return start();
  } finally {
    if (previous) triggers.set(client, previous);
    else triggers.delete(client);
  }
}

const focusing = new WeakSet<object>();
export function listOnFocus(query: object): true {
  focusing.add(query);
  queueMicrotask(() => focusing.delete(query));
  return true;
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
  const caller = source.startsWith("registry-query:")
    ? "registry-query"
    : "sandbox-query";
  const explicit = triggers.get(client);
  let read = source;
  if (query?.state.fetchFailureCount) read = `${caller}:retry`;
  else if (explicit) read = explicit;
  else if (query && focusing.has(query)) read = `${caller}:focus`;
  else if (query?.state.isInvalidated) read = `${caller}:mutation`;
  else if (query?.state.data === undefined && source.endsWith(":timer"))
    read = `${caller}:cold-start`;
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
