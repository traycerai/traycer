import { useMemo } from "react";
import { formatRgb, oklch, parse, rgb, wcagContrast } from "culori";
import type { ITheme } from "@xterm/xterm";
import { useResolvedTheme } from "@/providers/use-resolved-theme";
import { useThemeRevision } from "@/providers/use-theme-revision";
import { readCssVar, resolveCssColor, rgbify } from "@/lib/css-color";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";

const ANSI_NAMES = [
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
] as const;
type AnsiName = (typeof ANSI_NAMES)[number];
function shiftLightness(value: string, delta: number): string {
  const parsed = parse(value);
  if (parsed === undefined) return value;
  const inOklch = oklch(parsed);
  const next = {
    ...inOklch,
    l: Math.max(0, Math.min(1, inOklch.l + delta)),
  };
  const formatted = formatRgb(next);
  return formatted.length > 0 ? formatted : value;
}

/**
 * Restate an already-resolved color at `alpha`. Mirrors what the stylesheets
 * express as `color-mix(in oklch, <token> N%, transparent)`, for the consumers
 * that paint outside the CSS cascade.
 */
function withAlpha(color: string, alpha: number): string {
  const parsed = parse(color);
  if (parsed === undefined) return color;
  const formatted = formatRgb({ ...parsed, alpha });
  return formatted.length > 0 ? formatted : color;
}
// An opaque selection keeps text legible over ANSI cell backgrounds as well as
// the terminal background. It matches the old tint over the default surface.
function accessibleSelection(
  selection: string,
  background: string,
): { readonly background: string; readonly foreground: string } {
  const layer = rgb(selection);
  const base = rgb(background);
  if (layer === undefined || base === undefined)
    return { background: "#000000", foreground: "#ffffff" };
  const alpha = layer.alpha ?? 1;
  const composite = {
    mode: "rgb" as const,
    r: layer.r * alpha + base.r * (1 - alpha),
    g: layer.g * alpha + base.g * (1 - alpha),
    b: layer.b * alpha + base.b * (1 - alpha),
  };
  return {
    background: formatRgb(composite),
    foreground:
      wcagContrast(composite, "#ffffff") >= wcagContrast(composite, "#000000")
        ? "#ffffff"
        : "#000000",
  };
}

function buildTerminalTheme(doc: Document, mobile: boolean): ITheme {
  const foreground = resolveCssColor(
    doc,
    "--term-foreground",
    resolveCssColor(doc, "--canvas-foreground", "#000000"),
  );
  const background = resolveCssColor(
    doc,
    "--term-background",
    resolveCssColor(doc, "--canvas", "#ffffff"),
  );
  const primary = resolveCssColor(doc, "--primary", "#3b82f6");
  const selectionBackground = resolveCssColor(
    doc,
    "--term-selection",
    withAlpha(primary, 0.3),
  );
  const desktopSelection = mobile
    ? null
    : accessibleSelection(selectionBackground, background);
  // xterm 6 draws its own scrollbar (a VS Code-derived slider div), so it never
  // sees the app-wide `::-webkit-scrollbar` theme in index.css and would keep
  // its default `foreground @ 20%` slider. Feed it the same `--muted-foreground`
  // steps that theme uses so a terminal tile and a chat pane sitting side by
  // side read as one scrollbar.
  const scrollbarSlider = resolveCssColor(
    doc,
    "--muted-foreground",
    foreground,
  );

  const normals = {} as Record<AnsiName, string>;
  for (const name of ANSI_NAMES) {
    normals[name] = resolveCssColor(doc, `--term-ansi-${name}`, foreground);
  }

  // Brights always synthesize *lighter*, in light mode too. "Bright" is an
  // absolute lightness promise, not an emphasis direction: a dark-assuming TUI
  // paints bright-white on ANSI black, and a darker-shifted bright-white in a
  // light palette lands on black itself (see the light-palette invariant in
  // themes/builtin-palettes.ts).
  const brightDelta = 0.08;
  const brights = {} as Record<AnsiName, string>;
  for (const name of ANSI_NAMES) {
    const raw = readCssVar(doc, `--term-ansi-bright-${name}`);
    brights[name] =
      raw.length > 0 ? rgbify(raw) : shiftLightness(normals[name], brightDelta);
  }

  return {
    foreground,
    background,
    cursor: resolveCssColor(doc, "--term-cursor", foreground),
    cursorAccent: background,
    selectionBackground: desktopSelection?.background ?? selectionBackground,
    ...(desktopSelection === null
      ? {}
      : { selectionForeground: desktopSelection.foreground }),
    scrollbarSliderBackground: withAlpha(scrollbarSlider, 0.35),
    scrollbarSliderHoverBackground: withAlpha(scrollbarSlider, 0.6),
    scrollbarSliderActiveBackground: withAlpha(scrollbarSlider, 0.75),
    // Setting `scrollbar.width` is what enables xterm's overview ruler, and the
    // ruler unconditionally strokes a full-height 1px outline down its own left
    // edge. We want the ruler (find-match marks) but not a hairline rule
    // dividing every terminal from its scrollbar, so paint that outline away.
    overviewRulerBorder: "transparent",
    black: normals.black,
    red: normals.red,
    green: normals.green,
    yellow: normals.yellow,
    blue: normals.blue,
    magenta: normals.magenta,
    cyan: normals.cyan,
    white: normals.white,
    brightBlack: brights.black,
    brightRed: brights.red,
    brightGreen: brights.green,
    brightYellow: brights.yellow,
    brightBlue: brights.blue,
    brightMagenta: brights.magenta,
    brightCyan: brights.cyan,
    brightWhite: brights.white,
  };
}

/**
 * React-side entry point. Re-builds the ITheme whenever the resolved
 * light/dark mode or the active preset changes. The build itself is
 * synchronous, so a component can safely use the returned ITheme inside
 * `new Terminal({ theme })` on its mount effect - avoiding the
 * mount-then-effect flash of default colors.
 */
export function useTerminalTheme(): ITheme {
  const themeRevision = useThemeRevision();
  const { resolvedTheme, themePreset } = useResolvedTheme();
  const mobile = useIsMobileViewport();
  return useMemo(() => {
    // `resolvedTheme` and `themePreset` are part of the memo's cache identity
    // but their values flow in through the CSS cascade (the `.dark` and
    // `[data-theme="X"]` selectors that `getComputedStyle` resolves below)
    // rather than appearing in the closure body. Reference them here so
    // `react-hooks/exhaustive-deps` can verify the deps array is complete.
    resolvedTheme;
    themePreset;
    themeRevision;
    return buildTerminalTheme(document, mobile);
  }, [resolvedTheme, themePreset, themeRevision, mobile]);
}
