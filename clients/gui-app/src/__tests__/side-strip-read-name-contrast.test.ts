/// <reference types="node" />

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { formatHex, interpolate } from "culori";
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
const toneMatch =
  /READ_NAME_TONE_CLASS\s*=\s*"text-\[color-mix\(in_oklab,\s*var\(--([\w-]+)\)_(\d+(?:\.\d+)?)%,\s*var\(--([\w-]+)\)\)\]"/.exec(
    tokensSource,
  );
if (toneMatch === null) {
  throw new Error(
    "side-strip-tokens.ts: expected READ_NAME_TONE_CLASS as text-[color-mix(in_oklab,var(--A)_P%,var(--B))]",
  );
}
const [, mutedToken, mutedPercent, foregroundToken] = toneMatch;
const mutedShare = Number(mutedPercent) / 100;

/**
 * These floors hold the measured read-name tone against the surface it stands
 * on: desktop --shell-ground (painted by app-column-frame's
 * md:bg-shell-ground) and phone --canvas. Everforest light is below WCAG
 * 1.4.3's 4.5:1 on the desktop ground; this guard keeps the tone from getting
 * worse unnoticed. The helper's "default" palette is neutral; the app's own
 * default preset is traycer-green.
 */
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
    light: { shell: 8.82, canvas: 11.18 },
    dark: { shell: 13.04, canvas: 12.3 },
  },
  "traycer-green": {
    light: { shell: 9.23, canvas: 11.7 },
    dark: { shell: 14.0, canvas: 12.78 },
  },
  amoled: {
    light: { shell: 8.03, canvas: 10.18 },
    dark: { shell: 10.98, canvas: 12.27 },
  },
  dracula: {
    light: { shell: 7.18, canvas: 9.15 },
    dark: { shell: 13.17, canvas: 9.14 },
  },
  catppuccin: {
    light: { shell: 4.87, canvas: 6.23 },
    dark: { shell: 11.67, canvas: 9.15 },
  },
  github: {
    light: { shell: 7.05, canvas: 8.96 },
    dark: { shell: 9.75, canvas: 8.78 },
  },
  gruvbox: {
    light: { shell: 5.97, canvas: 7.64 },
    dark: { shell: 10.68, canvas: 7.62 },
  },
  "tokyo-night": {
    light: { shell: 5.04, canvas: 6.52 },
    dark: { shell: 10.59, canvas: 8.63 },
  },
  nord: {
    light: { shell: 6.5, canvas: 8.33 },
    dark: { shell: 15.83, canvas: 9.97 },
  },
  ayu: {
    light: { shell: 4.5, canvas: 5.72 },
    dark: { shell: 8.17, canvas: 7.51 },
  },
  everforest: {
    light: { shell: 4.02, canvas: 5.13 },
    dark: { shell: 10.15, canvas: 6.38 },
  },
  rose: {
    light: { shell: 8.82, canvas: 11.18 },
    dark: { shell: 13.04, canvas: 12.3 },
  },
  blue: {
    light: { shell: 8.82, canvas: 11.18 },
    dark: { shell: 13.04, canvas: 12.3 },
  },
  violet: {
    light: { shell: 8.82, canvas: 11.18 },
    dark: { shell: 13.04, canvas: 12.3 },
  },
  green: {
    light: { shell: 8.82, canvas: 11.18 },
    dark: { shell: 13.04, canvas: 12.3 },
  },
  orange: {
    light: { shell: 8.82, canvas: 11.18 },
    dark: { shell: 13.04, canvas: 12.3 },
  },
  pink: {
    light: { shell: 8.82, canvas: 11.18 },
    dark: { shell: 13.04, canvas: 12.3 },
  },
};

/**
 * The one case below 4.5:1: everforest light on the desktop ground, where the
 * foreground itself (an unread name's colour) is under 4.5:1, so no tone
 * dimmer than it can reach it. The test checks that reason still holds.
 */
const WCAG_EXCEPTION = {
  preset: "everforest",
  mode: "light" as const,
  surface: "shell" as const,
  measured: 4.05,
  reason: "everforest's foreground itself is below 4.5:1 on shell-ground",
};

function mixedReadTone(tokens: ReadonlyMap<string, string>): string {
  const muted = themeToken(tokens, `--${mutedToken}`);
  const foreground = themeToken(tokens, `--${foregroundToken}`);
  const mix = interpolate([muted, foreground], "oklab");
  const mixed = mix(1 - mutedShare);
  return formatHex(mixed);
}

describe("read task name tone contrast", () => {
  it.each(["light", "dark"] as const)(
    "matches pinned figures and WCAG contrast in every preset, mode=%s",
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
        const tone = mixedReadTone(tokens);
        const surfaces: ReadonlyArray<{
          name: "shell" | "canvas";
          color: string;
        }> = [
          { name: "shell", color: shellGroundColor(tokens, mode) },
          { name: "canvas", color: themeToken(tokens, "--canvas") },
        ];
        for (const { name, color } of surfaces) {
          const contrast = contrastRatio(tone, color);
          const floor = floors[mode][name];
          if (contrast < floor) {
            violations.push(
              `${preset}/${mode}/${name}: ${contrast.toFixed(2)}:1 (floor ${floor.toFixed(2)}:1)`,
            );
          }
          const isException =
            preset === WCAG_EXCEPTION.preset &&
            mode === WCAG_EXCEPTION.mode &&
            name === WCAG_EXCEPTION.surface;
          if (isException) {
            const foregroundContrast = contrastRatio(
              themeToken(tokens, `--${foregroundToken}`),
              color,
            );
            if (foregroundContrast >= 4.5) {
              violations.push(
                `${preset}/${mode}/${name}: the foreground reaches ${foregroundContrast.toFixed(2)}:1, so the exception no longer holds`,
              );
            }
            if (contrast >= 4.5) {
              violations.push(
                `${preset}/${mode}/${name}: exception reached ${contrast.toFixed(2)}:1; remove ${WCAG_EXCEPTION.reason}`,
              );
            }
            if (Math.abs(contrast - WCAG_EXCEPTION.measured) > 0.02) {
              violations.push(
                `${preset}/${mode}/${name}: exception measured ${contrast.toFixed(2)}:1, expected about ${WCAG_EXCEPTION.measured.toFixed(2)}:1 (${WCAG_EXCEPTION.reason})`,
              );
            }
          } else if (contrast < 4.5) {
            violations.push(
              `${preset}/${mode}/${name}: ${contrast.toFixed(2)}:1 is below WCAG 1.4.3's 4.5:1`,
            );
          }
        }
      }
      expect(violations).toEqual([]);
    },
  );
});
