import { createContext, useContext, useMemo } from "react";
import type { StoreApi } from "zustand";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";

export const IndicatorVisibilityContext = createContext(true);

export function useIndicatorsVisible(): boolean {
  const panelVisible = useContext(IndicatorVisibilityContext);
  return usePaneVisible() && panelVisible;
}

export function useVisibleIndicatorStore<T>(
  store: StoreApi<T>,
  visible: boolean,
): StoreApi<T> {
  return useMemo(() => {
    if (visible) return store;
    const snapshot = store.getState();
    return {
      ...store,
      getState: () => snapshot,
      getInitialState: () => snapshot,
      subscribe: () => () => {},
    };
  }, [store, visible]);
}
