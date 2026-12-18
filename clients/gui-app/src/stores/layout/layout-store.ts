import { isRecord } from "@/lib/editor/prosemirror-json";
import { useMemo } from "react";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  LAYOUT_PERSIST_VERSION,
  migrateLayoutPersistedState,
  isLayoutPresetId,
  RAIL_DEFAULT_REVISION,
  railDefaultDue,
  storedRailDefaultRevision,
} from "./layout-persisted";
export { DEFAULT_LAYOUT_SNAPSHOT } from "./layout-persisted";
import { create } from "zustand";
import { createJSONStorage } from "zustand/middleware";
import { persistRouted } from "@/lib/persist/routed-persist";
import {
  appliedClearCount,
  desktopPreferencesBridged,
  initializeDesktopPreference,
  isPreferenceServed,
  preferenceStorage,
  subscribeAppliedClear,
} from "@/lib/persist/preference-storage";
import {
  migrateOnRead,
  type PersistMigration,
} from "@/lib/persist/migrate-on-read";
import { type LayoutArrangement } from "@/lib/layout/layout-arrangement";
import {
  normalizeArrangement,
  resolvePersistedArrangement,
} from "@/lib/layout/arrangement-persist";
import {
  areRailsEqual,
  DEFAULT_RAIL,
  RAIL_REGION_IDS,
  type RailEntry,
} from "@/lib/layout/rail";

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
  launchLegacyLayoutRecords,
  MISSING_LAYOUT_VERSION,
  readLegacyLayoutRecords,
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
   * The shipped rail's revision the record's rail was saved against
   * (`railDefaultDue`), persisted beside the snapshot and never part of it.
   * A read keeps the record's own value; only a write that changes the rail
   * raises it (`withRailRevision`).
   */
  readonly railDefaultRevision: number;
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

// Local Storage takes the ordinary Zustand migration on its first read.
const MISSING_LAYOUT_RECORD = JSON.stringify({
  state: {},
  version: MISSING_LAYOUT_VERSION,
});

let layoutRecordRead = false;

const layoutStorage = {
  getItem: (key: string): string | null => {
    if (
      desktopPreferencesBridged() &&
      !preferenceStorage.servesFromLocalStorage(key)
    ) {
      if (!layoutRecordRead && isPreferenceServed(key)) {
        layoutRecordRead = true;
        initializeDesktopPreference(key, LAYOUT_PERSIST_VERSION, () =>
          appliedClearCount() > 0
            ? DEFAULT_LAYOUT_SNAPSHOT
            : migrateLayoutPersistedState(
                {},
                MISSING_LAYOUT_VERSION,
                readLegacyLayoutRecords(),
              ),
        );
      }
      return preferenceStorage.getItem(key);
    }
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

/**
 * The revision a write saves beside a rail it sets: today's when the rail
 * changes, nothing otherwise.
 *
 * INVARIANT: revision 1 is only ever written together with a rail. The desktop
 * sends a write as a diff against what the store last read, and the rail it
 * read is already the one it draws, so an edit that leaves the rail alone
 * sends no rail. Saving the revision with such an edit would put "revision 1"
 * beside a record that may still hold the earlier shipped rail, and that rail
 * would come back on the next read. An edit that leaves the rail alone also
 * leaves another window's rail change alone.
 */
function withRailRevision(
  current: ReadonlyArray<RailEntry>,
  next: ReadonlyArray<RailEntry>,
): Partial<Pick<LayoutStoreState, "railDefaultRevision">> {
  return areRailsEqual(current, next)
    ? {}
    : { railDefaultRevision: RAIL_DEFAULT_REVISION };
}

const LAYOUT_MIGRATION = {
  version: LAYOUT_PERSIST_VERSION,
  migrate: (state, version) =>
    migrateLayoutPersistedState(state, version, launchLegacyLayoutRecords),
} satisfies PersistMigration;

export const useLayoutStore = create<LayoutStoreState>()(
  persistRouted(
    (set, get) => ({
      ...DEFAULT_LAYOUT_SNAPSHOT,
      railDefaultRevision: RAIL_DEFAULT_REVISION,
      // applyPreset, setRegionValues and clearRegionValues write values only:
      // they never change the rail, so they never touch its revision.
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
        const next = normalizeArrangement(arrangement);
        set({
          arrangement: next,
          ...withRailRevision(get().arrangement.rail, next.rail),
        });
      },
      replaceAll: (next) => {
        const arrangement = normalizeArrangement(next.arrangement);
        set({
          basePreset: next.basePreset,
          // Verbatim, because this is the seam Undo, Redo and Discard restore
          // a whole snapshot through: minimizing here would make a history
          // step that crosses a preset boundary lossy, which is the same
          // defect L-133 closed one level up.
          overrides: next.overrides,
          arrangement,
          ...withRailRevision(get().arrangement.rail, arrangement.rail),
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
      // build no longer has cannot reach a render path. Today's shipped rail
      // is drawn here, on every read, rather than written by `migrate`: the
      // record stays at a version an older build still reads, and keeps the
      // earlier shipped rail until a write changes the rail (`railDefaultDue`).
      merge: (persistedState, currentState) => {
        const persisted: Record<string, unknown> = isRecord(persistedState)
          ? persistedState
          : {};
        const basePreset = isLayoutPresetId(persisted.basePreset)
          ? persisted.basePreset
          : DEFAULT_LAYOUT_SNAPSHOT.basePreset;
        const stored = resolvePersistedArrangement(persisted.arrangement);
        const due = railDefaultDue(persisted);
        return {
          ...currentState,
          basePreset,
          overrides: resolvePersistedRecordOverrides(
            persisted.overrides,
            basePreset,
          ),
          arrangement: due ? { ...stored, rail: DEFAULT_RAIL } : stored,
          railDefaultRevision: storedRailDefaultRevision(persisted),
        };
      },
      partialize: (state) => ({
        basePreset: state.basePreset,
        overrides: state.overrides,
        arrangement: state.arrangement,
        railDefaultRevision: state.railDefaultRevision,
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

if (desktopPreferencesBridged()) {
  const rehydrate = () => useLayoutStore.persist.rehydrate();
  if (!isPreferenceServed(LAYOUT_PERSIST_KEY))
    void preferenceStorage.whenServed(LAYOUT_PERSIST_KEY).then(rehydrate);
  // The store has reset and can now write under the new Clear revision.
  subscribeAppliedClear(() => {
    if (appliedClearCount() === 0) return;
    layoutRecordRead = false;
    void rehydrate();
  });
}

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
