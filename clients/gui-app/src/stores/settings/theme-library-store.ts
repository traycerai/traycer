import { create } from "zustand";
import type { DevicePreferenceOperation } from "@traycer-clients/shared/device-preference-operations";
import { persistKey, STORE_KEYS } from "@/lib/persist/keys";
import {
  LIFETIME_ENDED,
  preferenceStorage,
} from "@/lib/persist/preference-storage";
import type { ThemeDefinition } from "@/lib/themes/theme-definition";
import {
  EMPTY_THEME_LIBRARY,
  parseThemeLibrary,
  themeRefusalMessage,
  type ThemeAppearancePreference,
  type ThemeLibrary,
} from "@/lib/themes/theme-library-operations";

interface ThemeLibraryState extends ThemeLibrary {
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
  /**
   * Installs `themes` and chooses `to` in one save, unless something else than
   * `from` is chosen by then. The theme open in the editor stays open. A saved
   * theme that one of `themes` would write over stays as a copy, unless it is
   * in `agreed`.
   */
  adoptThemes: (
    themes: ThemeDefinition[],
    from: ThemeLibrary["selected"],
    to: ThemeLibrary["selected"],
    agreed: readonly ThemeDefinition[],
  ) => Promise<boolean>;
  deleteTheme: (id: string) => Promise<boolean>;
  selectTheme: (
    appearance: "light" | "dark",
    id: string | null,
  ) => Promise<boolean>;
  clearSelection: () => Promise<boolean>;
  resetLibrary: () => Promise<boolean>;
  setAppearancePreference: (
    preference: ThemeAppearancePreference,
  ) => Promise<boolean>;
}
const key = persistKey(STORE_KEYS.themeLibrary);

/** The library record is the library itself: it has no persist version. */
const LIBRARY_RECORD_VERSION = 0;

const SAVE_FAILED = "Theme changes could not be saved.";

function readLibrary(): ThemeLibrary {
  if (typeof window === "undefined") return EMPTY_THEME_LIBRARY;
  const raw = preferenceStorage.getItem(key);
  if (raw === null) return EMPTY_THEME_LIBRARY;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = undefined;
  }
  return parseThemeLibrary(parsed);
}
let initial: ThemeLibrary = EMPTY_THEME_LIBRARY;
let initialError: string | null = null;
try {
  initial = readLibrary();
} catch (error) {
  initialError =
    error instanceof Error ? error.message : "Theme storage is unavailable.";
}

/**
 * Durable writes precede state changes: a change shows only once storage
 * confirms it is saved, so a full disk never masquerades as a saved theme.
 *
 * Each change is a named operation the main process applies to the library
 * as it is then, so another window's change since this one read the library
 * is kept, not refused. One window's changes apply in the order made. A
 * record that cannot take the write yet keeps the change waiting; a clear or
 * a reset of the record ends it.
 */
export const useThemeLibraryStore = create<ThemeLibraryState>((set, get) => {
  const show = (): void => {
    try {
      set({ ...readLibrary(), error: null });
    } catch {
      set({
        error:
          "The theme library changed in another window but could not be read.",
      });
    }
  };
  const save = async (
    operation: DevicePreferenceOperation,
    failure: string,
  ): Promise<boolean> => {
    const result = await preferenceStorage.saveOperation(
      key,
      LIBRARY_RECORD_VERSION,
      operation,
    );
    if (result.saved) {
      show();
      return true;
    }
    if (
      result.refusal === LIFETIME_ENDED ||
      result.refusal === "theme-selection-changed"
    ) {
      // The library was cleared, reset or given another choice since: it shows
      // that, with no error.
      show();
      return false;
    }
    set({ error: themeRefusalMessage(result.refusal) ?? failure });
    return false;
  };
  if (typeof window !== "undefined") {
    preferenceStorage.subscribe(key, () => {
      show();
    });
  }
  return {
    ...initial,
    draft: null,
    error: initialError,
    resetLibrary: () => {
      const draft = get().draft;
      return save(
        { kind: "theme-reset" },
        "The theme library could not be reset. Storage is unavailable.",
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
      const saved = await save({ kind: "theme-save", themes }, SAVE_FAILED);
      if (saved && get().draft === draft) set({ draft: null });
      return saved;
    },
    installThemes: (themes, replaceCollectionIds, expectedBaseline) =>
      save(
        {
          kind: "theme-install",
          themes,
          replaceCollectionIds,
          expectedBaseline,
        },
        SAVE_FAILED,
      ),
    adoptThemes: (themes, from, to, agreed) =>
      save(
        {
          kind: "theme-install",
          themes,
          replaceCollectionIds: [],
          expectedBaseline: null,
          select: { from, to },
          keep: {
            agreed: [...agreed],
            ids: Object.fromEntries(
              themes.map(({ id }) => [id, crypto.randomUUID()]),
            ),
          },
        },
        SAVE_FAILED,
      ),
    deleteTheme: (id) => save({ kind: "theme-delete", id }, SAVE_FAILED),
    selectTheme: (appearance, id) =>
      save({ kind: "theme-select", appearance, id }, SAVE_FAILED),
    setAppearancePreference: (preference) =>
      save({ kind: "theme-appearance", preference }, SAVE_FAILED),
    clearSelection: () => save({ kind: "theme-clear-selection" }, SAVE_FAILED),
  };
});
