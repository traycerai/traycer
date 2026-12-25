import { resolveThemeColors } from "@/lib/themes/builtin-palettes";
import {
  isThemeToken,
  normalizeThemeColor,
  type ThemeColors,
  type ThemeToken,
} from "@/lib/themes/theme-definition";
import type { ThemePreset } from "@/lib/theme-presets";

export type Appearance = "light" | "dark";

/** Every color the app draws with. */
export interface AppColors {
  readonly background: string;
  readonly card: string;
  readonly text: string;
  readonly border: string;
  readonly primary: string;
  readonly notification: string;
  readonly muted: string;
  readonly sent: string;
  readonly error: string;
  readonly surface: string;
  readonly selected: string;
  readonly notice: string;
  readonly success: string;
  readonly sheet: string;
  readonly row: string;
  readonly fill: string;
  readonly accent: string;
  readonly onAccent: string;
  readonly onPrimary: string;
  readonly danger: string;
}

/** The theme colors this app draws, so the only ones worth editing here. */
export const drawnTokens: ReadonlySet<ThemeToken> = new Set([
  "background",
  "foreground",
  "card",
  "popover",
  "primary",
  "primary-foreground",
  "secondary",
  "muted-foreground",
  "accent",
  "border",
  "destructive",
  "success",
  "warning",
]);

type Channels = readonly [number, number, number, number];

function channels(hex: string): Channels {
  const at = (index: number) =>
    parseInt(hex.slice(1 + index * 2, 3 + index * 2), 16);
  return [at(0), at(1), at(2), hex.length > 7 ? at(3) : 255];
}

function hexOf(color: readonly number[]): string {
  return `#${color
    .map((channel) => Math.round(channel).toString(16).padStart(2, "0"))
    .join("")}`;
}

/** `from` moved toward `to`, as an opaque `#rrggbb`. */
function mix(from: string, to: string, amount: number): string {
  const [red, green, blue] = channels(from);
  const target = channels(to);
  const step = (value: number, index: 0 | 1 | 2) =>
    value + (target[index] - value) * amount;
  return hexOf([step(red, 0), step(green, 1), step(blue, 2)]);
}

/** `color` as it looks on `under`, as an opaque `#rrggbb`. */
function over(color: string, under: string): string {
  return mix(color, under, 1 - channels(color)[3] / 255);
}

/** WCAG relative luminance. */
function luminance(hex: string): number {
  const [red, green, blue] = channels(hex);
  const linear = (channel: number) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
}

export function contrastRatio(one: string, other: string): number {
  const [low, high] = [luminance(one), luminance(other)].toSorted(
    (left, right) => left - right,
  );
  return ((high ?? 0) + 0.05) / ((low ?? 0) + 0.05);
}

/** One of a theme's colors as `#rrggbbaa`, or null when it sets none. */
export function themeColor(
  base: ThemePreset,
  appearance: Appearance,
  custom: ThemeColors | undefined,
  token: ThemeToken,
): string | null {
  const source = resolveThemeColors(base, appearance, custom);
  const read = (wanted: ThemeToken): string | null => {
    const value = source[wanted];
    if (value === undefined) return null;
    const reference = /^var\(--([\w-]+)\)$/.exec(value)?.[1];
    if (reference === undefined) return normalizeThemeColor(value);
    return isThemeToken(reference) && reference !== wanted
      ? read(reference)
      : null;
  };
  return read(token);
}

/**
 * A theme's colors in the roles a phone's screens have. All but `fill` are
 * opaque `#rrggbb`, because screens add an opacity of their own to them.
 */
export function appColors(
  base: ThemePreset,
  appearance: Appearance,
  custom: ThemeColors | undefined,
): AppColors {
  const dark = appearance === "dark";
  const own = (token: ThemeToken) =>
    themeColor(base, appearance, custom, token);
  const background = over(
    own("background") ?? (dark ? "#0a0a0a" : "#fafafa"),
    dark ? "#000000" : "#ffffff",
  );
  const read = (token: ThemeToken, fallback: string) =>
    over(own(token) ?? fallback, background);
  const text = read("foreground", dark ? "#f5f5f5" : "#171717");
  // Grouped lists need their cards to stand off the page.
  const flat = dark
    ? mix(background, text, 0.05)
    : mix(background, "#ffffff", 0.5);
  const themed = read("card", flat);
  const card = themed === background ? flat : themed;
  const primary = read("primary", text);
  const onPrimary = read("primary-foreground", background);
  const danger = read("destructive", dark ? "#ff453a" : "#d92d20");
  const surface = mix(background, text, 0.03);
  return {
    background,
    card,
    text,
    border: read("border", mix(background, text, 0.15)),
    primary,
    notification: danger,
    muted: read("muted-foreground", mix(background, text, 0.6)),
    sent: read("secondary", mix(background, text, 0.08)),
    error: danger,
    surface,
    selected: read("accent", mix(background, text, 0.1)),
    notice: read("warning", dark ? "#e9b64f" : "#94600b"),
    success: read("success", dark ? "#7cca78" : "#248241"),
    sheet: dark ? read("popover", surface) : surface,
    row: dark ? mix(read("popover", surface), text, 0.05) : card,
    fill: `${text}1f`,
    accent: primary,
    onAccent: onPrimary,
    onPrimary,
    danger,
  };
}

/**
 * Text and borders at another contrast: below 100 they fade into the
 * background, above it they move toward black or white.
 */
export function withContrast<Colors extends AppColors>(
  colors: Colors,
  contrast: number,
): Colors {
  if (contrast === 100) return colors;
  const { background, text, muted, border } = colors;
  const white = contrastRatio(background, "#ffffff");
  const black = contrastRatio(background, "#000000");
  const target =
    contrast < 100 ? background : white > black ? "#ffffff" : "#000000";
  const amount = Math.abs(contrast - 100) / 100;
  return {
    ...colors,
    text: mix(text, target, amount),
    muted: mix(muted, target, amount),
    border: mix(border, target, amount),
  };
}
