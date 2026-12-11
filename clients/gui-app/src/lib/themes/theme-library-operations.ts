import { z } from "zod";
import { isRecord } from "@/lib/editor/prosemirror-json";
import {
  ensureVisibleThemeBorders,
  themeDefinitionSchema,
  type ThemeDefinition,
} from "@/lib/themes/theme-definition";
import { THEME_PRESETS } from "@/lib/theme-presets";
import { getThemeImportConflicts } from "@/lib/themes/theme-library";

export const librarySchema = z.object({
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

export interface ThemeLibrary {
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

export type ThemeAppearancePreference = Partial<
  Pick<
    ThemeLibrary,
    | "promptFontFamily"
    | "promptFontSize"
    | "fontLigatures"
    | "panelAnimations"
    | "panelAnimationDuration"
    | "contrast"
  >
>;

export const EMPTY_THEME_LIBRARY: ThemeLibrary = {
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

export const THEME_LIBRARY_UNREADABLE =
  "Your saved theme library could not be read. You can reset the library to start again. Resetting permanently deletes saved themes and restores the theme-related preferences listed in the confirmation.";

/** Why a theme change does not apply to the live library, as main reports it. */
const THEME_REFUSALS = {
  "theme-unreadable": THEME_LIBRARY_UNREADABLE,
  "theme-appearance": "This theme does not have that appearance.",
  "theme-import-changed":
    "These themes changed while you were reviewing them. Review the import again or save copies to keep those changes.",
  "theme-import-duplicate": "Import one version of each theme at a time.",
  "theme-import-pack": "A replacement theme pack is missing from this import.",
} as const;

type ThemeRefusal = keyof typeof THEME_REFUSALS;

class ThemeRefused extends Error {
  constructor(code: ThemeRefusal) {
    super(THEME_REFUSALS[code]);
  }
}

export function themeFailureMessage(error: unknown): string | null {
  return error instanceof ThemeRefused ? error.message : null;
}

/**
 * v1 -> v2: a VS Code theme imported before `theme-import.ts` started
 * repairing collapsed borders at import time (`ensureVisibleThemeBorders`)
 * is already sitting in `themes` with invisible canvas-border/border/input
 * tokens, and nothing else will ever repair it now that the applier no
 * longer does a second, apply-time pass. Runs once per read, gated on the
 * stored `version` below - a theme whose borders are already visible comes
 * back byte-identical, so this is safe to run every time a v1 blob is read.
 */
function migrateLibraryBorders(themes: unknown): unknown {
  if (!Array.isArray(themes)) return themes;
  return themes.map((entry: unknown) => {
    const parsed = themeDefinitionSchema.safeParse(entry);
    if (!parsed.success) return entry;
    // Only a theme with a non-null `syntax` was ever imported from VS Code -
    // the provenance marker `createThemeFromPreset` hardcodes to `null`.
    // Traycer's own presets sit intentionally below the 1.3 floor for those
    // tokens, so they must never be "repaired".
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

/** The stored library, the empty one when there is none; throws when unreadable. */
export function parseThemeLibrary(value: unknown): ThemeLibrary {
  if (value === null) return EMPTY_THEME_LIBRARY;
  const parsed = librarySchema.safeParse(migrateLibraryToV2(value));
  if (!parsed.success) throw new ThemeRefused("theme-unreadable");
  return parsed.data;
}

export function saveThemes(
  library: ThemeLibrary,
  input: ThemeDefinition[],
): ThemeLibrary {
  const themes = z.array(themeDefinitionSchema).parse(input);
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
}

export function selectTheme(
  library: ThemeLibrary,
  appearance: "light" | "dark",
  id: string | null,
): ThemeLibrary {
  if (
    id !== null &&
    !THEME_PRESETS.some((preset) => preset.id === id) &&
    !library.themes.some(
      (theme) => theme.id === id && theme.appearance === appearance,
    )
  )
    throw new ThemeRefused("theme-appearance");
  return { ...library, selected: { ...library.selected, [appearance]: id } };
}

export function installThemes(
  library: ThemeLibrary,
  input: ThemeDefinition[],
  replaceCollectionIds: string[],
  expectedBaseline: string | null,
): ThemeLibrary {
  const themes = z.array(themeDefinitionSchema).parse(input);
  if (
    expectedBaseline !== null &&
    JSON.stringify(
      getThemeImportConflicts(library.themes, themes, [
        ...replaceCollectionIds,
      ]),
    ) !== expectedBaseline
  ) {
    throw new ThemeRefused("theme-import-changed");
  }
  const ids = new Set(themes.map((theme) => theme.id));
  if (ids.size !== themes.length)
    throw new ThemeRefused("theme-import-duplicate");
  const collections = new Set(replaceCollectionIds);
  if (
    replaceCollectionIds.some(
      (id) => !themes.some((theme) => theme.collection?.id === id),
    )
  ) {
    throw new ThemeRefused("theme-import-pack");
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
}
