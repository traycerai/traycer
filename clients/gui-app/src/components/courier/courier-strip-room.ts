import type { CSSProperties } from "react";

/**
 * The strip of a bubble's actions beside it, off a touch screen: 8px from the
 * bubble, 28px per button and, between its conversation actions (Reply,
 * React, the thread) and its utility ones (details, copy, Edit), a 1px rule
 * with 4px clear on each side. Sizes in rem, so they follow the app's text
 * size, except the rule.
 */
const GAP_REM = 0.5;
const BUTTON_REM = 1.75;
const DIVIDER_CLEAR_REM = 0.5;
const DIVIDER_RULE_PX = 1;

/**
 * The most buttons a strip beside a bubble holds: a bot's Reply, React, the
 * thread, details and copy; a person's Reply, the thread, details, copy and
 * Edit. Every bubble keeps room for this many, so a bubble that reaches its
 * widest still has its actions beside it. A strip given a button more than
 * this would no longer fit beside a bubble at its widest and would float on
 * the bubble's edge instead.
 */
export const COURIER_STRIP_MOST_BUTTONS = 5;

/** The width in px a strip of `buttons` needs, at the app's rem `rem`. */
export function courierStripWidthPx(
  rem: number,
  buttons: number,
  divider: boolean,
): number {
  return (
    rem * (GAP_REM + BUTTON_REM * buttons) +
    (divider ? rem * DIVIDER_CLEAR_REM + DIVIDER_RULE_PX : 0)
  );
}

/**
 * The room a bubble keeps free in its column for the widest strip, as
 * `--courier-strip-room`, which the bubble's width cap subtracts
 * (`COURIER_BOT_BUBBLE_WIDTH`, `COURIER_PERSON_BUBBLE_WIDTH`).
 */
export const COURIER_STRIP_ROOM_STYLE = {
  "--courier-strip-room": `calc(${String(
    GAP_REM + BUTTON_REM * COURIER_STRIP_MOST_BUTTONS + DIVIDER_CLEAR_REM,
  )}rem + ${String(DIVIDER_RULE_PX)}px)`,
} as CSSProperties;
