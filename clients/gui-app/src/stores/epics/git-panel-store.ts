import { create } from "zustand";
import {
  type GitPanelEpicState,
  type GitPanelSelectedRepo,
  defaultEpicState,
  GIT_PANEL_MIGRATION,
  migrateGitPanelPersistedState,
} from "./git-panel-persisted";
export {
  type GitPanelEpicState,
  type GitPanelSelectedRepo,
  defaultEpicState,
  migrateGitPanelPersistedState,
} from "./git-panel-persisted";
import { createJSONStorage } from "zustand/middleware";
import { persistRouted } from "@/lib/persist/routed-persist";
import { basePersistOptions, persistKey, STORE_KEYS } from "@/lib/persist";
import { preferenceStorage } from "@/lib/persist/preference-storage";
import { migrateOnRead } from "@/lib/persist/migrate-on-read";

export interface GitPanelStore {
  readonly stateByEpicId: Record<string, GitPanelEpicState>;
  readonly setSelectedRepo: (
    epicId: string,
    repo: GitPanelSelectedRepo | null,
  ) => void;
  readonly setListLayout: (epicId: string, layout: "sections" | "tree") => void;
  readonly toggleSection: (
    epicId: string,
    section: "merge" | "staged" | "changes",
  ) => void;
}

export type GitPanelSection = "merge" | "staged" | "changes";
type GitPanelSectionCollapseKey =
  | "mergeSectionCollapsed"
  | "stagedSectionCollapsed"
  | "changesSectionCollapsed";

export const GIT_PANEL_PERSIST_KEY = persistKey(STORE_KEYS.gitPanel);

// An edit in a second window that has never seen the task should write
// only the changed fields, not the defaults of the other controls.
function serializeEpicState(
  state: GitPanelEpicState,
): Partial<GitPanelEpicState> {
  return {
    ...(state.selectedRepo !== null && { selectedRepo: state.selectedRepo }),
    ...(state.listLayout !== defaultEpicState.listLayout && {
      listLayout: state.listLayout,
    }),
    ...(state.mergeSectionCollapsed && { mergeSectionCollapsed: true }),
    ...(state.stagedSectionCollapsed && { stagedSectionCollapsed: true }),
    ...(state.changesSectionCollapsed && { changesSectionCollapsed: true }),
  };
}

export const useGitPanelStore = create<GitPanelStore>()(
  persistRouted(
    (set) => ({
      stateByEpicId: {},

      setSelectedRepo: (epicId, repo) => {
        set((state) => {
          const current = state.stateByEpicId[epicId] ?? defaultEpicState;
          if (selectedReposEqual(current.selectedRepo, repo)) {
            return state;
          }
          return {
            stateByEpicId: {
              ...state.stateByEpicId,
              [epicId]: {
                ...current,
                selectedRepo: repo,
              },
            },
          };
        });
      },

      setListLayout: (epicId, layout) => {
        set((state) => {
          const current = state.stateByEpicId[epicId] ?? defaultEpicState;
          if (current.listLayout === layout) return state;
          return {
            stateByEpicId: {
              ...state.stateByEpicId,
              [epicId]: {
                ...current,
                listLayout: layout,
              },
            },
          };
        });
      },

      toggleSection: (epicId, section) => {
        set((state) => {
          const current = state.stateByEpicId[epicId] ?? defaultEpicState;
          const key = sectionCollapseKey(section);
          const nextValue = !current[key];
          return {
            stateByEpicId: {
              ...state.stateByEpicId,
              [epicId]: {
                ...current,
                [key]: nextValue,
              },
            },
          };
        });
      },
    }),
    {
      ...basePersistOptions(GIT_PANEL_PERSIST_KEY),
      // v2 renamed the persisted per-epic selection `selectedWorktree` ->
      // `selectedRepo` (and retyped it); bump + migrate so a v1 blob is rebuilt
      // rather than rehydrating an entry whose `selectedRepo` is `undefined`.
      ...GIT_PANEL_MIGRATION,
      storage: createJSONStorage(() =>
        migrateOnRead(preferenceStorage, GIT_PANEL_MIGRATION),
      ),
      merge: (persisted, current) => ({
        ...current,
        ...migrateGitPanelPersistedState(persisted),
      }),
      partialize: (state) => ({
        stateByEpicId: Object.entries(state.stateByEpicId).reduce<
          Record<string, unknown>
        >((acc, [epicId, epicState]) => {
          acc[epicId] = serializeEpicState(epicState);
          return acc;
        }, {}),
      }),
    },
  ),
);

function sectionCollapseKey(
  section: GitPanelSection,
): GitPanelSectionCollapseKey {
  if (section === "merge") return "mergeSectionCollapsed";
  if (section === "staged") return "stagedSectionCollapsed";
  return "changesSectionCollapsed";
}

export function selectGitPanelEpicState(epicId: string) {
  // Spread over `defaultEpicState` (not `?? defaultEpicState`) so a persisted
  // entry that predates a field - e.g. a legacy blob with no `selectedRepo` -
  // can never surface an `undefined` field to a `!== null` consumer guard.
  return (s: GitPanelStore): GitPanelEpicState => ({
    ...defaultEpicState,
    ...s.stateByEpicId[epicId],
  });
}

export function selectGitPanelSectionCollapsed(
  epicId: string,
  section: GitPanelSection,
) {
  return (s: GitPanelStore): boolean =>
    selectGitPanelEpicState(epicId)(s)[sectionCollapseKey(section)];
}

function selectedReposEqual(
  left: GitPanelSelectedRepo | null,
  right: GitPanelSelectedRepo | null,
): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.hostId === right.hostId &&
    left.rootRunningDir === right.rootRunningDir &&
    left.repoRoot === right.repoRoot
  );
}
