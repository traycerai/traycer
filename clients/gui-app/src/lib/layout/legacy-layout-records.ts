// The leaf `keys` module rather than the `@/lib/persist` barrel, deliberately.
// The barrel re-exports `wipe.ts`, whose graph reaches the layout store, so
// importing it here would put THIS module in a cycle with the very store whose
// module body calls it - and the capture below would then be in its temporal
// dead zone at the moment the carry ran. `keys.ts` imports nothing, so it
// cannot form a cycle, and the key is still the one shared builder's.
import { persistKey, STORE_KEYS } from "@/lib/persist/keys";
// Imports only the leaf key list, so it cannot form that cycle either.
import {
  desktopPreferencesBridged,
  preferenceStorage,
} from "@/lib/persist/preference-storage";

import {
  MISSING_LAYOUT_VERSION,
  SHIPPED_LAYOUT_VERSION,
} from "@/lib/persist/layout-record-versions";
export { MISSING_LAYOUT_VERSION } from "@/lib/persist/layout-record-versions";

const LEGACY_FIELDS = {
  settings: [
    "homeTabEnabled",
    "chatTurnMinimapSide",
    "contextIndicatorStyle",
    "pinContextUsageBreakdown",
    "pinnedContextBreakdownFields",
    "taskTabLayout",
    "navigatorResourceMetrics",
    "showGlobalResourceMonitor",
  ],
  leftPanel: ["panelVisibilityOverrideById", "panelGroups"],
} as const;

// Capture before the store modules hydrate, since a web or mobile migration
// can rewrite their records during hydration.
const SETTINGS_RECORD = readPersistedState(persistKey(STORE_KEYS.settings));
const LEFT_PANEL_RECORD = readPersistedState(persistKey(STORE_KEYS.leftPanel));

/** The settings record as it was on this launch, or `{}`. */
export function legacySettingsRecord(): Record<string, unknown> {
  return SETTINGS_RECORD ?? {};
}

/** The sidebar record as it was on this launch, or `{}`. */
export function legacyLeftPanelRecord(): Record<string, unknown> {
  return LEFT_PANEL_RECORD ?? {};
}

/**
 * Whether this launch found either record at all. Every build before the
 * layout store wrote both on its first launch, so with no layout record
 * (version 0) this is what tells an install that ran one of those builds from
 * a fresh install, which has nothing anywhere.
 */
export function legacyRecordsPresent(): boolean {
  return SETTINGS_RECORD !== null || LEFT_PANEL_RECORD !== null;
}

/** Keep the desktop migration inputs on ordinary edits until layout owns them. */
export function retainLegacyLayoutFields(
  source: keyof typeof LEGACY_FIELDS,
): Record<string, unknown> {
  if (!desktopPreferencesBridged()) return {};
  const layoutVersion = readPersistedRecord(
    persistKey(STORE_KEYS.layout),
  )?.version;
  if (
    typeof layoutVersion === "number" &&
    layoutVersion !== MISSING_LAYOUT_VERSION &&
    layoutVersion !== SHIPPED_LAYOUT_VERSION
  ) {
    return {};
  }

  // Read the current record so a reset cannot restore this launch's snapshot.
  const state = readPersistedState(persistKey(STORE_KEYS[source]));
  if (state === null) return {};
  return Object.fromEntries(
    LEGACY_FIELDS[source]
      .filter((key) => Object.hasOwn(state, key))
      .map((key) => [key, state[key]]),
  );
}

function readPersistedState(name: string): Record<string, unknown> | null {
  const state = readPersistedRecord(name)?.state;
  return isRecord(state) ? state : null;
}

function readPersistedRecord(name: string): Record<string, unknown> | null {
  try {
    const raw = preferenceStorage.getItem(name);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
