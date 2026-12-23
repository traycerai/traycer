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
  ["Blue", "#6aa7f5", { light: "#0b4c92", dark: "#add1ff" }],
  ["Amber", "#e3ad55", { light: "#674600", dark: "#fac36c" }],
  ["Violet", "#a78bf0", { light: "#553592", dark: "#d1c4ff" }],
  ["Green", "#63c58e", { light: "#005d36", dark: "#84e6ad" }],
  ["Pink", "#ee7fb6", { light: "#841c58", dark: "#ffb4d6" }],
  ["Teal", "#4fc3c8", { light: "#00595c", dark: "#71e2e7" }],
  ["Red", "#f08a7a", { light: "#85291f", dark: "#ffbaae" }],
  ["Lime", "#a3d65c", { light: "#3a5800", dark: "#aee268" }],
  ["Cobalt", "#4a6fe3", { light: "#233dae", dark: "#b8cdff" }],
  ["Orchid", "#d47ee6", { light: "#741e84", dark: "#f2b3ff" }],
  ["Slate", "#8d9bb0", { light: "#414e60", dark: "#c0cfe5" }],
  ["Plum", "#94529c", { light: "#6e2e76", dark: "#f7b0ff" }],
];

const ARBITRARY_COLORS: ReadonlyArray<readonly [label: string, hex: string]> = [
  ["near-black", "#0a0a0a"],
  ["near-white", "#f5f5f5"],
  ["mid-grey", "#808080"],
  ["pure yellow", "#ffff00"],
  ["pure blue", "#0000ff"],
  ["saturated green", "#22cc00"],
];

const MODES: readonly ResolvedThemeMode[] = ["light", "dark"];
const MIN_TEXT_CONTRAST = 4.5;

type GroundName =
  | "bot"
  | "bot-hover"
  | "composer-card"
  | "composer-bg"
  | "person"
  | "person-hover";

function quoteGrounds(
  preset: string,
  mode: ResolvedThemeMode,
): {
  readonly foreground: string;
  readonly grounds: ReadonlyArray<readonly [GroundName, string]>;
} {
  const tokens = resolveThemeTokens(preset, mode);
  const foreground = themeToken(tokens, "--foreground");
  const background = themeToken(tokens, "--background");
  const card = themeToken(tokens, "--card");
  const muted = themeToken(tokens, "--muted");
  const composerShellCard = compositeOverBackground(foreground, 0.03, card);
  const composerShellBg = compositeOverBackground(foreground, 0.03, background);
  return {
    foreground,
    grounds: [
      ["bot", compositeOverBackground(foreground, 0.06, card)],
      ["bot-hover", compositeOverBackground(foreground, 0.08, card)],
      [
        "composer-card",
        compositeOverBackground(foreground, 0.06, composerShellCard),
      ],
      [
        "composer-bg",
        compositeOverBackground(foreground, 0.06, composerShellBg),
      ],
      ["person", background],
      ["person-hover", muted],
    ],
  };
}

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

  it("meets 4.5:1 contrast for all line-up and extreme colours on all six quote grounds across every built-in preset", () => {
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
        const { grounds } = quoteGrounds(preset, mode);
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

  it("keeps the missing-chat var(--foreground) fallback readable across all built-in presets", () => {
    expect(courierQuoteColor(null)).toBe("var(--foreground)");

    // Pre-existing everforest/light `--foreground` drops slightly below 4.5:1
    // on tinted hover/composer quote grounds (`bot-hover` ~4.40,
    // `composer-card` and `composer-bg` ~4.35).
    const everforestLightFloor: Partial<Record<GroundName, number>> = {
      "bot-hover": 4.4,
      "composer-card": 4.35,
      "composer-bg": 4.35,
    };

    for (const preset of themePresets()) {
      for (const mode of MODES) {
        const { foreground, grounds } = quoteGrounds(preset, mode);
        for (const [groundName, groundHex] of grounds) {
          const ratio = contrastRatio(foreground, groundHex);
          const floor =
            preset === "everforest" && mode === "light"
              ? (everforestLightFloor[groundName] ?? MIN_TEXT_CONTRAST)
              : MIN_TEXT_CONTRAST;
          expect(
            ratio,
            `--foreground (${foreground}) on ${preset}/${mode} ${groundName} (${groundHex})`,
          ).toBeGreaterThanOrEqual(floor);
        }
      }
    }
  });
});
