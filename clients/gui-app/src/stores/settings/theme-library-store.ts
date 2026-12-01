import { create } from "zustand";
import { z } from "zod";
import { persistKey, STORE_KEYS } from "@/lib/persist/keys";
import {
  onPreferenceLedgerReady,
  preferenceLedgerHeld,
  preferenceStorage,
} from "@/lib/persist/preference-storage";
import {
  ensureVisibleThemeBorders,
  themeDefinitionSchema,
  type ThemeDefinition,
} from "@/lib/themes/theme-definition";
import { THEME_PRESETS } from "@/lib/theme-presets";
import { getThemeImportConflicts } from "@/lib/themes/theme-library";

const librarySchema = z.object({
  version: z.literal(2),
  themes: z.array(themeDefinitionSchema).max(500),
  selected: z.object({
    light: z.string().nullable(),
    dark: z.string().nullable(),
  }),
  promptFontFamily: z.string().max(200).nullable().default(null),
  promptFontSize: z.number().min(10).max(24).default(14),
  fontLigatures: z.boolean().default(true),
  panelAnimations: z.boolean().default(true),
  panelAnimationDuration: z.number().min(0).max(500).default(100),
  contrast: z.number().min(70).max(130).default(100),
});
interface Library {
  version: 2;
  themes: ThemeDefinition[];
  selected: { light: string | null; dark: string | null };
  promptFontFamily: string | null;
  promptFontSize: number;
  fontLigatures: boolean;
  panelAnimations: boolean;
  panelAnimationDuration: number;
  contrast: number;
}
interface ThemeLibraryState extends Library {
  draft: ThemeDefinition | null;
  error: string | null;
  setDraft: (theme: ThemeDefinition | null) => void;
  cancelDraft: () => void;
  saveTheme: (theme: ThemeDefinition) => Promise<boolean>;
  saveThemes: (themes: ThemeDefinition[]) => Promise<boolean>;
  installThemes: (
    themes: ThemeDefinition[],
    replaceCollectionIds: string[],
    expectedBaseline: string | null,
  ) => Promise<boolean>;
  deleteTheme: (id: string) => Promise<boolean>;
  selectTheme: (
    appearance: "light" | "dark",
    id: string | null,
  ) => Promise<boolean>;
  clearSelection: () => Promise<boolean>;
  resetLibrary: () => Promise<boolean>;
  setAppearancePreference: (
    preference: Partial<
      Pick<
        Library,
        | "promptFontFamily"
        | "promptFontSize"
        | "fontLigatures"
        | "panelAnimations"
        | "panelAnimationDuration"
        | "contrast"
      >
    >,
  ) => Promise<boolean>;
}
const key = persistKey(STORE_KEYS.themeLibrary);
const emptyLibrary: Library = {
  version: 2,
  themes: [],
  selected: { light: null, dark: null },
  promptFontFamily: null,
  promptFontSize: 14,
  fontLigatures: true,
  panelAnimations: true,
  panelAnimationDuration: 100,
  contrast: 100,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * v1 -> v2: a VS Code theme imported before `theme-import.ts` started
 * repairing collapsed borders at import time (`ensureVisibleThemeBorders`)
 * is already sitting in `themes` with invisible canvas-border/border/input
 * tokens, and nothing else will ever repair it now that the applier no
 * longer does a second, apply-time pass. Runs once per rehydrate, gated on
 * the stored `version` below - a theme whose borders are already visible
 * comes back byte-identical (`ensureVisibleThemeBorders` returns no
 * overrides for it), so this is safe to run every time a v1 blob is read,
 * not just the first.
 */
function migrateLibraryBorders(themes: unknown): unknown {
  if (!Array.isArray(themes)) return themes;
  return themes.map((entry: unknown) => {
    const parsed = themeDefinitionSchema.safeParse(entry);
    if (!parsed.success) return entry;
    // Only a theme with a non-null `syntax` was ever imported from VS Code -
    // that is the provenance marker `createThemeFromPreset` hardcodes to
    // `null`. The repair targets imported themes whose borders collapsed
    // against Traycer's surfaces; Traycer's own presets sit intentionally
    // below the 1.3 floor for those tokens, so they must never be "repaired".
    if (parsed.data.syntax === null) return entry;
    const overrides = ensureVisibleThemeBorders(parsed.data.colors);
    if (Object.keys(overrides).length === 0) return entry;
    return {
      ...parsed.data,
      colors: { ...parsed.data.colors, ...overrides },
    } satisfies ThemeDefinition;
  });
}

function migrateLibraryToV2(value: unknown): unknown {
  if (!isRecord(value) || value.version !== 1) return value;
  return {
    ...value,
    version: 2,
    themes: migrateLibraryBorders(value.themes),
  };
}

function readLibrary(): Library {
  if (typeof window === "undefined") return emptyLibrary;
  const raw = preferenceStorage.getItem(key);
  if (raw === null) return emptyLibrary;
  try {
    return librarySchema.parse(migrateLibraryToV2(JSON.parse(raw)));
  } catch {
    throw new Error(
      "Your saved theme library could not be read. You can reset the library to start again. Resetting permanently deletes saved themes and restores the theme-related preferences listed in the confirmation.",
    );
  }
}
let initial: Library = emptyLibrary;
let initialError: string | null = null;
try {
  initial = readLibrary();
} catch (error) {
  initialError =
    error instanceof Error ? error.message : "Theme storage is unavailable.";
}

interface PendingChange {
  readonly change: (library: Library) => Library;
  /**
   * `false` for a change that replaces the library whatever it holds (the
   * reset), so it still saves over a stored library that cannot be read.
   */
  readonly readsLibrary: boolean;
  /** A change made during the ledger hold can reapply to a sibling's save. */
  readonly retryConflict: boolean;
  /** The error shown when the save is refused. */
  readonly failure: string;
  readonly resolve: (saved: boolean) => void;
}

const SAVE_FAILED = "Theme changes could not be saved.";

function prepareBatch(batch: readonly PendingChange[]): {
  readonly library: Library | null;
  readonly accepted: readonly PendingChange[];
  readonly refused: string | null;
} {
  let library: Library | null = null;
  let unreadable: string | null = null;
  try {
    library = readLibrary();
  } catch (error) {
    unreadable = error instanceof Error ? error.message : SAVE_FAILED;
  }
  const accepted: PendingChange[] = [];
  let refused: string | null = null;
  for (const item of batch) {
    if (item.readsLibrary && library === null) {
      refused = unreadable;
      item.resolve(false);
      continue;
    }
    try {
      library = librarySchema.parse(item.change(library ?? emptyLibrary));
      accepted.push(item);
    } catch (error) {
      refused = error instanceof Error ? error.message : item.failure;
      item.resolve(false);
    }
  }
  return { library, accepted, refused };
}

/**
 * Durable writes precede state changes: a change shows only once storage
 * confirms it is saved, so a full disk, or another window's change since
 * this one read the library, never masquerades as a saved theme.
 *
 * Changes are saved one batch at a time: what arrives while a save is out
 * waits, then all of it is applied to the library as that save left it and
 * saved together, so a window's own changes never refuse each other. A
 * library reset discards every change before it, so it is saved alone and
 * each side of it answers for its own save.
 *
 * A reset of the record (Settings' reset, from any window) discards every
 * change made before it that is still waiting: applied to the defaults, it
 * would write back a library the person cleared.
 */
export const useThemeLibraryStore = create<ThemeLibraryState>((set, get) => {
  let pending: PendingChange[] = [];
  let saving = false;
  let resetRevision = 0;
  const takeBatch = (): PendingChange[] => {
    const retryConflict = pending[0]?.retryConflict;
    const boundary = pending.findIndex(
      (item) => !item.readsLibrary || item.retryConflict !== retryConflict,
    );
    if (boundary === -1) return pending.splice(0);
    return pending.splice(0, Math.max(boundary, 1));
  };
  const saveBatch = async (batch: readonly PendingChange[]): Promise<void> => {
    const startedAt = resetRevision;
    const retryConflict = batch[0]?.retryConflict;
    let remaining = batch;
    let refused: string | null = null;
    for (;;) {
      const prepared = prepareBatch(remaining);
      const { library, accepted } = prepared;
      refused = prepared.refused ?? refused;
      const last = accepted.at(-1);
      if (last === undefined || library === null) {
        set({ error: refused });
        return;
      }
      const value = JSON.stringify(library);
      // oxlint-disable-next-line react-doctor/async-await-in-loop -- The reply installs the newer library before a retry reads it.
      const result = await (retryConflict
        ? preferenceStorage.saveConfirmedWithConflict(key, value)
        : preferenceStorage
            .saveConfirmed(key, value)
            .then((saved) => (saved ? "saved" : "refused")));
      const sameLifetime = startedAt === resetRevision;
      if (sameLifetime) {
        if (result === "conflict") {
          remaining = accepted;
          continue;
        }
        if (result === "saved") set({ ...library, error: refused });
        else set({ error: last.failure });
      }
      for (const item of accepted)
        item.resolve(sameLifetime && result === "saved");
      return;
    }
  };
  const drain = async (): Promise<void> => {
    saving = true;
    while (pending.length > 0 && !preferenceLedgerHeld()) {
      await saveBatch(takeBatch());
    }
    saving = false;
  };
  const update = (
    change: (library: Library) => Library,
    failure: string,
    readsLibrary: boolean,
  ): Promise<boolean> =>
    new Promise((resolve) => {
      pending.push({
        change,
        readsLibrary,
        retryConflict: readsLibrary && preferenceLedgerHeld(),
        failure,
        resolve,
      });
      if (!saving) void drain();
    });
  if (typeof window !== "undefined") {
    onPreferenceLedgerReady(() => {
      if (!saving) void drain();
    });
    preferenceStorage.subscribe(key, (notice) => {
      if (notice === "reset") {
        resetRevision += 1;
        const discarded = pending;
        pending = [];
        for (const item of discarded) item.resolve(false);
      }
      try {
        set({ ...readLibrary(), error: null });
      } catch {
        set({
          error:
            "The theme library changed in another window but could not be read.",
        });
      }
    });
  }
  return {
    ...initial,
    draft: null,
    error: initialError,
    resetLibrary: () => {
      const draft = get().draft;
      return update(
        () => emptyLibrary,
        "The theme library could not be reset. Storage is unavailable.",
        false,
      ).then((saved) => {
        if (saved && get().draft === draft) set({ draft: null });
        return saved;
      });
    },
    setDraft: (draft) => set({ draft }),
    cancelDraft: () => set({ draft: null }),
    saveTheme: (theme) => get().saveThemes([theme]),
    saveThemes: async (themes) => {
      const draft = get().draft;
      const saved = await update(
        (library) => {
          const selected = { ...library.selected };
          for (const theme of themes) selected[theme.appearance] = theme.id;
          return {
            ...library,
            themes: [
              ...library.themes.filter(
                (entry) => !themes.some((theme) => entry.id === theme.id),
              ),
              ...themes,
            ],
            selected,
          };
        },
        SAVE_FAILED,
        true,
      );
      if (saved && get().draft === draft) set({ draft: null });
      return saved;
    },
    installThemes: (themes, replaceCollectionIds, expectedBaseline) =>
      update(
        (library) => {
          if (
            expectedBaseline !== null &&
            JSON.stringify(
              getThemeImportConflicts(
                library.themes,
                themes,
                replaceCollectionIds,
              ),
            ) !== expectedBaseline
          ) {
            throw new Error(
              "These themes changed while you were reviewing them. Review the import again or save copies to keep those changes.",
            );
          }
          const ids = new Set(themes.map((theme) => theme.id));
          if (ids.size !== themes.length)
            throw new Error("Import one version of each theme at a time.");
          const collections = new Set(replaceCollectionIds);
          if (
            replaceCollectionIds.some(
              (id) => !themes.some((theme) => theme.collection?.id === id),
            )
          ) {
            throw new Error(
              "A replacement theme pack is missing from this import.",
            );
          }
          const nextThemes = [
            ...library.themes.filter(
              (theme) =>
                !ids.has(theme.id) &&
                !(theme.collection && collections.has(theme.collection.id)),
            ),
            ...themes,
          ];
          const selected = { ...library.selected };
          for (const appearance of ["light", "dark"] as const) {
            const id = selected[appearance];
            if (
              id &&
              library.themes.some((theme) => theme.id === id) &&
              !nextThemes.some(
                (theme) => theme.id === id && theme.appearance === appearance,
              )
            )
              selected[appearance] = null;
          }
          return { ...library, selected, themes: nextThemes };
        },
        SAVE_FAILED,
        true,
      ),
    deleteTheme: (id) =>
      update(
        (library) => ({
          ...library,
          themes: library.themes.filter((theme) => theme.id !== id),
          selected: {
            light:
              library.selected.light === id ? null : library.selected.light,
            dark: library.selected.dark === id ? null : library.selected.dark,
          },
        }),
        SAVE_FAILED,
        true,
      ),
    selectTheme: (appearance, id) =>
      update(
        (library) => {
          if (
            id !== null &&
            !THEME_PRESETS.some((preset) => preset.id === id) &&
            !library.themes.some(
              (theme) => theme.id === id && theme.appearance === appearance,
            )
          )
            throw new Error("This theme does not have that appearance.");
          return {
            ...library,
            selected: { ...library.selected, [appearance]: id },
          };
        },
        SAVE_FAILED,
        true,
      ),
    setAppearancePreference: (preference) =>
      update((library) => ({ ...library, ...preference }), SAVE_FAILED, true),
    clearSelection: () =>
      update(
        (library) => ({
          ...library,
          selected: { light: null, dark: null },
        }),
        SAVE_FAILED,
        true,
      ),
  };
});
