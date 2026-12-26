import { useShallow } from "zustand/react/shallow";
import type { AppearanceSectionId } from "@/components/settings/appearance/appearance-sections";
import { APPEARANCE } from "@/components/settings/panels/appearance-settings.definitions";
import { useSettingsAvailabilityContext } from "@/hooks/settings/use-settings-availability-context";
import { hasCustomEpicNodeIconColors } from "@/lib/artifacts/node-display";
import type { DiffViewerPreferences } from "@/lib/diff/diff-viewer-preferences";
import {
  EMPTY_THEME_LIBRARY,
  type ThemeLibrary,
} from "@/lib/themes/theme-library-operations";
import {
  useSettingsStore,
  type SettingsState,
} from "@/stores/settings/settings-store";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";

/**
 * Which Look and Start page & tools settings differ from what the app ships,
 * one question for each row that can show a mark. Each is a selector of the
 * store that holds the setting, so a row's arrow and its section's dot are one
 * answer. What shipped is the stores' own first state.
 *
 * A row that is absent never shows a mark: a theme mode, a theme or a wallpaper
 * is a pick, and zoom belongs to the computer. The Layout tab's rows are
 * measured by `layoutAreaChanged`.
 */

type RowKey = keyof typeof APPEARANCE.definitions;
type DiffChoices = Pick<SettingsState, "diffViewerPreferences">;

function differs(
  state: SettingsState,
  ...fields: ReadonlyArray<keyof SettingsState>
): boolean {
  const shipped = useSettingsStore.getInitialState();
  return fields.some((field) => state[field] !== shipped[field]);
}

/** By field: a saved set of choices is a copy of the shipped one. */
function diffChoiceDiffers(
  state: DiffChoices,
  choice: keyof DiffViewerPreferences,
): boolean {
  const shipped = useSettingsStore.getInitialState();
  return (
    state.diffViewerPreferences[choice] !==
    shipped.diffViewerPreferences[choice]
  );
}

function libraryDiffers(
  library: ThemeLibrary,
  ...fields: ReadonlyArray<keyof ThemeLibrary>
): boolean {
  return fields.some((field) => library[field] !== EMPTY_THEME_LIBRARY[field]);
}

/** The switch alone, which is what the row's arrow puts back. */
export function iconColorModeChanged(state: SettingsState): boolean {
  return differs(state, "artifactIconColorMode");
}

export const SETTINGS_ROW_CHANGED = {
  uiFont: (state) => differs(state, "uiFontFamily", "uiFontSize"),
  codeFont: (state) => differs(state, "codeFontFamily", "codeFontSize"),
  pointerCursors: (state) => differs(state, "pointerCursors"),
  artifactIconColors: (state) =>
    iconColorModeChanged(state) ||
    hasCustomEpicNodeIconColors(state.artifactIconColors),
  showGreeting: (state) => differs(state, "showGreeting"),
  showRecentTasks: (state) => differs(state, "showRecentHistory"),
  terminalFont: (state) =>
    differs(state, "terminalFontFamily", "terminalFontSize"),
  terminalCursor: (state) => differs(state, "terminalCursorStyle"),
  blinkCursor: (state) => differs(state, "terminalCursorBlink"),
  diffLayout: (state: DiffChoices) => diffChoiceDiffers(state, "mode"),
  diffLineNumbers: (state: DiffChoices) =>
    diffChoiceDiffers(state, "lineNumbers"),
  diffBackgrounds: (state: DiffChoices) =>
    diffChoiceDiffers(state, "backgrounds"),
  diffGutterMarks: (state: DiffChoices) =>
    diffChoiceDiffers(state, "indicatorStyle"),
  diffWordWrap: (state: DiffChoices) => diffChoiceDiffers(state, "wordWrap"),
  diffIgnoreWhitespace: (state: DiffChoices) =>
    diffChoiceDiffers(state, "ignoreWhitespace"),
  agentOfficeDefaultView: (state) => differs(state, "agentOfficeDefaultView"),
} satisfies Partial<Record<RowKey, (state: SettingsState) => boolean>>;

export const LIBRARY_ROW_CHANGED = {
  // Its row also asks this of a contrast that is not saved yet.
  contrast: (library: Pick<ThemeLibrary, "contrast">) =>
    library.contrast !== EMPTY_THEME_LIBRARY.contrast,
  promptFont: (library) =>
    libraryDiffers(library, "promptFontFamily", "promptFontSize"),
  fontLigatures: (library) => libraryDiffers(library, "fontLigatures"),
  panelAnimations: (library) => libraryDiffers(library, "panelAnimations"),
  panelAnimationDuration: (library) =>
    libraryDiffers(library, "panelAnimationDuration"),
} satisfies Partial<Record<RowKey, (library: ThemeLibrary) => boolean>>;

/**
 * Whether a section holds a change: any of its rows this shell draws. Renders
 * again when a row becomes changed or stops being so, not for every write.
 */
export function useAppearanceSectionChanged(): (
  section: AppearanceSectionId,
) => boolean {
  const availability = useSettingsAvailabilityContext();
  const inSettings = useSettingsStore(
    useShallow((state) => changedRows(SETTINGS_ROW_CHANGED, state)),
  );
  const inLibrary = useThemeLibraryStore(
    useShallow((library) => changedRows(LIBRARY_ROW_CHANGED, library)),
  );
  return (section) =>
    Object.values(APPEARANCE.definitions).some(
      (row) =>
        row.kind === "row" &&
        row.group === section &&
        (inSettings.includes(row.key) || inLibrary.includes(row.key)) &&
        row.availableWhen(availability),
    );
}

function changedRows<State>(
  rows: Readonly<Record<string, (state: State) => boolean>>,
  state: State,
): ReadonlyArray<string> {
  return Object.keys(rows).filter((key) => rows[key](state));
}
