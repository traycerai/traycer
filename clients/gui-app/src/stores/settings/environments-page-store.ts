import { create } from "zustand";
import type { EnvironmentPick } from "@/lib/settings-environment-pages";
import type { SettingsSectionId } from "@/lib/settings-sections";

/**
 * Preview and navigation state for Settings ▸ Environments.
 *
 * Keep preview and navigation state across modal, tab and phone handoffs.
 */
export interface EnvironmentsTransientSnapshot {
  readonly selectedEnv: EnvironmentPick | null;
  readonly selectedHostId: string | null;
  readonly searchQuery: string;
  readonly searchOrigin: "environment" | "host" | null;
  readonly showMoreTeams: boolean;
  readonly showMoreLocal: boolean;
  readonly mobileDetailOpen: boolean;
  readonly returnSection: SettingsSectionId | null;
}

export interface EnvironmentsPageState extends EnvironmentsTransientSnapshot {
  /**
   * Prevent the outgoing surface from resetting state on unmount.
   */
  readonly handoffPending: boolean;
  readonly openFromSidebar: (fromSection: SettingsSectionId | null) => void;
  readonly previewEnvironment: (env: EnvironmentPick) => void;
  readonly previewHost: (
    env: EnvironmentPick,
    hostId: string,
    origin: "environment" | "host",
  ) => void;
  readonly setSearchQuery: (query: string) => void;
  readonly setShowMoreTeams: (expanded: boolean) => void;
  readonly setShowMoreLocal: (expanded: boolean) => void;
  readonly closeMobileDetail: () => void;
  readonly clearAfterSwitch: () => void;
  readonly beginHandoff: () => void;
  readonly endHandoff: () => void;
  readonly restoreSnapshot: (snapshot: EnvironmentsTransientSnapshot) => void;
  readonly reset: () => void;
}

const INITIAL_STATE = {
  selectedEnv: null,
  selectedHostId: null,
  searchQuery: "",
  searchOrigin: null,
  showMoreTeams: false,
  showMoreLocal: false,
  mobileDetailOpen: false,
  returnSection: null,
  handoffPending: false,
} as const;

export function takeEnvironmentsSnapshot(
  state: EnvironmentsTransientSnapshot,
): EnvironmentsTransientSnapshot {
  return {
    selectedEnv: state.selectedEnv,
    selectedHostId: state.selectedHostId,
    searchQuery: state.searchQuery,
    searchOrigin: state.searchOrigin,
    showMoreTeams: state.showMoreTeams,
    showMoreLocal: state.showMoreLocal,
    mobileDetailOpen: state.mobileDetailOpen,
    returnSection: state.returnSection,
  };
}

export const useEnvironmentsPageStore = create<EnvironmentsPageState>(
  (set, get) => ({
    ...INITIAL_STATE,
    openFromSidebar: (fromSection) => {
      set({
        selectedEnv: null,
        selectedHostId: null,
        searchQuery: "",
        searchOrigin: null,
        mobileDetailOpen: false,
        returnSection:
          fromSection !== null && fromSection !== "environments"
            ? fromSection
            : get().returnSection,
      });
    },
    previewEnvironment: (env) => {
      const searching = get().searchQuery.trim().length > 0;
      set({
        selectedEnv: env,
        selectedHostId: null,
        searchOrigin: searching ? "environment" : null,
        mobileDetailOpen: true,
      });
    },
    previewHost: (env, hostId, origin) => {
      const searching = get().searchQuery.trim().length > 0;
      set({
        selectedEnv: env,
        selectedHostId: hostId,
        searchOrigin: searching ? origin : null,
        mobileDetailOpen: true,
      });
    },
    setSearchQuery: (query) => {
      const trimmed = query.trim();
      if (trimmed.length === 0) {
        set({
          searchQuery: query,
          selectedEnv: null,
          selectedHostId: null,
          searchOrigin: null,
        });
        return;
      }
      set({ searchQuery: query });
    },
    setShowMoreTeams: (expanded) => set({ showMoreTeams: expanded }),
    setShowMoreLocal: (expanded) => set({ showMoreLocal: expanded }),
    closeMobileDetail: () => set({ mobileDetailOpen: false }),
    clearAfterSwitch: () =>
      set({
        selectedEnv: null,
        selectedHostId: null,
        searchQuery: "",
        searchOrigin: null,
        mobileDetailOpen: false,
      }),
    beginHandoff: () => set({ handoffPending: true }),
    endHandoff: () => set({ handoffPending: false }),
    restoreSnapshot: (snapshot) => set({ ...snapshot }),
    reset: () => set({ ...INITIAL_STATE }),
  }),
);
