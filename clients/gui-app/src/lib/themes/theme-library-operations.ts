import { z } from "zod";
import { isRecord } from "@/lib/editor/prosemirror-json";
import type { DevicePreferenceOperation } from "@traycer-clients/shared/device-preference-operations";
import {
  ensureVisibleThemeBorders,
  themeDefinitionSchema,
  type ThemeDefinition,
} from "@/lib/themes/theme-definition";
import { jsonValuesEqual } from "@/lib/json-values-equal";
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

const APPEARANCE_FIELDS = [
  "promptFontFamily",
  "promptFontSize",
  "fontLigatures",
  "panelAnimations",
  "panelAnimationDuration",
  "contrast",
] as const;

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
  "theme-selection-changed": "The chosen theme changed in the meantime.",
  "theme-import-duplicate": "Import one version of each theme at a time.",
  "theme-import-pack": "A replacement theme pack is missing from this import.",
  "theme-invalid": "Theme changes could not be saved.",
} as const;

type ThemeRefusal = keyof typeof THEME_REFUSALS;

class ThemeRefused extends Error {
  constructor(readonly code: ThemeRefusal) {
    super(THEME_REFUSALS[code]);
  }
}

/** The message for a refusal main reported, or `null` for one not about themes. */
export function themeRefusalMessage(refusal: string): string | null {
  for (const [code, message] of Object.entries(THEME_REFUSALS)) {
    if (code === refusal) return message;
  }
  return null;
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

type ThemeOperation = Extract<
  DevicePreferenceOperation,
  { kind: `theme-${string}` }
>;

export type ThemeOperationResult =
  | { readonly kind: "applied"; readonly library: ThemeLibrary }
  | { readonly kind: "refused"; readonly reason: ThemeRefusal };

function refusalOf(error: unknown): ThemeRefusal {
  return error instanceof ThemeRefused ? error.code : "theme-invalid";
}

function change(library: ThemeLibrary, operation: ThemeOperation): unknown {
  switch (operation.kind) {
    case "theme-reset":
      return EMPTY_THEME_LIBRARY;
    case "theme-save": {
      const themes = z.array(themeDefinitionSchema).parse(operation.themes);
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
    case "theme-install": {
      const installed = installThemes(library, operation);
      const { select } = operation;
      if (select === undefined) return installed;
      if (!jsonValuesEqual(library.selected, select.from))
        throw new ThemeRefused("theme-selection-changed");
      return chooseTheme(
        chooseTheme(installed, "light", select.to.light),
        "dark",
        select.to.dark,
      );
    }
    case "theme-delete":
      return {
        ...library,
        themes: library.themes.filter((theme) => theme.id !== operation.id),
        selected: {
          light:
            library.selected.light === operation.id
              ? null
              : library.selected.light,
          dark:
            library.selected.dark === operation.id
              ? null
              : library.selected.dark,
        },
      };
    case "theme-select":
      return chooseTheme(library, operation.appearance, operation.id);
    case "theme-clear-selection":
      return { ...library, selected: { light: null, dark: null } };
    case "theme-appearance": {
      const next: Record<string, unknown> = { ...library };
      for (const field of APPEARANCE_FIELDS) {
        if (Object.hasOwn(operation.preference, field)) {
          next[field] = operation.preference[field];
        }
      }
      return next;
    }
  }
}

function chooseTheme(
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

/** At most 100 characters, as every theme's name. */
function nameOnThisDevice(name: string): string {
  const suffix = " (this device)";
  return `${name.slice(0, 100 - suffix.length)}${suffix}`;
}

/** The saved themes that `themes` write over and `keep` keeps, renamed. */
function keptThemes(
  library: ThemeLibrary,
  themes: readonly ThemeDefinition[],
  keep: Extract<ThemeOperation, { kind: "theme-install" }>["keep"],
): ThemeDefinition[] {
  if (keep === undefined) return [];
  return library.themes.flatMap((theme) => {
    const next = themes.find(({ id }) => id === theme.id);
    if (
      next === undefined ||
      !Object.hasOwn(keep.ids, theme.id) ||
      [next, ...keep.agreed].some((known) => jsonValuesEqual(known, theme))
    )
      return [];
    const { collection: _pack, ...own } = theme;
    return [
      {
        ...own,
        id: keep.ids[theme.id],
        name: nameOnThisDevice(theme.name),
      },
    ];
  });
}

function installThemes(
  library: ThemeLibrary,
  operation: Extract<ThemeOperation, { kind: "theme-install" }>,
): ThemeLibrary {
  const themes = z.array(themeDefinitionSchema).parse(operation.themes);
  const { replaceCollectionIds, expectedBaseline } = operation;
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
    ...keptThemes(library, themes, operation.keep),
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

/**
 * Apply one theme change to the live library. A library that cannot be read
 * takes only the reset, which replaces it whatever it holds.
 */
export function applyThemeLibraryOperation(
  stored: unknown,
  operation: ThemeOperation,
): ThemeOperationResult {
  let library: ThemeLibrary;
  try {
    library = parseThemeLibrary(stored);
  } catch {
    if (operation.kind !== "theme-reset") {
      return { kind: "refused", reason: "theme-unreadable" };
    }
    library = EMPTY_THEME_LIBRARY;
  }
  try {
    return {
      kind: "applied",
      library: librarySchema.parse(change(library, operation)),
    };
  } catch (error) {
    return { kind: "refused", reason: refusalOf(error) };
  }
}
