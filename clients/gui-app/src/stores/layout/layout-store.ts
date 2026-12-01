import { isRecord } from "@/lib/editor/prosemirror-json";
import { useMemo } from "react";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  LAYOUT_PERSIST_VERSION,
  migrateLayoutPersistedState,
  isLayoutPresetId,
} from "./layout-persisted";
export { DEFAULT_LAYOUT_SNAPSHOT } from "./layout-persisted";
import { create } from "zustand";
import { createJSONStorage } from "zustand/middleware";
import { persistRouted } from "@/lib/persist/routed-persist";
import { preferenceStorage } from "@/lib/persist/preference-storage";
import {
  migrateOnRead,
  type PersistMigration,
} from "@/lib/persist/migrate-on-read";
import { type LayoutArrangement } from "@/lib/layout/layout-arrangement";
import {
  normalizeArrangement,
  resolvePersistedArrangement,
} from "@/lib/layout/arrangement-persist";
import { RAIL_REGION_IDS } from "@/lib/layout/rail";

import {
  type LayoutOverrides,
  type LayoutValues,
} from "@/lib/layout/layout-values";
import {
  PRESET_VALUES,
  type LayoutPresetId,
} from "@/lib/layout/layout-presets";
import {
  resolvePersistedOverrides,
  resolvePersistedRecordOverrides,
} from "@/lib/layout/layout-values-persist";
import {
  legacyLeftPanelRecord,
  legacyRecordsPresent,
  legacySettingsRecord,
  MISSING_LAYOUT_VERSION,
} from "@/lib/layout/legacy-layout-records";
import type {
  LayoutSnapshot,
  LayoutValuePatches,
} from "@/lib/layout/layout-snapshot";
import type { RegionId } from "@/lib/layout/region-id";
import {
  basePersistOptions,
  installCrossWindowRehydrate,
  persistKey,
  STORE_KEYS,
} from "@/lib/persist";

/**
 * The one store the layout editor writes and every chrome surface reads
 * (L-21): the last-applied preset, the user's own per-region delta on top of
 * it and where things live - the {@link LayoutSnapshot} triple, plus the
 * writers for it. Which values are a CHANGE is answered by difference against
 * the last-applied preset (`layout-diff.ts`).
 */
export interface LayoutStoreState extends LayoutSnapshot {
  /**
   * Every display value replaced by the preset's, the arrangement and the
   * panels the rail shows untouched: the rest of the delta is cleared and
   * `basePreset` becomes the last-applied preset.
   */
  readonly applyPreset: (preset: LayoutPresetId) => void;
  readonly setRegionValues: <K extends RegionId>(
    region: K,
    patch: Partial<LayoutValues[K]>,
  ) => void;
  /**
   * Those keys taken OUT of one region's delta, which is what a revert is:
   * the value falls back to the last-applied preset's.
   */
  readonly clearRegionValues: (
    region: RegionId,
    keys: ReadonlyArray<string>,
  ) => void;
  readonly setArrangement: (arrangement: LayoutArrangement) => void;
  readonly replaceAll: (next: LayoutSnapshot) => void;
}

/** The panels the user has shown or hidden, which no preset decides. */
function railOverrides(overrides: LayoutOverrides): LayoutOverrides {
  return Object.fromEntries(
    RAIL_REGION_IDS.flatMap((region) => {
      const patch = overrides[region];
      return patch === undefined ? [] : [[region, patch]];
    }),
  );
}

const LAYOUT_PERSIST_KEY = persistKey(STORE_KEYS.layout);

/**
 * A launch that finds no layout record at all reads version 0, so it takes
 * the same translation every stored version takes, which is why no "carry
 * done" flag exists.
 *
 * It is a read, never a write: a record that exists, whatever it holds, is
 * left for `migrate` to read, and nothing written here can stand in for a
 * record another window or an import is still delivering. It answers only
 * the store's first read, at this launch's hydration: a record gone later
 * (a reset, a delete) is gone, and rebuilding it from the legacy records
 * this launch captured would bring back what was cleared.
 *
 * On the desktop the translation is never written back (`migrateOnRead`):
 * the first real edit writes.
 */
const MISSING_LAYOUT_RECORD = JSON.stringify({
  state: {},
  version: MISSING_LAYOUT_VERSION,
});

let layoutRecordRead = false;

const layoutStorage = {
  getItem: (key: string): string | null => {
    const record = preferenceStorage.getItem(key);
    const first = !layoutRecordRead;
    layoutRecordRead = true;
    if (record !== null || !first) return record;
    return MISSING_LAYOUT_RECORD;
  },
  setItem: (key: string, value: string): void => {
    preferenceStorage.setItem(key, value);
  },
  removeItem: (key: string): void => {
    preferenceStorage.removeItem(key);
  },
};

const LAYOUT_MIGRATION = {
  version: LAYOUT_PERSIST_VERSION,
  migrate: (state, version) =>
    migrateLayoutPersistedState(state, version, {
      present: legacyRecordsPresent(),
      settings: legacySettingsRecord(),
      leftPanel: legacyLeftPanelRecord(),
    }),
} satisfies PersistMigration;

export const useLayoutStore = create<LayoutStoreState>()(
  persistRouted(
    (set, get) => ({
      ...DEFAULT_LAYOUT_SNAPSHOT,
      applyPreset: (basePreset) => {
        // Re-applying the untouched current preset writes nothing: a set here
        // would still persist and rehydrate every other window.
        const current = get();
        const overrides = railOverrides(current.overrides);
        if (
          current.basePreset === basePreset &&
          Object.keys(current.overrides).length ===
            Object.keys(overrides).length
        )
          return;
        set({ basePreset, overrides });
      },
      setRegionValues: (region, patch) => {
        set(nextOverrides(get(), { [region]: patch }));
      },
      clearRegionValues: (region, keys) => {
        const next = clearedOverrides(get(), { [region]: keys });
        if (next !== null) set(next);
      },
      setArrangement: (arrangement) => {
        set({ arrangement: normalizeArrangement(arrangement) });
      },
      replaceAll: (next) => {
        set({
          basePreset: next.basePreset,
          // Verbatim, because this is the seam Undo, Redo and Discard restore
          // a whole snapshot through: minimizing here would make a history
          // step that crosses a preset boundary lossy, which is the same
          // defect L-133 closed one level up.
          overrides: next.overrides,
          arrangement: normalizeArrangement(next.arrangement),
        });
      },
    }),
    {
      ...basePersistOptions(LAYOUT_PERSIST_KEY),
      ...LAYOUT_MIGRATION,
      storage: createJSONStorage(() =>
        migrateOnRead(layoutStorage, LAYOUT_MIGRATION),
      ),
      // Field by field against the defaults, like every resolver in this app:
      // a corrupt arrangement cannot reach the values, and a value union this
      // build no longer has cannot reach a render path.
      merge: (persistedState, currentState) => {
        const persisted: Record<string, unknown> = isRecord(persistedState)
          ? persistedState
          : {};
        const basePreset = isLayoutPresetId(persisted.basePreset)
          ? persisted.basePreset
          : DEFAULT_LAYOUT_SNAPSHOT.basePreset;
        return {
          ...currentState,
          basePreset,
          overrides: resolvePersistedRecordOverrides(
            persisted.overrides,
            basePreset,
          ),
          arrangement: resolvePersistedArrangement(persisted.arrangement),
        };
      },
      partialize: (state) => ({
        basePreset: state.basePreset,
        overrides: state.overrides,
        arrangement: state.arrangement,
      }),
    },
  ),
);

/**
 * One or more regions' keys taken back OUT of the delta, through that same
 * resolver - which is also what drops a region entirely once nothing of it is
 * left.
 *
 * `null` rather than an unchanged object when no named region holds a delta at
 * all: the resolver mints a fresh object every call, so a `set` on that path
 * would notify every subscriber for a revert that reverted nothing.
 */
function clearedOverrides(
  state: LayoutSnapshot,
  keysByRegion: Readonly<Record<string, ReadonlyArray<string> | undefined>>,
): Pick<LayoutSnapshot, "overrides"> | null {
  const merged: Record<string, unknown> = { ...state.overrides };
  let touched = false;
  for (const [region, keys] of Object.entries(keysByRegion)) {
    const current = merged[region];
    if (keys === undefined || !isRecord(current)) continue;
    const kept: Record<string, unknown> = { ...current };
    for (const key of keys) delete kept[key];
    merged[region] = kept;
    touched = true;
  }
  if (!touched) return null;
  return { overrides: resolvePersistedOverrides(merged) };
}

/**
 * One or more regions' patches merged into the delta, through the SAME total
 * resolver a rehydrate runs.
 *
 * The resolver on the write path is what makes the registry's stringly-typed
 * control seam sound about the VALUE as well as the key (G1-08): a registry
 * typo like `"ringonly"` cannot reach the store, be drawn from a default
 * branch for a session and then vanish on the next launch when the read-side
 * resolver drops it. Write and read are now the same parse.
 */
function nextOverrides(
  state: LayoutSnapshot,
  patches: LayoutValuePatches,
): Pick<LayoutSnapshot, "overrides"> {
  const merged: Record<string, unknown> = { ...state.overrides };
  for (const [region, patch] of Object.entries(patches)) {
    const current = merged[region];
    merged[region] = { ...(isRecord(current) ? current : {}), ...patch };
  }
  return { overrides: resolvePersistedOverrides(merged) };
}

/**
 * Another window's layout write reaches this one live (L-32): every surface
 * this store drives is read at first paint, so a window that hydrated before
 * the write has to be told.
 */
installCrossWindowRehydrate(useLayoutStore, LAYOUT_PERSIST_KEY);

/** The persisted triple, for the seams that hold a snapshot rather than subscribe. */
export function getLayoutSnapshot(): LayoutSnapshot {
  const state = useLayoutStore.getState();
  return {
    basePreset: state.basePreset,
    overrides: state.overrides,
    arrangement: state.arrangement,
  };
}

/**
 * The persisted triple as one subscribed value, for the editor's own surfaces.
 *
 * Three selectors rather than one returning `{ ... }`: a selector that
 * allocates defeats `useSyncExternalStore`'s caching and free-runs the
 * component (React's "getSnapshot should be cached" loop). The `useMemo` is
 * what makes the RESULT stable for a consumer that passes it on.
 */
export function useLayoutSnapshot(): LayoutSnapshot {
  const basePreset = useLayoutStore((state) => state.basePreset);
  const overrides = useLayoutStore((state) => state.overrides);
  const arrangement = useLayoutStore((state) => state.arrangement);
  return useMemo(
    () => ({ basePreset, overrides, arrangement }),
    [basePreset, overrides, arrangement],
  );
}

/**
 * Non-hook read of the Home tab, for the framework-free seams that gate on it
 * (route guards, the tab command coordinator, the keybinding dispatcher).
 */
export function isHomeTabEnabled(): boolean {
  const state = useLayoutStore.getState();
  return (
    (state.overrides.homeTab?.shown ??
      PRESET_VALUES[state.basePreset].homeTab.shown) === "shown"
  );
}

/**
 * Non-hook read of Thinking's Shown, for the lazy transcript projections (Find,
 * a block reveal) that must group runs exactly as the renderer does.
 */
export function isThinkingShown(): boolean {
  const state = useLayoutStore.getState();
  return (
    (state.overrides.thinking?.shown ??
      PRESET_VALUES[state.basePreset].thinking.shown) === "shown"
  );
}
