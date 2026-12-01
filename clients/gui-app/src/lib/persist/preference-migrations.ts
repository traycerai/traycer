import { HARNESS_MEMORY_MIGRATION } from "@/stores/composer/composer-harness-memory-persisted";
import { RUN_SETTINGS_MIGRATION } from "@/stores/composer/composer-run-settings-persisted";
import { GIT_PANEL_MIGRATION } from "@/stores/epics/git-panel-persisted";
import { LEFT_PANEL_MIGRATION } from "@/stores/epics/left-panel-persisted";
import { PR_PANEL_MIGRATION } from "@/stores/epics/pr-panel-persisted";
import {
  LAYOUT_PERSIST_VERSION,
  migrateLayoutPersistedState,
} from "@/stores/layout/layout-persisted";
import { ONBOARDING_MIGRATION } from "@/stores/onboarding/onboarding-persisted";
import { WORKSPACE_FOLDERS_MIGRATION } from "@/stores/workspace/workspace-folders-persisted";
import { WORKTREE_INTENT_MIGRATION } from "@/stores/worktree/worktree-intent-memory-persisted";
import type { PersistMigration } from "./migrate-on-read";
const migrations = new Map<string, PersistMigration>([
  ["composer-harness-memory", HARNESS_MEMORY_MIGRATION],
  ["composer-run-settings", RUN_SETTINGS_MIGRATION],
  ["git-panel", GIT_PANEL_MIGRATION],
  ["left-panel", LEFT_PANEL_MIGRATION],
  ["onboarding", ONBOARDING_MIGRATION],
  ["pr-panel", PR_PANEL_MIGRATION],
  ["workspace-folders", WORKSPACE_FOLDERS_MIGRATION],
  ["worktree-intent-memory", WORKTREE_INTENT_MIGRATION],
]);

export function migratePreferenceState(
  route: string,
  state: unknown,
  versions: { readonly from: number; readonly to: number },
  sources: {
    readonly settings: Record<string, unknown> | null;
    readonly leftPanel: Record<string, unknown> | null;
  },
): unknown {
  const { from, to } = versions;
  if (from === to) return state;
  if (route === "layout" && to === LAYOUT_PERSIST_VERSION) {
    return migrateLayoutPersistedState(state, from, {
      present: sources.settings !== null || sources.leftPanel !== null,
      settings: sources.settings ?? {},
      leftPanel: sources.leftPanel ?? {},
    });
  }
  const migration = migrations.get(route);
  return migration?.version === to ? migration.migrate(state, from) : state;
}
