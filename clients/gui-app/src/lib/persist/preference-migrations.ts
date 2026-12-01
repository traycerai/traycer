import { HARNESS_MEMORY_MIGRATION } from "@/stores/composer/composer-harness-memory-persisted";
import {
  COMPOSER_RUN_SETTINGS_EPIC_CAP,
  epicHostKey,
  hostIdOfKey,
  RUN_SETTINGS_MIGRATION,
} from "@/stores/composer/composer-run-settings-persisted";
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
import {
  isFieldRecord,
  type PreferenceEdit,
  type PreferenceFieldRecord,
  type PreferenceFieldValue,
} from "@traycer-clients/shared/preference-field-edits";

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

function clearComposerRunSettings(
  state: PreferenceFieldRecord,
  epics: Record<string, PreferenceFieldValue>,
  clear: NonNullable<PreferenceEdit["clearRunSettings"]>,
): PreferenceFieldRecord {
  let next: PreferenceFieldRecord;
  const ids = new Set(clear.epicIds);
  const legacyEpics = isFieldRecord(state.legacyEpicRunSettingsByEpicId)
    ? state.legacyEpicRunSettingsByEpicId
    : {};
  const { hostId } = clear;
  if (hostId === null) {
    next = {
      ...state,
      legacyEpicRunSettingsByEpicId: Object.fromEntries(
        Object.entries(legacyEpics).filter(([id]) => !ids.has(id)),
      ),
    };
  } else {
    for (const [id, entry] of Object.entries(legacyEpics)) {
      const key = epicHostKey(id, hostId);
      if (!Object.hasOwn(epics, key)) epics[key] = entry;
    }
    const global = isFieldRecord(state.globalLastRunSettingsByHostId)
      ? state.globalLastRunSettingsByHostId
      : {};
    const legacyGlobal = state.legacyGlobalLastRunSettings;
    next = {
      ...state,
      globalLastRunSettingsByHostId:
        !isFieldRecord(legacyGlobal) || Object.hasOwn(global, hostId)
          ? global
          : { ...global, [hostId]: legacyGlobal },
      legacyEpicRunSettingsByEpicId: {},
      legacyGlobalLastRunSettings: null,
    };
  }
  for (const key of Object.keys(epics)) {
    const keyHost = hostIdOfKey(key);
    if (hostId !== null && keyHost !== hostId) continue;
    const id = keyHost === null ? key : key.slice(0, key.indexOf(" "));
    if (ids.has(id)) delete epics[key];
  }
  return next;
}

export function finishComposerRunSettingsEdit(
  state: PreferenceFieldRecord,
  edit: PreferenceEdit,
): PreferenceFieldRecord {
  const original = isFieldRecord(state.epicRunSettingsByEpicHost)
    ? state.epicRunSettingsByEpicHost
    : {};
  const epics = { ...original };
  const clear = edit.clearRunSettings;
  const affectedHosts = new Set<string>();
  if (clear !== undefined && clear.hostId !== null)
    affectedHosts.add(clear.hostId);
  const next =
    clear === undefined ? state : clearComposerRunSettings(state, epics, clear);
  for (const field of edit.fields) {
    if (field.path[0] !== "epicRunSettingsByEpicHost" || field.path.length < 2)
      continue;
    const hostId = hostIdOfKey(field.path[1]);
    if (hostId !== null) affectedHosts.add(hostId);
  }
  for (const hostId of affectedHosts) {
    const entries = Object.entries(epics).filter(
      ([key]) => hostIdOfKey(key) === hostId,
    );
    const at = (value: unknown): number =>
      isFieldRecord(value) && typeof value.updatedAt === "number"
        ? value.updatedAt
        : 0;
    entries.sort(([, a], [, b]) => at(b) - at(a));
    for (const [key] of entries.slice(COMPOSER_RUN_SETTINGS_EPIC_CAP))
      delete epics[key];
  }
  return { ...next, epicRunSettingsByEpicHost: epics };
}
