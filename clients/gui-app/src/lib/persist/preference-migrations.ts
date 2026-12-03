import { HARNESS_MEMORY_MIGRATION } from "@/stores/composer/composer-harness-memory-persisted";
import { RUN_SETTINGS_MIGRATION } from "@/stores/composer/composer-run-settings-persisted";
import { GIT_PANEL_MIGRATION } from "@/stores/epics/git-panel-persisted";
import {
  activeChatFilters,
  LEFT_PANEL_MIGRATION,
} from "@/stores/epics/left-panel-persisted";
import { PR_PANEL_MIGRATION } from "@/stores/epics/pr-panel-persisted";
import {
  LAYOUT_PERSIST_VERSION,
  migrateLayoutPersistedState,
} from "@/stores/layout/layout-persisted";
import { ONBOARDING_MIGRATION } from "@/stores/onboarding/onboarding-persisted";
import { WORKSPACE_FOLDERS_MIGRATION } from "@/stores/workspace/workspace-folders-persisted";
import { WORKTREE_INTENT_MIGRATION } from "@/stores/worktree/worktree-intent-memory-persisted";
import { isTerminalAgentStagingKey } from "@/stores/worktree/worktree-intent-staging-persisted";
import { isRecord } from "@/lib/editor/prosemirror-json";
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

/**
 * A Local Storage record without what only terminal agents used. It can carry
 * today's version, so no migration drops that, and an edit touches only the
 * fields the app still has.
 */
export function withoutTerminalAgentState(
  route: string,
  state: Record<string, unknown>,
): Record<string, unknown> {
  switch (route) {
    case "settings": {
      const { composerMode: _composerMode, ...kept } = state;
      return kept;
    }
    case "left-panel":
      return state.chatFilterByEpicId === undefined
        ? state
        : {
            ...state,
            chatFilterByEpicId: activeChatFilters(state.chatFilterByEpicId),
          };
    case "worktree-intent-staging":
      return isRecord(state.intentByKey)
        ? {
            ...state,
            intentByKey: Object.fromEntries(
              Object.entries(state.intentByKey).filter(
                ([key]) => !isTerminalAgentStagingKey(key),
              ),
            ),
          }
        : state;
    default:
      return state;
  }
}
