import { describe, expect, it } from "vitest";
import {
  compositeOverBackground,
  contrastRatio,
} from "@/../__tests__/contrast";
import { THEME_PRESETS } from "@/lib/theme-presets";
import { getBuiltinThemeColors } from "@/lib/themes/builtin-palettes";
import { isThemeToken, type ThemeToken } from "@/lib/themes/theme-definition";

/**
 * The changed-section dot is `--info` on a list item. At rest the item is the
 * card at 40% over the page. Picked, the accent fill is painted over that.
 */

const APPEARANCES = ["light", "dark"] as const;
const FLOOR = 3;

type ThemeColors = Partial<Record<ThemeToken, string>>;

function tokenColor(colors: ThemeColors, token: string): string {
  const raw = isThemeToken(token) ? colors[token] : undefined;
  if (raw === undefined) throw new Error(`palette has no ${token}`);
  const reference = /^var\(--([\w-]+)\)$/.exec(raw);
  if (reference === null) return raw;
  return tokenColor(colors, reference[1]);
}

describe("the info dot", () => {
  it("stays at least 3:1 on a list item at rest and on a picked one", () => {
    const violations: string[] = [];
    for (const preset of THEME_PRESETS) {
      for (const appearance of APPEARANCES) {
        const colors = getBuiltinThemeColors(preset.id, appearance);
        const info = tokenColor(colors, "info");
        const rest = compositeOverBackground(
          tokenColor(colors, "card"),
          0.4,
          tokenColor(colors, "background"),
        );
        const picked = compositeOverBackground(
          tokenColor(colors, "accent"),
          1,
          rest,
        );
        for (const [where, ground] of [
          ["at rest", rest],
          ["picked", picked],
        ] as const) {
          const ratio = contrastRatio(info, ground);
          if (ratio < FLOOR) {
            violations.push(
              `${preset.id} ${appearance} ${where} ${ratio.toFixed(2)}`,
            );
          }
        }
      }
    }
    expect(violations).toEqual([]);
  });
});
