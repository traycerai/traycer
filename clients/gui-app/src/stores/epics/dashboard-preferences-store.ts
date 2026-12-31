import { create } from "zustand";
import { persist } from "zustand/middleware";
import { ownValue } from "@/lib/own-value";
import { basePersistOptions, persistKey, STORE_KEYS } from "@/lib/persist";

interface DashboardPreferencesStore {
  /** Overview compares its totals with the period before. */
  readonly compareOnOverview: boolean;
  readonly setCompareOnOverview: (compare: boolean) => void;
  /** Sets of changes a person has read, newest last, by who read them. */
  readonly dismissedNotices: Readonly<
    Partial<Record<string, readonly string[]>>
  >;
  readonly dismissNotice: (viewerId: string, changeSetId: string) => void;
}

/**
 * The newest ones over every task. A notice whose task still lists it can show
 * again once its reader has dismissed this many others.
 */
const DISMISSED_NOTICES_MAX = 400;

export const DASHBOARD_PREFERENCES_PERSIST_KEY = persistKey(
  STORE_KEYS.dashboardPreferences,
);

/** How this person reads every task's dashboard, on this device. */
export const useDashboardPreferencesStore = create<DashboardPreferencesStore>()(
  persist(
    (set) => ({
      compareOnOverview: true,
      setCompareOnOverview: (compareOnOverview) => set({ compareOnOverview }),
      dismissedNotices: {},
      dismissNotice: (viewerId, changeSetId) =>
        set((state) => ({
          dismissedNotices: {
            ...state.dismissedNotices,
            [viewerId]: [
              ...(ownValue(state.dismissedNotices, viewerId) ?? []).filter(
                (id) => id !== changeSetId,
              ),
              changeSetId,
            ].slice(-DISMISSED_NOTICES_MAX),
          },
        })),
    }),
    {
      ...basePersistOptions(DASHBOARD_PREFERENCES_PERSIST_KEY),
      partialize: (state) => ({
        compareOnOverview: state.compareOnOverview,
        dismissedNotices: state.dismissedNotices,
      }),
    },
  ),
);
