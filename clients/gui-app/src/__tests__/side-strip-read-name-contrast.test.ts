/// <reference types="node" />

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  contrastRatio,
  resolveThemeTokens,
  shellGroundColor,
  themePresets,
  themeToken,
  type ResolvedThemeMode,
} from "@/../__tests__/contrast";

const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tokensSource = readFileSync(
  path.join(srcDir, "components/layout/tabs/side-strip/side-strip-tokens.ts"),
  "utf8",
);
const toneMatch = /READ_NAME_TONE_CLASS\s*=\s*"text-([a-z-]+)"/.exec(
  tokensSource,
);
if (toneMatch === null) {
  throw new Error(
    "side-strip-tokens.ts: expected READ_NAME_TONE_CLASS as text-<token>",
  );
}
const READ_NAME_TONE = `--${toneMatch[1]}`;

/** The helper's `default` preset resolves to neutral; the app default is traycer-green. These floors hold the measured read-name tone against the surface it stands on: desktop --shell-ground (painted by app-column-frame's md:bg-shell-ground) and phone --canvas. Several light presets fall below WCAG 1.4.3's 4.5:1 on desktop. This keeps the tone from getting worse unnoticed. */
const FLOOR: Readonly<
  Partial<
    Record<
      string,
      Readonly<
        Record<ResolvedThemeMode, Readonly<{ shell: number; canvas: number }>>
      >
    >
  >
> = {
  default: {
    light: { shell: 3.71, canvas: 4.71 },
    dark: { shell: 8.07, canvas: 7.61 },
  },
  "traycer-green": {
    light: { shell: 4.51, canvas: 5.72 },
    dark: { shell: 8.81, canvas: 8.04 },
  },
  amoled: {
    light: { shell: 3.83, canvas: 4.86 },
    dark: { shell: 7.17, canvas: 8.01 },
  },
  dracula: {
    light: { shell: 4.75, canvas: 6.06 },
    dark: { shell: 8.67, canvas: 6.02 },
  },
  catppuccin: {
    light: { shell: 4.28, canvas: 5.47 },
    dark: { shell: 9.37, canvas: 7.35 },
  },
  github: {
    light: { shell: 4.12, canvas: 5.23 },
    dark: { shell: 6.81, canvas: 6.13 },
  },
  gruvbox: {
    light: { shell: 4.47, canvas: 5.72 },
    dark: { shell: 7.4, canvas: 5.28 },
  },
  "tokyo-night": {
    light: { shell: 4.45, canvas: 5.75 },
    dark: { shell: 8.61, canvas: 7.02 },
  },
  nord: {
    light: { shell: 4.98, canvas: 6.38 },
    dark: { shell: 14.65, canvas: 9.23 },
  },
  ayu: {
    light: { shell: 4.19, canvas: 5.33 },
    dark: { shell: 5.85, canvas: 5.38 },
  },
  everforest: {
    light: { shell: 4.04, canvas: 5.15 },
    dark: { shell: 8.72, canvas: 5.48 },
  },
  rose: {
    light: { shell: 3.71, canvas: 4.71 },
    dark: { shell: 8.07, canvas: 7.61 },
  },
  blue: {
    light: { shell: 3.71, canvas: 4.71 },
    dark: { shell: 8.07, canvas: 7.61 },
  },
  violet: {
    light: { shell: 3.71, canvas: 4.71 },
    dark: { shell: 8.07, canvas: 7.61 },
  },
  green: {
    light: { shell: 3.71, canvas: 4.71 },
    dark: { shell: 8.07, canvas: 7.61 },
  },
  orange: {
    light: { shell: 3.71, canvas: 4.71 },
    dark: { shell: 8.07, canvas: 7.61 },
  },
  pink: {
    light: { shell: 3.71, canvas: 4.71 },
    dark: { shell: 8.07, canvas: 7.61 },
  },
};

describe("read task name tone contrast", () => {
  it.each(["light", "dark"] as const)(
    "clears the shell ground and phone canvas floors in every preset, mode=%s",
    (mode) => {
      const violations: string[] = [];
      for (const preset of themePresets()) {
        const floors = FLOOR[preset];
        if (floors === undefined) {
          throw new Error(
            `missing read-name contrast floors for preset ${preset}`,
          );
        }
        const tokens = resolveThemeTokens(preset, mode);
        const foreground = themeToken(tokens, READ_NAME_TONE);
        const surfaces: ReadonlyArray<{
          name: "shell" | "canvas";
          color: string;
        }> = [
          { name: "shell", color: shellGroundColor(tokens, mode) },
          { name: "canvas", color: themeToken(tokens, "--canvas") },
        ];
        for (const { name, color } of surfaces) {
          const contrast = contrastRatio(foreground, color);
          const floor = floors[mode][name];
          if (contrast < floor) {
            violations.push(
              `${preset}/${name}: ${contrast.toFixed(2)}:1 (floor ${floor}:1)`,
            );
          }
        }
      }
      expect(violations).toEqual([]);
    },
  );
});
