import { create } from "zustand";
import { persist } from "zustand/middleware";
import { basePersistOptions, persistKey, STORE_KEYS } from "@/lib/persist";

interface DashboardPreferencesStore {
  /** Overview compares its totals with the period before. */
  readonly compareOnOverview: boolean;
  readonly setCompareOnOverview: (compare: boolean) => void;
}

export const DASHBOARD_PREFERENCES_PERSIST_KEY = persistKey(
  STORE_KEYS.dashboardPreferences,
);

/** How this person reads every task's dashboard, on this device. */
export const useDashboardPreferencesStore = create<DashboardPreferencesStore>()(
  persist(
    (set) => ({
      compareOnOverview: true,
      setCompareOnOverview: (compareOnOverview) => set({ compareOnOverview }),
    }),
    {
      ...basePersistOptions(DASHBOARD_PREFERENCES_PERSIST_KEY),
      partialize: (state) => ({ compareOnOverview: state.compareOnOverview }),
    },
  ),
);
