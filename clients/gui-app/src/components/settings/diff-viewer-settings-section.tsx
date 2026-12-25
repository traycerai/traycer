import type { ReactNode } from "react";
import { SETTINGS_ROW_CHANGED } from "@/components/settings/appearance/appearance-changes";
import { SettingsSegmentedControl } from "@/components/settings/controls/settings-segmented-control";
import { APPEARANCE } from "@/components/settings/panels/appearance-settings.definitions";
import { SettingsGroup } from "@/components/settings/settings-group";
import { SettingsRow } from "@/components/settings/settings-row";
import { Switch } from "@/components/ui/switch";
import { useSettingsAvailabilityContext } from "@/hooks/settings/use-settings-availability-context";
import { trackSettingChanged } from "@/lib/analytics";
import {
  GIT_DIFF_INDICATOR_STYLE_LABELS,
  GIT_DIFF_VIEW_MODE_LABELS,
  type DiffViewerPreferencesPatch,
  type GitDiffIndicatorStyle,
  type GitDiffViewMode,
} from "@/lib/diff/diff-viewer-preferences";
import { isDiffLayoutRowAvailable } from "@/lib/settings/settings-availability";
import { useSettingsStore } from "@/stores/settings/settings-store";

const MODE_OPTIONS: ReadonlyArray<{
  readonly value: GitDiffViewMode;
  readonly label: string;
}> = (["split", "unified"] as const).map((value) => ({
  value,
  label: GIT_DIFF_VIEW_MODE_LABELS[value],
}));

const INDICATOR_OPTIONS: ReadonlyArray<{
  readonly value: GitDiffIndicatorStyle;
  readonly label: string;
}> = (["bars", "classic", "none"] as const).map((value) => ({
  value,
  label: GIT_DIFF_INDICATOR_STYLE_LABELS[value],
}));

/**
 * Settings' door to the diff viewer preferences. The diff tile's settings
 * popover is the in-context door to the same `diffViewerPreferences`, so a
 * change in either shows in both and in every open diff.
 */
export function DiffViewerSettingsSection(): ReactNode {
  // The stored choice, not the rendered one: this door edits what a window
  // wide enough for two columns shows (`useDiffViewerPreferences`).
  const showsLayout = isDiffLayoutRowAvailable(
    useSettingsAvailabilityContext(),
  );
  const preferences = useSettingsStore((state) => state.diffViewerPreferences);
  const patchPreferences = useSettingsStore(
    (state) => state.patchDiffViewerPreferences,
  );
  const held = { diffViewerPreferences: preferences };
  const shipped = useSettingsStore.getInitialState().diffViewerPreferences;
  const patch = (next: DiffViewerPreferencesPatch): void => {
    trackSettingChanged("appearance", "diffViewerPreferences");
    patchPreferences(next);
  };

  return (
    <SettingsGroup
      group={APPEARANCE.definitions.diffViewer}
      showTitle={false}
      tone="default"
      dataTestId={undefined}
      fill={false}
    >
      {!showsLayout ? null : (
        <SettingsRow
          row={APPEARANCE.definitions.diffLayout}
          onRevert={
            SETTINGS_ROW_CHANGED.diffLayout(held)
              ? () => {
                  patch({ mode: shipped.mode });
                }
              : undefined
          }
          control={
            <SettingsSegmentedControl
              value={preferences.mode}
              options={MODE_OPTIONS}
              onChange={(mode) => {
                patch({ mode });
              }}
              ariaLabel="Diff layout"
              disabled={false}
            />
          }
        />
      )}
      <SettingsRow
        row={APPEARANCE.definitions.diffLineNumbers}
        onRevert={
          SETTINGS_ROW_CHANGED.diffLineNumbers(held)
            ? () => {
                patch({ lineNumbers: shipped.lineNumbers });
              }
            : undefined
        }
        control={
          <Switch
            checked={preferences.lineNumbers}
            onCheckedChange={(lineNumbers) => {
              patch({ lineNumbers });
            }}
            aria-label={APPEARANCE.definitions.diffLineNumbers.label}
          />
        }
      />
      <SettingsRow
        row={APPEARANCE.definitions.diffBackgrounds}
        onRevert={
          SETTINGS_ROW_CHANGED.diffBackgrounds(held)
            ? () => {
                patch({ backgrounds: shipped.backgrounds });
              }
            : undefined
        }
        control={
          <Switch
            checked={preferences.backgrounds}
            onCheckedChange={(backgrounds) => {
              patch({ backgrounds });
            }}
            aria-label={APPEARANCE.definitions.diffBackgrounds.label}
          />
        }
      />
      <SettingsRow
        row={APPEARANCE.definitions.diffGutterMarks}
        onRevert={
          SETTINGS_ROW_CHANGED.diffGutterMarks(held)
            ? () => {
                patch({ indicatorStyle: shipped.indicatorStyle });
              }
            : undefined
        }
        control={
          <SettingsSegmentedControl
            value={preferences.indicatorStyle}
            options={INDICATOR_OPTIONS}
            onChange={(indicatorStyle) => {
              patch({ indicatorStyle });
            }}
            ariaLabel="Gutter marks"
            disabled={false}
          />
        }
      />
      <SettingsRow
        row={APPEARANCE.definitions.diffWordWrap}
        onRevert={
          SETTINGS_ROW_CHANGED.diffWordWrap(held)
            ? () => {
                patch({ wordWrap: shipped.wordWrap });
              }
            : undefined
        }
        control={
          <Switch
            checked={preferences.wordWrap}
            onCheckedChange={(wordWrap) => {
              patch({ wordWrap });
            }}
            aria-label={APPEARANCE.definitions.diffWordWrap.label}
          />
        }
      />
      <SettingsRow
        row={APPEARANCE.definitions.diffIgnoreWhitespace}
        onRevert={
          SETTINGS_ROW_CHANGED.diffIgnoreWhitespace(held)
            ? () => {
                patch({ ignoreWhitespace: shipped.ignoreWhitespace });
              }
            : undefined
        }
        control={
          <Switch
            checked={preferences.ignoreWhitespace}
            onCheckedChange={(ignoreWhitespace) => {
              patch({ ignoreWhitespace });
            }}
            aria-label={APPEARANCE.definitions.diffIgnoreWhitespace.label}
          />
        }
      />
    </SettingsGroup>
  );
}
