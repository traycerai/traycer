import { create } from "zustand";
import {
  type PrStateFilter,
  DEFAULT_PR_STATE_FILTER,
  type PrPanelPersistedState,
  coercePrPanelPersistedState,
  PR_PANEL_MIGRATION,
} from "./pr-panel-persisted";
export { type PrStateFilter, PR_STATE_FILTERS } from "./pr-panel-persisted";
import { createJSONStorage } from "zustand/middleware";
import { persistRouted } from "@/lib/persist/routed-persist";

import { basePersistOptions, persistKey, STORE_KEYS } from "@/lib/persist";
import { preferenceStorage } from "@/lib/persist/preference-storage";
import { migrateOnRead } from "@/lib/persist/migrate-on-read";

/**
 * Pull Requests panel preferences. App-wide rather than per epic: "show me
 * only open work" is how a person reads the panel, not a fact about one epic.
 */
export interface PrPanelStore {
  readonly stateFilter: PrStateFilter;
  readonly setStateFilter: (stateFilter: PrStateFilter) => void;
  /**
   * The search query, per Epic view tab and never persisted: a query is about
   * the moment, not a standing preference. Held here rather than in the
   * panel so switching to another sidebar panel and back keeps it.
   */
  readonly searchQueryByTabId: Readonly<Record<string, string>>;
  readonly setSearchQuery: (tabId: string, query: string) => void;
}

export const PR_PANEL_PERSIST_KEY = persistKey(STORE_KEYS.prPanel);

export const usePrPanelStore = create<PrPanelStore>()(
  persistRouted(
    (set) => ({
      stateFilter: DEFAULT_PR_STATE_FILTER,
      setStateFilter: (stateFilter) => {
        set((state) =>
          state.stateFilter === stateFilter ? state : { stateFilter },
        );
      },
      searchQueryByTabId: {},
      setSearchQuery: (tabId, query) => {
        set((state) => {
          const { [tabId]: _previous, ...rest } = state.searchQueryByTabId;
          return {
            searchQueryByTabId:
              query === "" ? rest : { ...rest, [tabId]: query },
          };
        });
      },
    }),
    {
      ...basePersistOptions(PR_PANEL_PERSIST_KEY),
      ...PR_PANEL_MIGRATION,
      storage: createJSONStorage(() =>
        migrateOnRead(preferenceStorage, PR_PANEL_MIGRATION),
      ),
      partialize: (state): PrPanelPersistedState => ({
        stateFilter: state.stateFilter,
      }),
      // A blob at the current version skips `migrate`, so a hand-edited or
      // corrupted value is coerced here too rather than trusted.
      merge: (persisted, current) => ({
        ...current,
        ...coercePrPanelPersistedState(persisted),
      }),
    },
  ),
);

export function usePrPanelSearchQuery(tabId: string): string {
  return usePrPanelStore((state) => state.searchQueryByTabId[tabId] ?? "");
}
