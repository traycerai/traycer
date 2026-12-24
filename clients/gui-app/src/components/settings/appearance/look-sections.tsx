import { useRef, useState, type ReactNode } from "react";
import { ArrowRight, RotateCcw } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import {
  iconColorModeChanged,
  LIBRARY_ROW_CHANGED,
  SETTINGS_ROW_CHANGED,
} from "@/components/settings/appearance/appearance-changes";
import { APPEARANCE } from "@/components/settings/panels/appearance-settings.definitions";
import { EpicNodeIconColorPicker } from "@/components/settings/controls/node-icon-color-picker";
import { FontPicker } from "@/components/settings/controls/font-picker";
import { SettingsNumberInput } from "@/components/settings/controls/settings-number-input";
import { SettingsRow } from "@/components/settings/settings-row";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useDesktopZoomBridge } from "@/hooks/runner/use-desktop-zoom-bridge";
import { useRunnerInstalledFontsQuery } from "@/hooks/runner/use-runner-installed-fonts-query";
import {
  useRunnerZoomChangeSubscription,
  useRunnerZoomPercentQuery,
  useRunnerZoomResetMutation,
  useRunnerZoomSetMutation,
} from "@/hooks/runner/use-runner-zoom";
import { useSettingsAvailabilityContext } from "@/hooks/settings/use-settings-availability-context";
import { trackedSettingSetter, trackSettingChanged } from "@/lib/analytics";
import type { InstalledFont } from "@/lib/desktop-installed-fonts";
import { navigateToSettingsAnchor } from "@/lib/settings-navigation";
import { EMPTY_THEME_LIBRARY } from "@/lib/themes/theme-library-operations";
import { cn } from "@/lib/utils";
import { formatZoomPercent } from "@/lib/windows/format-zoom-percent";
import { useSettingsDensity } from "@/providers/settings-density-context";
import {
  DEFAULT_CODE_FONT_SIZE,
  DEFAULT_UI_FONT_SIZE,
  useSettingsStore,
} from "@/stores/settings/settings-store";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";

/**
 * How Traycer looks: the rows for contrast, zoom and fonts, motion and the
 * pointer, and icon colors. Rows only, so the page decides which of them share
 * a card.
 */

/** Until the desktop has listed this machine's fonts. */
const NO_FONTS: readonly InstalledFont[] = [];

/**
 * The slider follows the pointer and the arrow keys at once; the theme takes
 * a contrast only once it is saved. The row shows the last value moved to
 * until its save settles, then the saved value, which is the previous one if
 * the save failed. The arrow is one more move, so it outlasts a drag that is
 * still saving.
 */
export function ContrastRow(): ReactNode {
  const contrast = useThemeLibraryStore((state) => state.contrast);
  const setAppearancePreference = useThemeLibraryStore(
    (state) => state.setAppearancePreference,
  );
  const [moved, setMoved] = useState<number | null>(null);
  const latestMove = useRef(0);
  const shown = moved ?? contrast;
  function move(next: number) {
    setMoved(next);
    latestMove.current += 1;
    const thisMove = latestMove.current;
    void setAppearancePreference({ contrast: next }).then(() => {
      if (latestMove.current === thisMove) setMoved(null);
    });
  }
  return (
    <SettingsRow
      row={APPEARANCE.definitions.contrast}
      onRevert={
        LIBRARY_ROW_CHANGED.contrast({ contrast: shown })
          ? () => move(EMPTY_THEME_LIBRARY.contrast)
          : undefined
      }
      control={
        // As tall as the name's line, so the slider sits on its middle.
        <div className="flex min-h-lh flex-wrap items-center justify-end gap-2">
          <output className="text-ui-xs tabular-nums">{shown}%</output>
          <input
            type="range"
            aria-label="Text and border contrast"
            min={70}
            max={130}
            value={shown}
            onChange={(event) => move(Number(event.target.value))}
            className="accent-primary"
          />
        </div>
      }
    />
  );
}

/**
 * The gate, and only the gate. Every hook the row needs reaches
 * `useRunnerHost()`, which throws without a provider — so a host-less shell
 * must decide "no row" BEFORE any of them run, which means they live in a
 * child mounted only once the predicate has passed.
 */
export function ZoomRow() {
  const availability = useSettingsAvailabilityContext();
  if (!APPEARANCE.definitions.zoom.availableWhen(availability)) return null;
  return <AvailableZoomRow />;
}

function AvailableZoomRow() {
  const zoom = useDesktopZoomBridge();
  const zoomQuery = useRunnerZoomPercentQuery(zoom);
  const setMutation = useRunnerZoomSetMutation(zoom);
  const resetMutation = useRunnerZoomResetMutation(zoom);
  useRunnerZoomChangeSubscription(zoom);
  const percent = zoomQuery.data ?? null;

  // The predicate above is the gate; this only narrows the bridge for the
  // control below, and resolves the same bridge from the same host.
  if (zoom === null) return null;

  return (
    <SettingsRow
      row={APPEARANCE.definitions.zoom}
      control={
        <div className="flex items-center gap-2">
          <Select
            value={percent === null ? "loading" : String(percent)}
            disabled={setMutation.isPending || resetMutation.isPending}
            onValueChange={(value) => {
              const nextPercent = Number.parseInt(value, 10);
              if (!Number.isFinite(nextPercent)) return;
              setMutation.mutate(nextPercent);
            }}
          >
            <SelectTrigger
              size="sm"
              aria-label="Display zoom"
              className="w-[min(40vw,8rem)]"
            >
              <span data-slot="select-value">
                {percent === null ? "Loading" : formatZoomPercent(percent)}
              </span>
            </SelectTrigger>
            <SelectContent>
              {percent === null ? (
                <SelectItem value="loading" disabled>
                  Loading
                </SelectItem>
              ) : null}
              {zoom.ladder.map((candidate) => (
                <SelectItem key={candidate} value={String(candidate)}>
                  {formatZoomPercent(candidate)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={resetMutation.isPending}
            onClick={() => {
              resetMutation.mutate();
            }}
          >
            <RotateCcw aria-hidden="true" />
            Reset
            {resetMutation.isPending ? (
              <AgentSpinningDots
                className="ml-1"
                testId="desktop-zoom-settings-reset-pending"
                variant="dots2"
              />
            ) : null}
          </Button>
        </div>
      }
    />
  );
}

/** The interface, code and prompt fonts, and whether they join ligatures. */
export function FontRows(): ReactNode {
  const uiFontSize = useSettingsStore((state) => state.uiFontSize);
  const setUiFontSize = useSettingsStore((state) => state.setUiFontSize);
  const codeFontSize = useSettingsStore((state) => state.codeFontSize);
  const setCodeFontSize = useSettingsStore((state) => state.setCodeFontSize);
  const uiFontFamily = useSettingsStore((state) => state.uiFontFamily);
  const setUiFontFamily = useSettingsStore((state) => state.setUiFontFamily);
  const codeFontFamily = useSettingsStore((state) => state.codeFontFamily);
  const setCodeFontFamily = useSettingsStore(
    (state) => state.setCodeFontFamily,
  );
  const preferences = useThemeLibraryStore(
    useShallow((state) => ({
      promptFontFamily: state.promptFontFamily,
      promptFontSize: state.promptFontSize,
      fontLigatures: state.fontLigatures,
      setAppearancePreference: state.setAppearancePreference,
    })),
  );
  const ligaturesChanged = useThemeLibraryStore(
    LIBRARY_ROW_CHANGED.fontLigatures,
  );
  const fonts = useRunnerInstalledFontsQuery();
  return (
    <>
      <SettingsRow
        row={APPEARANCE.definitions.uiFont}
        wideControl
        control={
          <div className="flex flex-wrap justify-end gap-2">
            <FontPicker
              value={uiFontFamily}
              onChange={trackedSettingSetter(
                "appearance",
                "uiFontFamily",
                setUiFontFamily,
              )}
              options={fonts.data ?? NO_FONTS}
              defaultLabel="Figtree (Default)"
              resetTooltip="Reset to default"
              ariaLabel="Interface font"
            />
            <SettingsNumberInput
              value={uiFontSize}
              onChange={trackedSettingSetter(
                "appearance",
                "uiFontSize",
                setUiFontSize,
              )}
              min={10}
              max={20}
              unit="px"
              ariaLabel="Interface font size"
              defaultValue={DEFAULT_UI_FONT_SIZE}
              resetTooltip="Reset to default"
            />
          </div>
        }
      />
      <SettingsRow
        row={APPEARANCE.definitions.codeFont}
        wideControl
        control={
          <div className="flex flex-wrap justify-end gap-2">
            <FontPicker
              value={codeFontFamily}
              onChange={trackedSettingSetter(
                "appearance",
                "codeFontFamily",
                setCodeFontFamily,
              )}
              options={fonts.data ?? NO_FONTS}
              defaultLabel="System Default"
              resetTooltip="Reset to default"
              ariaLabel="Code font"
            />
            <SettingsNumberInput
              value={codeFontSize}
              onChange={trackedSettingSetter(
                "appearance",
                "codeFontSize",
                setCodeFontSize,
              )}
              min={10}
              max={24}
              unit="px"
              ariaLabel="Code font size"
              defaultValue={DEFAULT_CODE_FONT_SIZE}
              resetTooltip="Reset to default"
            />
          </div>
        }
      />
      <SettingsRow
        row={APPEARANCE.definitions.promptFont}
        wideControl
        control={
          <div className="flex flex-wrap justify-end gap-2">
            <FontPicker
              value={preferences.promptFontFamily}
              onChange={(promptFontFamily) =>
                void preferences.setAppearancePreference({ promptFontFamily })
              }
              options={fonts.data ?? NO_FONTS}
              defaultLabel="Same as interface"
              resetTooltip="Use interface font"
              ariaLabel="Prompt font"
            />
            <SettingsNumberInput
              value={preferences.promptFontSize}
              onChange={(promptFontSize) =>
                void preferences.setAppearancePreference({ promptFontSize })
              }
              min={10}
              max={24}
              unit="px"
              ariaLabel="Prompt font size"
              defaultValue={EMPTY_THEME_LIBRARY.promptFontSize}
              resetTooltip="Reset prompt size"
            />
          </div>
        }
      />
      <SettingsRow
        row={APPEARANCE.definitions.fontLigatures}
        onRevert={
          ligaturesChanged
            ? () =>
                void preferences.setAppearancePreference({
                  fontLigatures: EMPTY_THEME_LIBRARY.fontLigatures,
                })
            : undefined
        }
        control={
          <Switch
            checked={preferences.fontLigatures}
            onCheckedChange={(fontLigatures) =>
              void preferences.setAppearancePreference({ fontLigatures })
            }
            aria-label="Use font ligatures"
          />
        }
      />
    </>
  );
}

/** The one font that is not here, under the rows: the terminal's. */
export function TerminalFontLink(): ReactNode {
  const compact = useSettingsDensity() === "compact";
  const { section, anchor } = APPEARANCE.definitions.terminalFont;
  return (
    <div
      className={cn(
        "text-muted-foreground",
        compact ? "px-4 py-2.5" : "px-5 py-3",
      )}
    >
      <Button
        type="button"
        variant="plain-link"
        size="inline-xs-wrap"
        onClick={() => {
          navigateToSettingsAnchor(section, anchor);
        }}
      >
        Terminal font is in Start page & tools
        <ArrowRight aria-hidden className="size-3.5" />
      </Button>
    </div>
  );
}

export function PointerCursorsRow(): ReactNode {
  const pointerCursors = useSettingsStore((state) => state.pointerCursors);
  const setPointerCursors = useSettingsStore(
    (state) => state.setPointerCursors,
  );
  const changed = useSettingsStore(SETTINGS_ROW_CHANGED.pointerCursors);
  const choose = trackedSettingSetter(
    "appearance",
    "pointerCursors",
    setPointerCursors,
  );
  return (
    <SettingsRow
      row={APPEARANCE.definitions.pointerCursors}
      onRevert={
        changed
          ? () => choose(useSettingsStore.getInitialState().pointerCursors)
          : undefined
      }
      control={
        <Switch
          checked={pointerCursors}
          onCheckedChange={choose}
          aria-label="Show a hand cursor over clickable controls"
        />
      }
    />
  );
}

/** Whether panels animate, and for how long while they do. */
export function PanelAnimationRows(): ReactNode {
  const preferences = useThemeLibraryStore(
    useShallow((state) => ({
      panelAnimations: state.panelAnimations,
      panelAnimationDuration: state.panelAnimationDuration,
      setAppearancePreference: state.setAppearancePreference,
    })),
  );
  const animationsChanged = useThemeLibraryStore(
    LIBRARY_ROW_CHANGED.panelAnimations,
  );
  return (
    <>
      <SettingsRow
        row={APPEARANCE.definitions.panelAnimations}
        onRevert={
          animationsChanged
            ? () =>
                void preferences.setAppearancePreference({
                  panelAnimations: EMPTY_THEME_LIBRARY.panelAnimations,
                })
            : undefined
        }
        control={
          <Switch
            checked={preferences.panelAnimations}
            onCheckedChange={(panelAnimations) =>
              void preferences.setAppearancePreference({ panelAnimations })
            }
            aria-label="Panel animations"
          />
        }
      />
      <SettingsRow
        row={APPEARANCE.definitions.panelAnimationDuration}
        control={
          <fieldset
            disabled={!preferences.panelAnimations}
            className="min-w-0 disabled:opacity-50"
          >
            <SettingsNumberInput
              value={preferences.panelAnimationDuration}
              onChange={(panelAnimationDuration) =>
                void preferences.setAppearancePreference({
                  panelAnimationDuration,
                })
              }
              min={0}
              max={500}
              unit="ms"
              ariaLabel="Animation duration"
              defaultValue={EMPTY_THEME_LIBRARY.panelAnimationDuration}
              resetTooltip="Reset animation duration"
            />
          </fieldset>
        }
      />
    </>
  );
}

export function IconColorsRow(): ReactNode {
  const artifactIconColorMode = useSettingsStore(
    (state) => state.artifactIconColorMode,
  );
  const setArtifactIconColorMode = useSettingsStore(
    (state) => state.setArtifactIconColorMode,
  );
  const artifactIconColors = useSettingsStore(
    (state) => state.artifactIconColors,
  );
  const setArtifactIconColor = useSettingsStore(
    (state) => state.setArtifactIconColor,
  );
  const resetArtifactIconColors = useSettingsStore(
    (state) => state.resetArtifactIconColors,
  );
  const modeChanged = useSettingsStore(iconColorModeChanged);
  const chooseMode = trackedSettingSetter(
    "appearance",
    "artifactIconColorMode",
    setArtifactIconColorMode,
  );
  const byType = artifactIconColorMode === "byType";
  return (
    <SettingsRow
      row={APPEARANCE.definitions.artifactIconColors}
      onRevert={
        modeChanged
          ? () =>
              chooseMode(
                useSettingsStore.getInitialState().artifactIconColorMode,
              )
          : undefined
      }
      control={
        <Switch
          checked={byType}
          onCheckedChange={(checked) => chooseMode(checked ? "byType" : "none")}
          aria-label="Color icons by type"
        />
      }
      details={
        byType ? (
          <EpicNodeIconColorPicker
            colors={artifactIconColors}
            onChange={(type, color) => {
              trackSettingChanged("appearance", "artifactIconColors");
              setArtifactIconColor(type, color);
            }}
            onReset={() => {
              trackSettingChanged("appearance", "artifactIconColors");
              resetArtifactIconColors();
            }}
          />
        ) : null
      }
    />
  );
}
