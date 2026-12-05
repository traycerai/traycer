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
export const launchLegacyLayoutRecords = readLegacyLayoutRecords();

/**
 * Older builds wrote these records before a layout record existed. On
 * desktop the first authoritative read can be later than module evaluation.
 */
export function readLegacyLayoutRecords() {
  const settings = readPersistedState(persistKey(STORE_KEYS.settings));
  const leftPanel = readPersistedState(persistKey(STORE_KEYS.leftPanel));
  return {
    present: settings !== null || leftPanel !== null,
    settings: settings ?? {},
    leftPanel: leftPanel ?? {},
  };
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
