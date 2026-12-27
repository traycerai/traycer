import { useSyncExternalStore } from "react";
import type { StoreApi } from "zustand";

export const noSubscription = (): (() => void) => () => undefined;

/**
 * Keep a retained view from listening while inactive. Still read on render
 * so a late change of kind sees the previous preference, including a pick
 * that predates this mount. Select a primitive or a stable reference.
 */
export function useStoreWhen<S, T>(
  enabled: boolean,
  store: Pick<StoreApi<S>, "subscribe" | "getState" | "getInitialState">,
  select: (state: S) => T,
): T {
  return useSyncExternalStore(
    enabled ? store.subscribe : noSubscription,
    () => select(store.getState()),
    () => select(store.getInitialState()),
  );
}
