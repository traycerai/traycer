/// <reference types="node" />

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { converter } from "culori";
import { describe, expect, it } from "vitest";
import {
  contrastRatio,
  resolveThemeTokens,
  shellGroundColor,
  shellGroundOffsets,
  themePresets,
  themeToken,
  type ResolvedThemeMode,
} from "@/../__tests__/contrast";

/**
 * `--shell-ground`: `oklch(from var(--canvas) max(calc(l -
 * X), calc(X - l)) c h)`, i.e. groundL = |canvasL - X|, has to read as a
 * distinct surface from BOTH `--canvas` and `--background` in every builtin
 * preset, light and dark - including Amoled's pure-black canvas, which a
 * plain `l - X` would clamp to 0 (the old `color-mix(..., black)` token's
 * 1:1 ground). This is structural surface differentiation, not text
 * contrast: the header/strip go transparent over the ground and can still
 * carry text on it, so this asserts a real, non-collapsing separation, not
 * WCAG's 3:1 indicator bar.
 */

const SHELL_GROUND_OFFSETS = shellGroundOffsets();
const LIGHT_OFFSET = SHELL_GROUND_OFFSETS.light;
const DARK_OFFSET = SHELL_GROUND_OFFSETS.dark;
const toOklch = converter("oklch");

/** Parses a validated theme token; throws by name rather than defaulting. */
function parseOklch(token: string): {
  l: number;
  c: number;
  h: number | undefined;
} {
  const parsed = toOklch(token);
  if (parsed === undefined) throw new Error(`could not parse colour: ${token}`);
  return { l: parsed.l, c: parsed.c, h: parsed.h };
}

// Floors below the weakest measured case per mode (tokyo-night/light/background
// ΔL ~0.0399, github/dark/background ΔL ~0.1002), so a real regression fails
// while float rounding across presets does not.
const MIN_DELTA_L: Record<ResolvedThemeMode, number> = {
  light: 0.035,
  dark: 0.09,
};
const MIN_CONTRAST: Record<ResolvedThemeMode, number> = {
  light: 1.05,
  dark: 1.005,
};

describe("--shell-ground", () => {
  it("mixes |canvasL - X| in both branches, offsets read off index.css", () => {
    // Amoled's L:0 canvas needs to travel further before it reads as a
    // distinct dark surface at all.
    expect(DARK_OFFSET).toBeGreaterThan(LIGHT_OFFSET);
  });

  it.each(["light", "dark"] as const)(
    "stays a real, non-collapsing surface from --canvas and --background in every preset, mode=%s",
    (mode) => {
      const violations: string[] = [];
      for (const preset of themePresets()) {
        const tokens = resolveThemeTokens(preset, mode);
        const groundCss = shellGroundColor(tokens, mode);
        const groundL = Number(/oklch\(([\d.]+)/.exec(groundCss)?.[1]);
        for (const surface of ["canvas", "background"] as const) {
          const surfaceToken = themeToken(tokens, `--${surface}`);
          const surfaceL = parseOklch(surfaceToken).l;
          const deltaL = Math.abs(groundL - surfaceL);
          const contrast = contrastRatio(groundCss, surfaceToken);
          if (deltaL < MIN_DELTA_L[mode] || contrast < MIN_CONTRAST[mode]) {
            violations.push(
              `${preset}/${surface}: ΔL ${deltaL.toFixed(4)} (floor ${MIN_DELTA_L[mode]}), contrast ${contrast.toFixed(4)} (floor ${MIN_CONTRAST[mode]})`,
            );
          }
        }
      }
      expect(violations).toEqual([]);
    },
  );

  it("reflects Amoled's pure-black dark canvas up to a non-zero ground - the case the reflection exists for", () => {
    const tokens = resolveThemeTokens("amoled", "dark");
    expect(parseOklch(themeToken(tokens, "--canvas")).l).toBe(0);
    expect(shellGroundColor(tokens, "dark")).toContain(
      `oklch(${DARK_OFFSET.toFixed(6)}`,
    );
  });
});

/**
 * Inside a task `.task-ground-scope` lifts the canvas to another token, the
 * task's ground, and the task list beside the task stands on the shell ground.
 * The list has to read as the darker of the two in every preset, light and
 * dark: lighter, or level, and the task loses its edge against the list.
 */
const css = readFileSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "index.css"),
  "utf8",
);
const TASK_GROUND =
  /\.task-ground-scope\s*\{\s*--canvas:\s*var\((--[\w-]+)\);\s*\}/.exec(css);
if (TASK_GROUND === null) {
  throw new Error(".task-ground-scope: not the expected `--canvas` remap");
}
const TASK_GROUND_TOKEN = TASK_GROUND[1];

// Floors below the weakest measured step per mode (amoled/dark ΔL ~0.0378,
// tokyo-night/light ΔL ~0.0399).
const MIN_TASK_STEP_L: Record<ResolvedThemeMode, number> = {
  light: 0.035,
  dark: 0.03,
};

describe("the task list beside a task", () => {
  it.each(["light", "dark"] as const)(
    "stands on a darker ground than the task's in every preset, mode=%s",
    (mode) => {
      const offset = mode === "light" ? LIGHT_OFFSET : DARK_OFFSET;
      const violations: string[] = [];
      for (const preset of themePresets()) {
        const tokens = resolveThemeTokens(preset, mode);
        const groundL = Math.abs(
          parseOklch(themeToken(tokens, "--canvas")).l - offset,
        );
        const taskL = parseOklch(themeToken(tokens, TASK_GROUND_TOKEN)).l;
        if (taskL - groundL < MIN_TASK_STEP_L[mode]) {
          violations.push(
            `${preset}: task ground L ${taskL.toFixed(4)}, list ${groundL.toFixed(4)} (step floor ${MIN_TASK_STEP_L[mode]})`,
          );
        }
      }
      expect(violations).toEqual([]);
    },
  );
});
