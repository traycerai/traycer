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
const surfaceCss = readFileSync(
  path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
    "styles/theme-surfaces.css",
  ),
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

/** How much of its popover a dark raised surface keeps. */
function raisedShare(): number {
  const found =
    /--raised-surface:\s*color-mix\(in srgb,\s*var\(--popover\)\s*(\d+)%/.exec(
      css,
    );
  if (found === null) throw new Error("--raised-surface: expected a dark mix");
  return Number(found[1]) / 100;
}

/** The surfaces a dark list is on, with a menu's and a popover's lifted one. */
function darkGrounds(
  tokens: ReadonlyMap<string, string>,
): ReadonlyArray<readonly [string, string]> {
  return [
    ...SURFACES.map((name) => [name, themeToken(tokens, name)] as const),
    [
      "raised",
      compositeOverBackground(
        themeToken(tokens, "--foreground"),
        1 - raisedShare(),
        themeToken(tokens, "--popover"),
      ),
    ],
  ];
}

function destructiveShareForPreset(
  preset: string,
  shares: readonly number[],
): number {
  if (preset === "nord") return shares[4];
  if (preset === "everforest") return shares[3];
  if (preset === "dracula") return shares[2];
  if (preset === "catppuccin" || preset === "gruvbox") return shares[1];
  return shares[0];
}

/** `--input` over `under`; the default dark theme's is itself see-through. */
function inputFill(
  tokens: ReadonlyMap<string, string>,
  share: number,
  under: string,
): string {
  const veil = /^oklch\(1 0 0 \/ (\d+)%\)$/.exec(tokens.get("--input") ?? "");
  return veil === null
    ? compositeOverBackground(themeToken(tokens, "--input"), share, under)
    : compositeOverBackground(
        "#ffffff",
        (Number(veil[1]) / 100) * share,
        under,
      );
}

describe("colours index.css mixes from every built-in theme", () => {
  it.each(MODES)(
    "keeps picker details and unavailable choices readable, mode=%s",
    (mode) => {
      const lightInkShares = [
        ...surfaceCss.matchAll(
          /color-mix\(in srgb, var\(--popover-foreground\) (\d+)%, black\)/g,
        ),
      ].map((match) => Number(match[1]) / 100);
      expect(lightInkShares).toHaveLength(3);
      const rowShares = [
        ...surfaceCss.matchAll(
          /--menu-row-fill:\s*color-mix\(in srgb,\s*var\(--foreground\)\s*(\d+)%/g,
        ),
      ].map((match) => Number(match[1]) / 100);
      const edgeShares = [
        ...surfaceCss.matchAll(
          /--menu-row-edge:\s*color-mix\(in srgb,\s*var\(--foreground\)\s*(\d+)%/g,
        ),
      ].map((match) => Number(match[1]) / 100);
      const mutedShare =
        /--raised-muted-foreground:\s*color-mix\(\s*in srgb,\s*var\(--muted-foreground\)\s*(\d+)%/.exec(
          css,
        );
      const draculaShare =
        /--raised-muted-foreground:\s*color-mix\(\s*in srgb,\s*var\(--muted-foreground\)\s*(\d+)%/.exec(
          surfaceCss,
        );
      const surfaceShare =
        /--raised-surface:\s*color-mix\(in srgb,\s*var\(--popover\)\s*(\d+)%/.exec(
          css,
        );
      if (
        rowShares.length !== 3 ||
        edgeShares.length !== 2 ||
        mutedShare === null ||
        draculaShare === null ||
        surfaceShare === null
      )
        throw new Error("Missing picker contrast rules");
      for (const preset of themePresets()) {
        const tokens = resolveThemeTokens(preset, mode);
        const foreground = themeToken(tokens, "--foreground");
        const popover = themeToken(tokens, "--popover");
        const plate =
          mode === "light"
            ? popover
            : compositeOverBackground(
                foreground,
                1 - Number(surfaceShare[1]) / 100,
                popover,
              );
        const fill = compositeOverBackground(
          foreground,
          mode === "light"
            ? rowShares[0]
            : rowShares[preset === "everforest" ? 2 : 1],
          plate,
        );
        const inks =
          mode === "light"
            ? lightInkShares.map((share) =>
                compositeOverBackground(
                  themeToken(tokens, "--popover-foreground"),
                  share,
                  "#000000",
                ),
              )
            : [
                compositeOverBackground(
                  "#ffffff",
                  1 -
                    Number(
                      preset === "dracula" ? draculaShare[1] : mutedShare[1],
                    ) /
                      100,
                  themeToken(tokens, "--muted-foreground"),
                ),
                themeToken(tokens, "--popover-foreground"),
              ];
        for (const ink of inks) {
          expect(
            contrastRatio(ink, plate),
            `${preset} unavailable`,
          ).toBeGreaterThanOrEqual(4.5);
          expect(
            contrastRatio(ink, fill),
            `${preset} picker detail`,
          ).toBeGreaterThanOrEqual(4.5);
        }
        const edge = compositeOverBackground(
          foreground,
          edgeShares[mode === "light" ? 0 : 1],
          fill,
        );
        expect(
          contrastRatio(edge, fill),
          `${preset} row edge inside`,
        ).toBeGreaterThanOrEqual(3);
        expect(
          contrastRatio(edge, plate),
          `${preset} row edge outside`,
        ).toBeGreaterThanOrEqual(3);
      }
    },
  );

  it("keeps desktop dark menu text readable on raised and highlighted surfaces", () => {
    const surface =
      /--raised-surface:\s*color-mix\(in srgb,\s*var\(--popover\)\s*(\d+)%/.exec(
        css,
      );
    const rows = [
      ...surfaceCss.matchAll(
        /--menu-row-fill:\s*color-mix\(in srgb,\s*var\(--foreground\)\s*(\d+)%/g,
      ),
    ];
    const row = rows.at(1);
    const everforestRow = rows.at(2);
    const cue = [
      ...surfaceCss.matchAll(
        /--menu-row-edge:\s*color-mix\(in srgb,\s*var\(--foreground\)\s*(\d+)%/g,
      ),
    ].at(-1);
    const muted =
      /--raised-muted-foreground:\s*color-mix\(\s*in srgb,\s*var\(--muted-foreground\)\s*(\d+)%/.exec(
        css,
      );
    const draculaMuted =
      /--raised-muted-foreground:\s*color-mix\(\s*in srgb,\s*var\(--muted-foreground\)\s*(\d+)%/.exec(
        surfaceCss,
      );
    if (
      surface === null ||
      row === undefined ||
      everforestRow === undefined ||
      muted === null ||
      cue === undefined ||
      draculaMuted === null
    )
      throw new Error("Missing raised surface tokens");
    const destructiveShares = [
      ...surfaceCss.matchAll(/--raised-danger-share:\s*(\d+)%/g),
    ].map((match) => Number(match[1]) / 100);
    if (destructiveShares.length !== 5)
      throw new Error("Missing raised destructive shares");
    for (const preset of themePresets()) {
      const tokens = resolveThemeTokens(preset, "dark");
      const dialog = themeToken(tokens, "--popover");
      const foreground = themeToken(tokens, "--foreground");
      const raised = compositeOverBackground(
        foreground,
        1 - Number(surface[1]) / 100,
        dialog,
      );
      const highlighted = compositeOverBackground(
        foreground,
        Number(preset === "everforest" ? everforestRow[1] : row[1]) / 100,
        raised,
      );
      const raisedMuted = compositeOverBackground(
        "#ffffff",
        1 - Number(preset === "dracula" ? draculaMuted[1] : muted[1]) / 100,
        themeToken(tokens, "--muted-foreground"),
      );
      expect(contrastRatio(raised, dialog), preset).toBeGreaterThanOrEqual(
        1.18,
      );
      for (const background of [raised, highlighted]) {
        expect(
          contrastRatio(themeToken(tokens, "--popover-foreground"), background),
          preset,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(raisedMuted, background),
          preset,
        ).toBeGreaterThanOrEqual(4.5);
      }
      expect(
        contrastRatio(themeToken(tokens, "--accent-foreground"), highlighted),
        preset,
      ).toBeGreaterThanOrEqual(4.5);
      const destructive = themeToken(tokens, "--destructive");
      const destructiveShare = destructiveShareForPreset(
        preset,
        destructiveShares,
      );
      const destructiveInk = compositeOverBackground(
        destructive,
        destructiveShare,
        "#ffffff",
      );
      const destructiveFocus = highlighted;
      expect(
        contrastRatio(destructiveInk, raised),
        `${preset} destructive`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(destructiveInk, destructiveFocus),
        `${preset} destructive focused`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(
          compositeOverBackground(foreground, Number(cue[1]) / 100, raised),
          raised,
        ),
        `${preset} row edge`,
      ).toBeGreaterThanOrEqual(3);
    }
  });

  it.each(MODES)("a control's border clears 3:1, mode=%s", (mode) => {
    const alpha = mixes("control-border")[mode];
    for (const preset of themePresets()) {
      const tokens = resolveThemeTokens(preset, mode);
      for (const surface of SURFACES) {
        const plain = themeToken(tokens, surface);
        const grounds = {
          plain,
          // An outline button's or a search field's own fill, and a chosen row.
          field: inputFill(tokens, 0.3, plain),
          chosen: compositeOverBackground(
            themeToken(tokens, "--foreground"),
            0.08,
            plain,
          ),
        };
        for (const [ground, under] of Object.entries(grounds)) {
          const border = compositeOverBackground(
            themeToken(tokens, "--muted-foreground"),
            alpha,
            under,
          );
          expect(
            contrastRatio(border, under),
            `${preset} ${surface} ${ground}`,
          ).toBeGreaterThanOrEqual(3);
        }
      }
    }
  });

  it.each(MODES)("a list's active row is edged at 3:1, mode=%s", (mode) => {
    const alpha = mixes("row-cue")[mode];
    for (const preset of themePresets()) {
      const tokens = resolveThemeTokens(preset, mode);
      const grounds =
        mode === "dark"
          ? darkGrounds(tokens)
          : SURFACES.map((name) => [name, themeToken(tokens, name)] as const);
      for (const [name, surface] of grounds) {
        const edge = compositeOverBackground(
          themeToken(tokens, "--foreground"),
          alpha,
          surface,
        );
        expect(
          contrastRatio(edge, surface),
          `${preset} ${name}`,
        ).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it.each(MODES)("a search match's text clears 4.5:1, mode=%s", (mode) => {
    const dark = mode === "dark";
    const lightInkShare =
      Number(
        /--search-match-foreground: color-mix\(in srgb, var\(--foreground\) (\d+)%, black\)/.exec(
          css,
        )?.[1],
      ) / 100;
    const [fill, ink] = dark
      ? [mixes("search-match")[mode], "--background"]
      : [mixes("search-match")[mode], "--foreground"];
    for (const preset of themePresets()) {
      const tokens = resolveThemeTokens(preset, mode);
      const text = dark
        ? themeToken(tokens, ink)
        : compositeOverBackground(
            themeToken(tokens, ink),
            lightInkShare,
            "#000000",
          );
      const grounds = dark
        ? darkGrounds(tokens)
        : SURFACES.map((name) => [name, themeToken(tokens, name)] as const);
      for (const [surface, plain] of grounds) {
        const rows = {
          plain,
          // The row a palette's keys are on (`ROW_CLASSNAME`), and a menu's.
          palette: compositeOverBackground(
            themeToken(tokens, "--primary"),
            0.14,
            themeToken(tokens, "--popover"),
          ),
          highlighted: compositeOverBackground(
            themeToken(tokens, "--foreground"),
            mixes("row-highlight")[mode],
            plain,
          ),
        };
        for (const [row, under] of Object.entries(rows)) {
          const mark = compositeOverBackground(
            themeToken(tokens, dark ? "--foreground" : "--primary"),
            fill,
            under,
          );
          expect(
            contrastRatio(text, mark),
            `${preset} ${surface} ${row}`,
          ).toBeGreaterThanOrEqual(4.5);
          if (dark) {
            expect(
              contrastRatio(mark, under),
              `${preset} ${surface} ${row} fill`,
            ).toBeGreaterThanOrEqual(3);
          }
        }
      }
    }
  });
});
