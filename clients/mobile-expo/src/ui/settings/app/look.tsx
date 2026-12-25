import { useShallow } from "zustand/react/shallow";
import { iconColorModeChanged } from "@/components/settings/appearance/appearance-changes";
import { APPEARANCE } from "@/components/settings/panels/appearance-settings.definitions";
import {
  EPIC_NODE_KINDS,
  EPIC_NODE_LABELS,
  hasCustomEpicNodeIconColors,
} from "@/lib/artifacts/node-display";
import { EMPTY_THEME_LIBRARY } from "@/lib/themes/theme-library-operations";
import {
  DEFAULT_CODE_FONT_SIZE,
  useSettingsStore,
} from "@/stores/settings/settings-store";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";
import { createThemeFromPreset } from "@/lib/themes/theme-library";
import { setColorMode, useAppearance, useColorMode } from "../../appearance";
import {
  Choice,
  confirmDestructive,
  Group,
  Note,
  Page,
  Row,
  Toggle,
} from "../controls";
import { useSettings } from "../frame";
import { ColorRow, NumberRow, Revert, SliderRow } from "./fields";
import { pickedTheme } from "./theme/current";
import { editTheme } from "./theme/Editor";
import { ThemeImport } from "./theme/Import";
import { ThemeManager } from "./theme/Manage";
import type { Appearance } from "./theme/palette";
import { ThemePicker } from "./theme/Picker";
import { Swatch } from "./theme/Swatch";

const rows = APPEARANCE.definitions;

const modes = ["system", "light", "dark"] as const;
const modeLabels = {
  system: "Follow device",
  light: "Light",
  dark: "Dark",
} as const;

const themeRows = { light: rows.lightTheme, dark: rows.darkTheme } as const;

function ThemeRow({ appearance }: { appearance: Appearance }) {
  const { push } = useSettings();
  const { name, preset, saved } = useThemeLibraryStore(
    useShallow((state) => pickedTheme(state, appearance)),
  );
  const row = themeRows[appearance];
  return (
    <Row
      label={row.label}
      anchor={row.anchor}
      value={name}
      onPress={() =>
        push({
          title: row.label,
          body: <ThemePicker appearance={appearance} />,
        })
      }
    >
      <Swatch base={preset} appearance={appearance} custom={saved?.colors} />
    </Row>
  );
}

/** A copy of the theme in use, to start a new one from. */
function newTheme(appearance: Appearance) {
  const { preset, saved } = pickedTheme(
    useThemeLibraryStore.getState(),
    appearance,
  );
  return saved === null
    ? createThemeFromPreset(preset, appearance)
    : {
        ...saved,
        id: crypto.randomUUID(),
        name: `${saved.name} copy`,
        collection: undefined,
      };
}

export function ThemeSection() {
  const mode = useColorMode();
  const { dark } = useAppearance();
  const { push } = useSettings();
  const { contrast, error, setAppearancePreference, resetLibrary } =
    useThemeLibraryStore(
      useShallow((state) => ({
        contrast: state.contrast,
        error: state.error,
        setAppearancePreference: state.setAppearancePreference,
        resetLibrary: state.resetLibrary,
      })),
    );
  const setContrast = (next: number) =>
    void setAppearancePreference({ contrast: next });
  return (
    <Page>
      <Group footer={rows.themeMode.description}>
        <Choice
          label={rows.themeMode.label}
          anchor={rows.themeMode.anchor}
          options={modes}
          value={mode}
          display={(option) => modeLabels[option]}
          onChange={setColorMode}
        />
        <ThemeRow appearance="light" />
        <ThemeRow appearance="dark" />
      </Group>
      <Group>
        <Row
          label="Create theme"
          symbol="plus"
          onPress={() => editTheme(push, newTheme(dark ? "dark" : "light"))}
        />
        <Row
          label="Import theme"
          symbol="square.and.arrow.down"
          onPress={() =>
            push({ title: "Import themes", body: <ThemeImport /> })
          }
        />
        <Row
          label="Manage themes"
          symbol="swatchpalette"
          onPress={() => push({ title: "Themes", body: <ThemeManager /> })}
        />
      </Group>
      {error !== null && (
        <>
          <Note>{error}</Note>
          <Group>
            <Row
              label="Reset theme library…"
              destructive
              onPress={() =>
                confirmDestructive({
                  title: "Reset theme library?",
                  message:
                    "This deletes all saved custom and imported themes and resets your light and dark theme choices, prompt text size, and text and border contrast. Built-in themes remain available. This cannot be undone.",
                  action: "Reset library",
                  onConfirm: () => void resetLibrary(),
                })
              }
            />
          </Group>
        </>
      )}
      <Group>
        <SliderRow
          label={rows.contrast.label}
          detail={rows.contrast.description}
          anchor={rows.contrast.anchor ?? null}
          value={contrast}
          min={70}
          max={130}
          ends={null}
          onChange={setContrast}
          onRevert={
            contrast === EMPTY_THEME_LIBRARY.contrast
              ? null
              : () => setContrast(EMPTY_THEME_LIBRARY.contrast)
          }
        />
      </Group>
    </Page>
  );
}

export function TypographySection() {
  const codeFontSize = useSettingsStore((state) => state.codeFontSize);
  const setCodeFontSize = useSettingsStore((state) => state.setCodeFontSize);
  const { promptFontSize, setAppearancePreference } = useThemeLibraryStore(
    useShallow((state) => ({
      promptFontSize: state.promptFontSize,
      setAppearancePreference: state.setAppearancePreference,
    })),
  );
  const setPromptFontSize = (next: number) =>
    void setAppearancePreference({ promptFontSize: next });
  return (
    <Page>
      <Group footer="Text in the rest of the app follows the text size set in iOS Settings.">
        <NumberRow
          label={rows.codeFont.label}
          detail="Size of code blocks and diffs."
          anchor={rows.codeFont.anchor ?? null}
          value={codeFontSize}
          unit="px"
          min={10}
          max={24}
          onChange={setCodeFontSize}
          onRevert={
            codeFontSize === DEFAULT_CODE_FONT_SIZE
              ? null
              : () => setCodeFontSize(DEFAULT_CODE_FONT_SIZE)
          }
        />
        <NumberRow
          label={rows.promptFont.label}
          detail="Size of the text where you write prompts."
          anchor={rows.promptFont.anchor ?? null}
          value={promptFontSize}
          unit="px"
          min={10}
          max={24}
          onChange={setPromptFontSize}
          onRevert={
            promptFontSize === EMPTY_THEME_LIBRARY.promptFontSize
              ? null
              : () => setPromptFontSize(EMPTY_THEME_LIBRARY.promptFontSize)
          }
        />
      </Group>
    </Page>
  );
}

export function IconColorsSection() {
  const { mode, setMode, colors, setColor, reset, changed } = useSettingsStore(
    useShallow((state) => ({
      mode: state.artifactIconColorMode,
      setMode: state.setArtifactIconColorMode,
      colors: state.artifactIconColors,
      setColor: state.setArtifactIconColor,
      reset: state.resetArtifactIconColors,
      changed: iconColorModeChanged(state),
    })),
  );
  const row = rows.artifactIconColors;
  return (
    <Page>
      <Group footer={row.description}>
        <Toggle
          label={row.label}
          anchor={row.anchor}
          value={mode === "byType"}
          onChange={(on) => setMode(on ? "byType" : "none")}
          accessory={
            <Revert
              label={row.label}
              onPress={
                changed
                  ? () =>
                      setMode(
                        useSettingsStore.getInitialState()
                          .artifactIconColorMode,
                      )
                  : null
              }
            />
          }
        />
      </Group>
      {mode === "byType" && (
        <Group>
          {EPIC_NODE_KINDS.map((kind) => (
            <ColorRow
              key={kind}
              label={EPIC_NODE_LABELS[kind]}
              name={`${EPIC_NODE_LABELS[kind]} icon color`}
              value={colors[kind]}
              onChange={(color) => setColor(kind, color)}
            />
          ))}
          <Row
            label="Reset"
            chevron={false}
            disabled={!hasCustomEpicNodeIconColors(colors)}
            onPress={reset}
          />
        </Group>
      )}
    </Page>
  );
}
