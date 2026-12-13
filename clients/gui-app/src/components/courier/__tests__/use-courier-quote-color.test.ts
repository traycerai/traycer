import { describe, expect, it } from "vitest";
import {
  compositeOverBackground,
  contrastRatio,
  resolveThemeTokens,
  themePresets,
  themeToken,
  type ResolvedThemeMode,
} from "@/../__tests__/contrast";
import {
  courierQuoteColor,
  courierQuoteColorPair,
  type CourierQuoteColorPair,
} from "@/components/courier/use-courier-quote-color";
import { MASCOT_COLOR_LINE_UP } from "@/lib/task-bots/mascot-mark";

const EXPECTED_LINE_UP_PAIRS: ReadonlyArray<
  readonly [name: string, hex: string, pair: CourierQuoteColorPair]
> = [
  ["Blue", "#6aa7f5", { light: "#0f4f95", dark: "#9cc7ff" }],
  ["Amber", "#e3ad55", { light: "#6b4800", dark: "#f0ba62" }],
  ["Violet", "#a78bf0", { light: "#583896", dark: "#c9b7ff" }],
  ["Green", "#63c58e", { light: "#006038", dark: "#7adca4" }],
  ["Pink", "#ee7fb6", { light: "#87205b", dark: "#ffa3ce" }],
  ["Teal", "#4fc3c8", { light: "#005c5f", dark: "#67d9de" }],
  ["Red", "#f08a7a", { light: "#882c21", dark: "#ffab9d" }],
  ["Lime", "#a3d65c", { light: "#3d5b00", dark: "#a4d85e" }],
  ["Cobalt", "#4a6fe3", { light: "#2541b1", dark: "#aac3ff" }],
  ["Orchid", "#d47ee6", { light: "#772287", dark: "#efa3ff" }],
  ["Slate", "#8d9bb0", { light: "#445163", dark: "#b7c5db" }],
  ["Plum", "#94529c", { light: "#713179", dark: "#eea6f6" }],
];

const ARBITRARY_COLORS: ReadonlyArray<readonly [label: string, hex: string]> = [
  ["near-black", "#0a0a0a"],
  ["near-white", "#f5f5f5"],
  ["mid-grey", "#808080"],
  ["pure yellow", "#ffff00"],
  ["pure blue", "#0000ff"],
];

const MODES: readonly ResolvedThemeMode[] = ["light", "dark"];
const MIN_TEXT_CONTRAST = 4.5;

describe("courierQuoteColorPair and courierQuoteColor", () => {
  it("pins every mascot line-up colour to its exact light/dark hex pair and light-dark() CSS value", () => {
    expect(EXPECTED_LINE_UP_PAIRS.map(([, hex]) => hex)).toEqual(
      MASCOT_COLOR_LINE_UP.map((entry) => entry.hex),
    );

    for (const [name, hex, expected] of EXPECTED_LINE_UP_PAIRS) {
      expect(courierQuoteColorPair(hex), name).toEqual(expected);
      expect(courierQuoteColor(hex), name).toBe(
        `light-dark(${expected.light}, ${expected.dark})`,
      );
    }

    expect(courierQuoteColor(null)).toBe("var(--foreground)");
  });

  it("memoises the computed pair per colour regardless of hex casing", () => {
    const first = courierQuoteColorPair("#6aa7f5");
    const repeat = courierQuoteColorPair("#6aa7f5");
    const upper = courierQuoteColorPair("#6AA7F5");

    expect(repeat).toBe(first);
    expect(upper).toBe(first);
  });

  it("meets 4.5:1 contrast for all line-up and extreme colours on all three quote grounds across every built-in preset", () => {
    const presets = themePresets();
    expect(presets).toEqual(
      expect.arrayContaining(["default", "tokyo-night", "everforest", "nord"]),
    );

    const colors: ReadonlyArray<readonly [string, string]> = [
      ...MASCOT_COLOR_LINE_UP.map((entry): readonly [string, string] => [
        entry.name,
        entry.hex,
      ]),
      ...ARBITRARY_COLORS,
    ];

    for (const preset of presets) {
      for (const mode of MODES) {
        const tokens = resolveThemeTokens(preset, mode);
        const foreground = themeToken(tokens, "--foreground");
        const background = themeToken(tokens, "--background");
        const card = themeToken(tokens, "--card");
        const grounds: ReadonlyArray<readonly [string, string]> = [
          ["bot", compositeOverBackground(foreground, 0.06, card)],
          ["bar", compositeOverBackground(foreground, 0.06, background)],
          ["person", background],
        ];

        for (const [label, hex] of colors) {
          const textColor = courierQuoteColorPair(hex)[mode];
          for (const [groundName, groundHex] of grounds) {
            const ratio = contrastRatio(textColor, groundHex);
            expect(
              ratio,
              `${label} (${hex} -> ${textColor}) on ${preset}/${mode} ${groundName} (${groundHex})`,
            ).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
          }
        }
      }
    }
  });
});
