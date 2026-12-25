import { create } from "zustand";
import { createJSONStorage } from "zustand/middleware";
import { persistRouted } from "@/lib/persist/routed-persist";
import { basePersistOptions, historySearchKey } from "@/lib/persist";
import {
  DEFAULT_HISTORY_SEARCH,
  normalizePersistedHistorySearch,
  patchHistorySearch,
  type HistorySearchPatch,
  type HistorySearchState,
} from "@/lib/history-search";
import { accountPreferenceStorage } from "@/lib/persist/preference-storage";

/**
 * Search / filter / sort state for the *ambient* history surfaces - the
 * history modal overlay and the home page's embedded recent-epics list.
 *
 * These surfaces are rendered as root-level siblings of the page content, so
 * routing their high-frequency search/filter through the URL (as the `/epics`
 * strip-tab route legitimately does) lands it on the **root route's** search
 * params - and re-renders the entire shell (the page behind the modal) on every
 * keystroke. Owning the state here instead keeps interaction scoped to the list,
 * while `persist` preserves "restore where I left off" across a refresh.
 *
 * The `/epics` route is unaffected: it keeps the URL as its source of truth
 * (deep-linkable + loader-prefetched) - see `useRouteHistorySearchState`.
 */
interface HistorySearchStoreState {
  readonly search: HistorySearchState;
  /** An edit (including Clear) or a saved search, even when it matches the defaults. */
  readonly hasMemory: boolean;
  readonly update: (patch: HistorySearchPatch) => void;
  readonly clear: () => void;
}

export const useHistorySearchStore = create<HistorySearchStoreState>()(
  persistRouted(
    (set, get) => ({
      search: DEFAULT_HISTORY_SEARCH,
      hasMemory: false,
      update: (patch) => {
        set({
          search: patchHistorySearch(get().search, patch),
          hasMemory: true,
        });
      },
      clear: () => {
        if (get().hasMemory && get().search === DEFAULT_HISTORY_SEARCH) return;
        set({ search: DEFAULT_HISTORY_SEARCH, hasMemory: true });
      },
    }),
    {
      ...basePersistOptions(historySearchKey(null)),
      storage: createJSONStorage(() => accountPreferenceStorage),
      // Persist only the data; the actions come from the initializer on rehydrate.
      partialize: (state) => ({ search: state.search }),
      // The default shallow merge takes the persisted `search` verbatim, so a
      // value written before a `HistorySearchState` field existed rehydrates
      // without it and every `.length` read on the new field crashes the
      // renderer (chatHosts, #1303). Normalize against defaults instead.
      merge: (persistedState, currentState) => {
        const search = isRecord(persistedState)
          ? persistedState.search
          : undefined;
        return {
          ...currentState,
          search: normalizePersistedHistorySearch(search),
          hasMemory: isRecord(search),
        };
      },
    },
  ),
);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
