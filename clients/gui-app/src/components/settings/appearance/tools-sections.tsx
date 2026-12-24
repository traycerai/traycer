import type { ReactNode } from "react";
import { SETTINGS_ROW_CHANGED } from "@/components/settings/appearance/appearance-changes";
import { APPEARANCE } from "@/components/settings/panels/appearance-settings.definitions";
import { FontPicker } from "@/components/settings/controls/font-picker";
import { NullableFontSizeInput } from "@/components/settings/controls/nullable-font-size-input";
import { TerminalCursorStylePicker } from "@/components/settings/controls/terminal-cursor-style-picker";
import { SettingsGroup } from "@/components/settings/settings-group";
import { SettingsRow } from "@/components/settings/settings-row";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useRunnerInstalledFontsQuery } from "@/hooks/runner/use-runner-installed-fonts-query";
import { useEffectiveTerminalFont } from "@/hooks/settings/use-effective-terminal-font";
import { trackedSettingSetter } from "@/lib/analytics";
import {
  isOfficeViewChoice,
  OFFICE_VIEW_CHOICES,
  OFFICE_VIEW_LABELS,
} from "@/lib/comm-graph/office/office-view-vocabulary";
import type { InstalledFont } from "@/lib/desktop-installed-fonts";
import { cn } from "@/lib/utils";
import { useSettingsDensity } from "@/providers/settings-density-context";
import {
  useSettingsStore,
  type TerminalCursorStyle,
} from "@/stores/settings/settings-store";

/**
 * The tools' own looks: the terminal and the worker office. The start page
 * (`start-page-settings-section.tsx`) and the diff viewer
 * (`diff-viewer-settings-section.tsx`) are whole sections of their own.
 */

/** Until the desktop has listed this machine's fonts. */
const NO_FONTS: readonly InstalledFont[] = [];

/** The terminal's font and cursor, beside a live preview. */
export function TerminalSection(): ReactNode {
  const codeFontSize = useSettingsStore((state) => state.codeFontSize);
  const terminalFontFamily = useSettingsStore(
    (state) => state.terminalFontFamily,
  );
  const setTerminalFontFamily = useSettingsStore(
    (state) => state.setTerminalFontFamily,
  );
  const terminalFontSize = useSettingsStore((state) => state.terminalFontSize);
  const setTerminalFontSize = useSettingsStore(
    (state) => state.setTerminalFontSize,
  );
  const terminalCursorStyle = useSettingsStore(
    (state) => state.terminalCursorStyle,
  );
  const setTerminalCursorStyle = useSettingsStore(
    (state) => state.setTerminalCursorStyle,
  );
  const terminalCursorBlink = useSettingsStore(
    (state) => state.terminalCursorBlink,
  );
  const setTerminalCursorBlink = useSettingsStore(
    (state) => state.setTerminalCursorBlink,
  );
  const cursorChanged = useSettingsStore(SETTINGS_ROW_CHANGED.terminalCursor);
  const chooseCursor = trackedSettingSetter<TerminalCursorStyle>(
    "appearance",
    "terminalCursorStyle",
    setTerminalCursorStyle,
  );
  const blinkChanged = useSettingsStore(SETTINGS_ROW_CHANGED.blinkCursor);
  const chooseBlink = trackedSettingSetter(
    "appearance",
    "terminalCursorBlink",
    setTerminalCursorBlink,
  );
  const fonts = useRunnerInstalledFontsQuery();
  const compact = useSettingsDensity() === "compact";
  return (
    <SettingsGroup
      group={APPEARANCE.definitions.terminal}
      showTitle={false}
      tone="default"
      dataTestId={undefined}
      fill={false}
    >
      <div className="@container">
        <div className="grid grid-cols-1 @min-[32rem]:grid-cols-[7fr_5fr]">
          <div className="flex flex-col">
            <SettingsRow
              row={APPEARANCE.definitions.terminalFont}
              control={
                <div className="flex flex-col items-end gap-2">
                  <FontPicker
                    value={terminalFontFamily}
                    onChange={trackedSettingSetter(
                      "appearance",
                      "terminalFontFamily",
                      setTerminalFontFamily,
                    )}
                    options={fonts.data ?? NO_FONTS}
                    defaultLabel="Same as code font"
                    resetTooltip="Use code font"
                    ariaLabel="Terminal font"
                  />
                  <NullableFontSizeInput
                    value={terminalFontSize}
                    followValue={codeFontSize}
                    onChange={trackedSettingSetter(
                      "appearance",
                      "terminalFontSize",
                      setTerminalFontSize,
                    )}
                    min={10}
                    max={24}
                    ariaLabel="Terminal font size"
                    resetTooltip="Follow code size"
                  />
                </div>
              }
            />
            <SettingsRow
              row={APPEARANCE.definitions.terminalCursor}
              onRevert={
                cursorChanged
                  ? () =>
                      chooseCursor(
                        useSettingsStore.getInitialState().terminalCursorStyle,
                      )
                  : undefined
              }
              control={
                <TerminalCursorStylePicker
                  value={terminalCursorStyle}
                  onChange={chooseCursor}
                />
              }
            />
            <SettingsRow
              row={APPEARANCE.definitions.blinkCursor}
              onRevert={
                blinkChanged
                  ? () =>
                      chooseBlink(
                        useSettingsStore.getInitialState().terminalCursorBlink,
                      )
                  : undefined
              }
              control={
                <Switch
                  checked={terminalCursorBlink}
                  onCheckedChange={chooseBlink}
                  aria-label="Blink terminal cursor"
                />
              }
            />
          </div>
          <div
            className={cn(
              "flex items-center border-t border-border/40 @min-[32rem]:border-t-0 @min-[32rem]:border-l",
              compact ? "p-3.5" : "p-4",
            )}
          >
            <TerminalPreview />
          </div>
        </div>
      </div>
    </SettingsGroup>
  );
}

/**
 * Pure-CSS-var preview of the active terminal palette. Renders no xterm
 * instance - the fake prompt + ANSI-colored output reads `--term-ansi-*`
 * directly so the cascade re-paints in lockstep with the Preset picker
 * above. Decorative; `aria-hidden` because the surrounding rows already
 * convey the same information textually. Font family/size are applied
 * inline rather than through the `font-mono`/`text-code-sm` utilities,
 * which track the Code font - this preview must reflect the effective
 * TERMINAL font, which `useEffectiveTerminalFont` resolves.
 */
function TerminalPreview() {
  const cursorStyle = useSettingsStore((state) => state.terminalCursorStyle);
  const cursorBlink = useSettingsStore((state) => state.terminalCursorBlink);
  const terminalFont = useEffectiveTerminalFont();
  return (
    <div
      className="w-full overflow-hidden rounded-md border border-border bg-background text-foreground"
      style={{
        fontFamily: terminalFont.fontFamily,
        fontSize: `${terminalFont.fontSize}px`,
      }}
      aria-hidden="true"
    >
      <div className="flex items-center gap-1.5 border-b border-border bg-foreground/8 px-3 py-1.5">
        <span className="size-2.5 rounded-full bg-[var(--term-ansi-red)]" />
        <span className="size-2.5 rounded-full bg-[var(--term-ansi-yellow)]" />
        <span className="size-2.5 rounded-full bg-[var(--term-ansi-green)]" />
        <span className="ml-2 text-ui-xs text-muted-foreground">terminal</span>
      </div>
      <div className="space-y-0.5 px-3 py-2 leading-snug">
        <div>
          <span className="text-[var(--term-ansi-green)]">$</span>{" "}
          <span>git status</span>
        </div>
        <div className="text-[var(--term-ansi-cyan)]">On branch main</div>
        <div>Changes to be committed:</div>
        <div className="text-[var(--term-ansi-green)]">
          {"  modified: src/index.css"}
        </div>
        <div className="text-[var(--term-ansi-red)]">
          {"  deleted:  legacy/old.ts"}
        </div>
        <div className="text-[var(--term-ansi-yellow)]">
          {"  untracked: foo.txt"}
        </div>
        <div>
          <span className="text-[var(--term-ansi-green)]">$</span>{" "}
          <PreviewCursor style={cursorStyle} blink={cursorBlink} />
        </div>
      </div>
    </div>
  );
}

// Live cursor glyph for the preview - mirrors the chosen shape/blink so the
// setting is tangible without spinning up an xterm instance. The lit rect uses
// the terminal foreground token so it tracks the active theme.
const PREVIEW_CURSOR_SHAPE_CLASS: Record<TerminalCursorStyle, string> = {
  block: "inset-0",
  bar: "top-0 bottom-0 left-0 w-[2px]",
  underline: "right-0 bottom-0 left-0 h-[2px]",
};

function PreviewCursor(props: { style: TerminalCursorStyle; blink: boolean }) {
  return (
    <span className="relative inline-block h-[1.1em] w-[0.6ch] align-text-bottom">
      <span
        className={cn(
          "absolute bg-foreground",
          PREVIEW_CURSOR_SHAPE_CLASS[props.style],
          props.blink && "motion-safe:animate-caret-blink",
        )}
      />
    </span>
  );
}

export function WorkerOfficeViewRow(): ReactNode {
  const agentOfficeDefaultView = useSettingsStore(
    (state) => state.agentOfficeDefaultView,
  );
  const setAgentOfficeDefaultView = useSettingsStore(
    (state) => state.setAgentOfficeDefaultView,
  );
  const changed = useSettingsStore(SETTINGS_ROW_CHANGED.agentOfficeDefaultView);
  const choose = trackedSettingSetter(
    "appearance",
    "agentOfficeDefaultView",
    setAgentOfficeDefaultView,
  );
  return (
    <SettingsRow
      row={APPEARANCE.definitions.agentOfficeDefaultView}
      onRevert={
        changed
          ? () =>
              choose(useSettingsStore.getInitialState().agentOfficeDefaultView)
          : undefined
      }
      control={
        <Select
          value={agentOfficeDefaultView}
          onValueChange={(value) => {
            if (isOfficeViewChoice(value)) choose(value);
          }}
        >
          <SelectTrigger
            size="sm"
            aria-label="Worker office default view"
            className="w-[40vw] max-w-32"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {OFFICE_VIEW_CHOICES.map((choice) => (
              <SelectItem key={choice} value={choice}>
                {OFFICE_VIEW_LABELS[choice]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      }
    />
  );
}
