import { useCallback, useSyncExternalStore } from "react";
import type { QueryClient } from "@tanstack/react-query";

// Cancelling a fulfilled retryer cannot prevent its queued cache write.
// Share the drain even when cancel has already reverted fetchStatus to idle.
interface PlacementQuery {
  readonly state: { readonly fetchStatus: string };
  cancel(options: { revert: true }): Promise<void>;
}
const draining = new WeakMap<PlacementQuery, Promise<void>>();

export function placementDrain(query: PlacementQuery) {
  return draining.get(query);
}

export function retirePlacementRead(source: PlacementQuery) {
  const pending = draining.get(source);
  if (pending || source.state.fetchStatus === "idle") return pending;
  const drain = source
    .cancel({ revert: true })
    .finally(() => draining.delete(source));
  draining.set(source, drain);
  return drain;
}

export async function afterPlacement<T>(
  source: PlacementQuery | { retire(): void } | undefined,
  start: () => T | Promise<T>,
): Promise<T> {
  if (source && "retire" in source) {
    // Live activity retires its stream epoch synchronously.
    source.retire();
  } else if (source) {
    const pending = retirePlacementRead(source);
    if (pending) await pending;
  }
  return start();
}

// A cache patch increments dataUpdateCount too. Only a fetch and its own
// non-manual success prove placement, even if the returned rows are identical.
export function watchPlacementAnswer(
  client: QueryClient,
  query: PlacementQuery,
  accept: () => void,
) {
  let started = false;
  const stop = client.getQueryCache().subscribe((event) => {
    if (event.query !== query) return;
    if (event.type === "removed") stop();
    if (event.type !== "updated") return;
    const { action } = event;
    if (action.type === "fetch") started = true;
    if (action.type === "error" || action.type === "setState") started = false;
    if (started && action.type === "success" && !action.manual) {
      started = false;
      accept();
    }
  });
  return stop;
}

// Membership and ownership can stay mounted through errors or be inactive
// at placement. Neither is authoritative until its next live answer.
const held = new WeakMap<object, { stop: (() => void) | null }>();

export function awaitsPlacement(query: object | undefined) {
  return query !== undefined && held.has(query);
}

// A structurally identical reply need not notify a query's data observers.
const listeners = new WeakMap<object, Set<() => void>>();

function notify(query: object) {
  listeners.get(query)?.forEach((listener) => listener());
}

export function useAwaitsPlacement(query: object | undefined) {
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!query) return () => undefined;
      const observers = listeners.get(query) ?? new Set<() => void>();
      listeners.set(query, observers);
      observers.add(listener);
      return () => {
        observers.delete(listener);
      };
    },
    [query],
  );
  const hold = useSyncExternalStore(subscribe, () => query && held.get(query));
  return hold !== undefined;
}

export function holdPlacementQuery(
  client: QueryClient,
  query: PlacementQuery,
  refresh: () => Promise<void>,
) {
  held.get(query)?.stop?.();
  const current: { stop: (() => void) | null } = { stop: null };
  held.set(query, current);
  notify(query);
  void afterPlacement(query, () => {
    if (held.get(query) !== current) return;
    current.stop = watchPlacementAnswer(client, query, () => {
      current.stop?.();
      held.delete(query);
      notify(query);
    });
    void refresh();
  });
}

export function renewPlacementQuery(
  client: QueryClient,
  query: PlacementQuery,
  request: () => Promise<unknown>,
) {
  return afterPlacement(query, async () => {
    let answered = false;
    const stop = watchPlacementAnswer(client, query, () => {
      answered = true;
    });
    try {
      await request();
      return answered;
    } finally {
      stop();
    }
  });
}
