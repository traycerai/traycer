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

/**
 * A bot's bubble has no fill of its own, so its text, the person's fill, the
 * quote and inline-code tints, the reveal highlight, the tap ring and the
 * bot's outline all stand on the task's ground. Each colour, alpha and token
 * is read out of source, so a change to any of them is measured against every
 * preset.
 */

const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

interface Tint {
  readonly token: string;
  readonly alpha: number;
}

/** Reads `file` under `src/` and matches `pattern`, throwing by name when it stops matching. */
function matchSource(
  file: string,
  pattern: RegExp,
  label: string,
): RegExpExecArray {
  const match = pattern.exec(readFileSync(path.join(srcDir, file), "utf8"));
  if (match === null) throw new Error(`${file}: expected ${label}`);
  return match;
}

function percent(value: string | undefined): number {
  return Number(value) / 100;
}

const CARDS = "components/courier/courier-cards.tsx";
const GROUND = matchSource(
  "index.css",
  /\.task-ground-scope\s*\{\s*--canvas:\s*var\((--[\w-]+)\);\s*\}/,
  "the `.task-ground-scope` `--canvas` remap",
);
const FILL = matchSource(
  CARDS,
  /COURIER_PERSON_FILL\s*=\s*"bg-foreground\/(\d+) dark:bg-foreground\/(\d+)"/,
  "COURIER_PERSON_FILL as a light and a dark foreground alpha",
);
const OUTLINE = matchSource(
  CARDS,
  /COURIER_BOT_OUTLINE\s*=\s*"border border-([a-z-]+)"/,
  'COURIER_BOT_OUTLINE as "border border-<token>"',
);
const TAP = matchSource(
  "components/courier/use-courier-touch-line.ts",
  /COURIER_TAP_RING\s*=\s*cn\(\s*"[^"]*ring-([a-z-]+)\/(\d+)"/,
  "COURIER_TAP_RING opening with the selection ring, ring-<token>/<alpha>",
);
const QUOTE = matchSource(
  "components/courier/courier-quote-strip.tsx",
  /const GROUND = \{\s*bot: "bg-([a-z-]+)\/(\d+)",/,
  "the bot quote's ground, GROUND.bot, as bg-<token>/<alpha>",
);
const CODE = matchSource(
  "index.css",
  /\[data-courier-bubble\] \.md-prose :where\(:not\(pre\) > code\) \{\s*background: color-mix\(in oklch, currentColor (\d+)%, transparent\);/,
  "the bubble's inline-code color-mix background",
);
const HIGHLIGHT_TINT = matchSource(
  "index.css",
  /\.courier-navigation-highlight::before,\s*\[data-courier-row-box\]\s*>\s*\.courier-navigation-highlight:has\(\[data-courier-highlight-surface\]\)\s*\[data-courier-highlight-surface="bot"\]::before\s*\{\s*z-index:\s*-1;\s*background-color:\s*color-mix\(in srgb, var\(--color-([a-z-]+)\) (\d+)%, transparent\);\s*\}/,
  'the courier navigation highlight ::before tint on unfilled ("bot") surfaces only',
);
const HIGHLIGHT_RING = matchSource(
  "index.css",
  /\.courier-navigation-highlight::after,\s*\[data-courier-row-box\]\s*>\s*\.courier-navigation-highlight:has\(\[data-courier-highlight-surface\]\)\s*\[data-courier-highlight-surface\]::after\s*\{\s*box-shadow:\s*inset 0 0 0 [\d.]+px\s*color-mix\(in srgb, var\(--color-([a-z-]+)\) (\d+)%, transparent\);\s*\}/,
  "the courier navigation highlight ::after ring token across both bubble surfaces",
);
matchSource(
  CARDS,
  /data-courier-highlight-surface="bot"/,
  'CourierBotBubble marked as data-courier-highlight-surface="bot"',
);
matchSource(
  "components/chat/chat-user-message-content.tsx",
  /data-courier-highlight-surface="person"/,
  'UserMessageBubble marked as data-courier-highlight-surface="person"',
);
const DIVIDER = matchSource(
  "components/chat/chat-timeline.tsx",
  /function CourierNewDivider\(\)[\s\S]*?\btext-([a-z]+-foreground)\b/,
  "a text-<token>-foreground in CourierNewDivider",
);

const STAMP = matchSource(
  "components/courier/courier-bubble-stamp.tsx",
  /STAMP_TONE\s*=\s*\{\s*bot:\s*"text-([a-z-]+)",\s*person:\s*"text-([a-z-]+)",?\s*\}\s*as const/,
  'STAMP_TONE as { bot: "text-<token>", person: "text-<token>" }',
);

const GROUND_TOKEN = GROUND[1];
const PERSON_ALPHA: Record<ResolvedThemeMode, number> = {
  light: percent(FILL[1]),
  dark: percent(FILL[2]),
};
const BOT_OUTLINE_TOKEN = `--${OUTLINE[1]}`;
const TAP_RING: Tint = { token: `--${TAP[1]}`, alpha: percent(TAP[2]) };
const QUOTE_TINT: Tint = { token: `--${QUOTE[1]}`, alpha: percent(QUOTE[2]) };
// `currentColor` inside the bubble is the foreground.
const CODE_TINT: Tint = { token: "--foreground", alpha: percent(CODE[1]) };
const REVEAL_TINT: Tint = {
  token: `--${HIGHLIGHT_TINT[1]}`,
  alpha: percent(HIGHLIGHT_TINT[2]),
};
const REVEAL_RING: Tint = {
  token: `--${HIGHLIGHT_RING[1]}`,
  alpha: percent(HIGHLIGHT_RING[2]),
};
const STAMP_BOT_TOKEN = `--${STAMP[1]}`;
const STAMP_PERSON_TOKEN = `--${STAMP[2]}`;
const ACCENT_TEXT_TOKEN = `--${DIVIDER[1]}`;

// WCAG 1.4.3 text, as in layout-editor-contrast.test.ts, and 1.4.11 for an indicator.
const TEXT = 4.5;
const NON_TEXT = 3;
// Not WCAG: floors just below the weakest measured case. The bot's outline is
// weakest in ayu (dark 1.14, light 1.15); the person's fill in everforest
// light (1.08 at /6) and ayu dark (1.25 at /12).
const OUTLINE_FLOOR = 1.12;
const PERSON_FILL_FLOOR: Record<ResolvedThemeMode, number> = {
  light: 1.06,
  dark: 1.2,
};

type Group = "text" | "indicator" | "surface";

interface Pair {
  readonly group: Group;
  readonly name: string;
  readonly floor: number;
  readonly fg: string;
  readonly bg: string;
}

const TRANSLUCENT =
  /^oklch\(([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\/\s*([\d.]+)(%?)\)$/;

/** A token as the opaque colour it paints over `ground`; `themeToken` rejects anything else. */
function flatten(
  tokens: ReadonlyMap<string, string>,
  name: string,
  ground: string,
): string {
  const match = TRANSLUCENT.exec(tokens.get(name) ?? "");
  if (match === null) return themeToken(tokens, name);
  const alpha = Number(match[4]) / (match[5] === "%" ? 100 : 1);
  return compositeOverBackground(
    `oklch(${match[1]} ${match[2]} ${match[3]})`,
    alpha,
    ground,
  );
}

function pairsFor(
  tokens: ReadonlyMap<string, string>,
  mode: ResolvedThemeMode,
): readonly Pair[] {
  const ground = themeToken(tokens, GROUND_TOKEN);
  const foreground = themeToken(tokens, "--foreground");
  const over = (tint: Tint, bg: string): string =>
    compositeOverBackground(themeToken(tokens, tint.token), tint.alpha, bg);
  const person = over(
    { token: "--foreground", alpha: PERSON_ALPHA[mode] },
    ground,
  );
  const botReveal = over(REVEAL_TINT, ground);
  const text = (name: string, fg: string, bg: string): Pair => ({
    group: "text",
    name,
    floor: TEXT,
    fg,
    bg,
  });
  return [
    text("foreground on ground", foreground, ground),
    // Person bubbles omit the `::before` reveal tint (verified by HIGHLIGHT_TINT
    // above), so their text stands on `person` both at rest and when highlighted.
    text("foreground on person fill", foreground, person),
    text(
      "muted-foreground on ground",
      themeToken(tokens, "--muted-foreground"),
      ground,
    ),
    text(
      `bot's time stamp (${STAMP_BOT_TOKEN}) on ground`,
      themeToken(tokens, STAMP_BOT_TOKEN),
      ground,
    ),
    text(
      `person's time stamp (${STAMP_PERSON_TOKEN}) on person fill`,
      themeToken(tokens, STAMP_PERSON_TOKEN),
      person,
    ),
    text("foreground on quote tint", foreground, over(QUOTE_TINT, ground)),
    text("foreground on inline-code tint", foreground, over(CODE_TINT, ground)),
    text(
      `${ACCENT_TEXT_TOKEN} on ground`,
      themeToken(tokens, ACCENT_TEXT_TOKEN),
      ground,
    ),
    text("foreground on bot reveal highlight", foreground, botReveal),
    {
      group: "indicator",
      name: "reveal ring on bot reveal highlight",
      floor: NON_TEXT,
      fg: over(REVEAL_RING, botReveal),
      bg: botReveal,
    },
    {
      group: "indicator",
      name: "reveal ring on person reveal highlight",
      floor: NON_TEXT,
      fg: over(REVEAL_RING, person),
      bg: person,
    },
    {
      group: "indicator",
      name: "tap ring on ground",
      floor: NON_TEXT,
      fg: over(TAP_RING, ground),
      bg: ground,
    },
    {
      group: "surface",
      name: `bot outline (${BOT_OUTLINE_TOKEN}) on ground`,
      floor: OUTLINE_FLOOR,
      fg: flatten(tokens, BOT_OUTLINE_TOKEN, ground),
      bg: ground,
    },
    {
      group: "surface",
      name: "person fill on ground",
      floor: PERSON_FILL_FLOOR[mode],
      fg: person,
      bg: ground,
    },
  ];
}

function violationsFor(
  mode: ResolvedThemeMode,
  group: Group,
): readonly string[] {
  const violations: string[] = [];
  for (const preset of themePresets()) {
    const tokens = resolveThemeTokens(preset, mode);
    for (const pair of pairsFor(tokens, mode)) {
      if (pair.group !== group) continue;
      const ratio = contrastRatio(pair.fg, pair.bg);
      if (ratio < pair.floor) {
        violations.push(
          `${preset}/${mode}: ${pair.name} ${ratio.toFixed(2)} (floor ${pair.floor})`,
        );
      }
    }
  }
  return violations;
}

describe("a bot's conversation on its task's ground", () => {
  it.each(["light", "dark"] as const)(
    "keeps every text pair on the ground and its tints at 4.5:1, mode=%s",
    (mode) => {
      expect(violationsFor(mode, "text")).toEqual([]);
    },
  );

  it.each(["light", "dark"] as const)(
    "keeps the reveal ring and the tap ring at 3:1 against what they sit on, mode=%s",
    (mode) => {
      expect(violationsFor(mode, "indicator")).toEqual([]);
    },
  );

  it.each(["light", "dark"] as const)(
    "keeps the bot's outline and the person's fill a distinct surface from the ground, mode=%s",
    (mode) => {
      expect(violationsFor(mode, "surface")).toEqual([]);
    },
  );
});
