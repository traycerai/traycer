/// <reference types="node" />

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  compositeOverBackground,
  contrastRatio,
  resolveThemeTokens,
  themePresets,
  themeToken,
  type ResolvedThemeMode,
} from "@/../__tests__/contrast";

const css = readFileSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "index.css"),
  "utf8",
);

/**
 * The mixes `index.css` derives from a theme's own tokens, light then dark:
 * read from the source, so a change to a percentage is measured here.
 */
function mixes(token: string): Readonly<Record<ResolvedThemeMode, number>> {
  const found = [
    ...css.matchAll(
      new RegExp(
        `--${token}: color-mix\\(\\s*in srgb,\\s*var\\(--[a-z-]+\\) (\\d+)%`,
        "g",
      ),
    ),
  ].map((match) => Number(match[1]) / 100);
  if (found.length !== 2) throw new Error(`--${token}: expected two mixes`);
  return { light: found[0], dark: found[1] };
}

const SURFACES = ["--background", "--canvas", "--card", "--popover"] as const;
const MODES = ["light", "dark"] as const;

describe("colours index.css mixes from every built-in theme", () => {
  it.each(MODES)("a control's border clears 3:1, mode=%s", (mode) => {
    const alpha = mixes("control-border")[mode];
    for (const preset of themePresets()) {
      const tokens = resolveThemeTokens(preset, mode);
      for (const surface of SURFACES) {
        const under = themeToken(tokens, surface);
        const border = compositeOverBackground(
          themeToken(tokens, "--muted-foreground"),
          alpha,
          under,
        );
        expect(
          contrastRatio(border, under),
          `${preset} ${surface}`,
        ).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it.each(MODES)("a search match's text clears 4.5:1, mode=%s", (mode) => {
    const tint = mixes("search-match")[mode];
    const share = mixes("search-match-foreground")[mode];
    for (const preset of themePresets()) {
      const tokens = resolveThemeTokens(preset, mode);
      const text = compositeOverBackground(
        themeToken(tokens, "--foreground"),
        share,
        mode === "light" ? "#000000" : "#ffffff",
      );
      for (const surface of SURFACES) {
        const mark = compositeOverBackground(
          themeToken(tokens, "--primary"),
          tint,
          themeToken(tokens, surface),
        );
        expect(
          contrastRatio(text, mark),
          `${preset} ${surface}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
