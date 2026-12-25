import type { Theme } from "@react-navigation/native";
import { getItem } from "expo-secure-store";
import { THEME_PRESETS, type ThemePreset } from "@/lib/theme-presets";
import type { ThemeDefinition } from "@/lib/themes/theme-definition";
import type { ThemeLibrary } from "@/lib/themes/theme-library-operations";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";
import {
  appColors,
  withContrast,
  type Appearance,
  type AppColors,
} from "./palette";

export type AppTheme = Omit<Theme, "colors"> & {
  readonly colors: Theme["colors"] & AppColors;
};

/** The themes this app draws by hand rather than from the shared palettes. */
export interface OwnThemes {
  readonly light: AppTheme;
  readonly dark: AppTheme;
  readonly amoled: AppTheme;
}

type Library = Pick<ThemeLibrary, "themes" | "selected" | "contrast"> & {
  readonly draft: ThemeDefinition | null;
};

// Where the choice between Neutral and Amoled was kept before the shared
// theme library held it.
function choiceBeforeLibrary(): ThemePreset {
  try {
    return getItem("lab.palette") === "amoled" ? "amoled" : "neutral";
  } catch {
    return "neutral";
  }
}
const darkDefault = choiceBeforeLibrary();

export interface PickedTheme {
  readonly id: string;
  readonly name: string;
  readonly preset: ThemePreset;
  /** Null for a built-in theme. */
  readonly saved: ThemeDefinition | null;
}

/** The theme chosen for a mode: one of the person's own, or a built-in. */
export function pickedTheme(
  { themes, selected }: Pick<ThemeLibrary, "themes" | "selected">,
  appearance: Appearance,
): PickedTheme {
  const id = selected[appearance];
  const saved = themes.find(
    (theme) => theme.id === id && theme.appearance === appearance,
  );
  if (saved !== undefined)
    return { id: saved.id, name: saved.name, preset: saved.base, saved };
  const builtIn =
    THEME_PRESETS.find((preset) => preset.id === id) ??
    THEME_PRESETS.find(
      (preset) =>
        preset.id === (appearance === "dark" ? darkDefault : "neutral"),
    );
  return {
    id: builtIn?.id ?? "neutral",
    name: builtIn?.label ?? "Neutral",
    preset: builtIn?.id ?? "neutral",
    saved: null,
  };
}

function build(
  library: Library,
  appearance: Appearance,
  own: OwnThemes,
): AppTheme {
  const base = own[appearance];
  const { preset, saved } = pickedTheme(library, appearance);
  const theme = library.draft ?? saved;
  const colors =
    theme !== null
      ? appColors(theme.base, appearance, theme.colors)
      : preset === "neutral"
        ? base.colors
        : preset === "amoled" && appearance === "dark"
          ? own.amoled.colors
          : appColors(preset, appearance, undefined);
  return {
    ...base,
    colors: withContrast({ ...base.colors, ...colors }, library.contrast),
  };
}

interface Built {
  readonly key: string;
  readonly theme: AppTheme;
}
const built: Record<Appearance, Built | null> = { light: null, dark: null };
let seen: {
  readonly library: Library;
  readonly themes: Partial<Record<Appearance, AppTheme>>;
} | null = null;

/** The same object until a color in it changes, so nothing redraws for less. */
function themeOf(
  library: Library,
  appearance: Appearance,
  own: OwnThemes,
): AppTheme {
  if (seen?.library !== library) seen = { library, themes: {} };
  const known = seen.themes[appearance];
  if (known !== undefined) return known;
  const { preset, saved } = pickedTheme(library, appearance);
  const theme = library.draft ?? saved;
  const key = JSON.stringify([
    theme?.base ?? preset,
    theme?.colors ?? null,
    library.contrast,
  ]);
  const last = built[appearance];
  const next =
    last?.key === key ? last : { key, theme: build(library, appearance, own) };
  built[appearance] = next;
  seen.themes[appearance] = next.theme;
  return next.theme;
}

/**
 * The theme to draw with in light or dark. A theme being edited shows at once,
 * in the mode it is for. `own` must be the same object on every call.
 */
export function useTheme(dark: boolean, own: OwnThemes): AppTheme {
  return useThemeLibraryStore((library) =>
    themeOf(
      library,
      library.draft?.appearance ?? (dark ? "dark" : "light"),
      own,
    ),
  );
}
