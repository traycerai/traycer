import { create } from "zustand";
import { persistKey, STORE_KEYS } from "@/lib/persist/keys";
import { preferenceStorage } from "@/lib/persist/preference-storage";
import type { ThemeDefinition } from "@/lib/themes/theme-definition";
import {
  EMPTY_THEME_LIBRARY,
  parseThemeLibrary,
  librarySchema,
  installThemes,
  saveThemes,
  selectTheme,
  themeFailureMessage,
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
    change: (library: ThemeLibrary) => ThemeLibrary,
    failure: string,
    reset: boolean,
  ): Promise<boolean> => {
    try {
      const revision = preferenceStorage.revision(key);
      if (revision === null) throw new Error(failure);
      const before = reset ? EMPTY_THEME_LIBRARY : readLibrary();
      const next = librarySchema.parse(change(before));
      const saved = await preferenceStorage.saveConfirmed(
        key,
        JSON.stringify(next),
        revision,
      );
      if (saved) {
        show();
        return true;
      }
    } catch (error) {
      set({ error: themeFailureMessage(error) ?? failure });
      return false;
    }
    set({ error: failure });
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
        () => EMPTY_THEME_LIBRARY,
        "The theme library could not be reset. Storage is unavailable.",
        true,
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
      const saved = await save(
        (library) => saveThemes(library, themes),
        SAVE_FAILED,
        false,
      );
      if (saved && get().draft === draft) set({ draft: null });
      return saved;
    },
    installThemes: (themes, replaceCollectionIds, expectedBaseline) =>
      save(
        (library) =>
          installThemes(
            library,
            themes,
            replaceCollectionIds,
            expectedBaseline,
          ),
        SAVE_FAILED,
        false,
      ),
    deleteTheme: (id) =>
      save(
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
        false,
      ),
    selectTheme: (appearance, id) =>
      save(
        (library) => selectTheme(library, appearance, id),
        SAVE_FAILED,
        false,
      ),
    setAppearancePreference: (preference) =>
      save((library) => ({ ...library, ...preference }), SAVE_FAILED, false),
    clearSelection: () =>
      save(
        (library) => ({ ...library, selected: { light: null, dark: null } }),
        SAVE_FAILED,
        false,
      ),
  };
});
