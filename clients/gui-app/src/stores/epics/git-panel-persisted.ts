import { isRecord } from "@/lib/editor/prosemirror-json";
import { type PersistMigration } from "@/lib/persist/migrate-on-read";

export interface GitPanelEpicState {
  readonly selectedRepo: GitPanelSelectedRepo | null;
  readonly listLayout: "sections" | "tree";
  readonly mergeSectionCollapsed: boolean;
  readonly stagedSectionCollapsed: boolean;
  readonly changesSectionCollapsed: boolean;
}

/**
 * The workspace currently selected in the Git Diff panel. `rootRunningDir` is
 * the bound workspace/root repo and the only root whose nested
 * `git.listChangedFiles@1.1` snapshot is fetched. `repoRoot` is retained for
 * persisted v2 compatibility; current UI writes it equal to `rootRunningDir`,
 * and legacy submodule values are normalized back to the workspace root.
 */
export interface GitPanelSelectedRepo {
  readonly hostId: string;
  readonly rootRunningDir: string;
  readonly repoRoot: string;
}

export const defaultEpicState: GitPanelEpicState = {
  selectedRepo: null,
  listLayout: "sections",
  mergeSectionCollapsed: false,
  stagedSectionCollapsed: false,
  changesSectionCollapsed: false,
};

function parsePersistedSelectedRepo(
  value: unknown,
): GitPanelSelectedRepo | null {
  if (!isRecord(value)) return null;
  const { hostId, rootRunningDir, repoRoot } = value;
  if (
    typeof hostId === "string" &&
    typeof rootRunningDir === "string" &&
    typeof repoRoot === "string"
  ) {
    return { hostId, rootRunningDir, repoRoot };
  }
  return null;
}

function parsePersistedListLayout(value: unknown): "sections" | "tree" {
  return value === "tree" ? "tree" : "sections";
}

function parsePersistedBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

// Rebuild one epic's persisted entry into the current shape. The v1 blob carried
// `selectedWorktree` (a `{ hostId, runningDir }` that no longer maps to a
// persisted `selectedRepo` workspace shape); it is dropped - `selectedRepo`
// resets to null and the panel re-picks a default root. Every other field is
// kept when valid, else defaulted, so the result can never surface an
// `undefined` field.
function migratePersistedEpicState(value: unknown): GitPanelEpicState {
  if (!isRecord(value)) return defaultEpicState;
  return {
    selectedRepo: parsePersistedSelectedRepo(value.selectedRepo),
    listLayout: parsePersistedListLayout(value.listLayout),
    mergeSectionCollapsed: parsePersistedBoolean(
      value.mergeSectionCollapsed,
      defaultEpicState.mergeSectionCollapsed,
    ),
    stagedSectionCollapsed: parsePersistedBoolean(
      value.stagedSectionCollapsed,
      defaultEpicState.stagedSectionCollapsed,
    ),
    changesSectionCollapsed: parsePersistedBoolean(
      value.changesSectionCollapsed,
      defaultEpicState.changesSectionCollapsed,
    ),
  };
}

interface GitPanelPersistedState {
  readonly stateByEpicId: Record<string, GitPanelEpicState>;
}

/**
 * v1 -> v2 migration. v1 persisted the per-epic selection as `selectedWorktree`
 * (`{ hostId, runningDir }`); v2 renamed it to `selectedRepo`
 * (`{ hostId, rootRunningDir, repoRoot }`). A v1 blob therefore has no
 * `selectedRepo` key, so without this a legacy per-epic object rehydrates with
 * `selectedRepo === undefined`, defeating the panel's `selectedRepo !== null`
 * guard (`undefined !== null`) and throwing on `selectedRepo.hostId`. Every
 * entry is rebuilt into the current shape and the dead `selectedWorktree` is
 * dropped.
 */
export function migrateGitPanelPersistedState(
  persisted: unknown,
): GitPanelPersistedState {
  if (!isRecord(persisted) || !isRecord(persisted.stateByEpicId)) {
    return { stateByEpicId: {} };
  }
  return {
    stateByEpicId: Object.fromEntries(
      Object.entries(persisted.stateByEpicId).map(([epicId, value]) => [
        epicId,
        migratePersistedEpicState(value),
      ]),
    ),
  };
}

export const GIT_PANEL_MIGRATION = {
  version: 2,
  migrate: (persisted: unknown) => migrateGitPanelPersistedState(persisted),
} satisfies PersistMigration;
