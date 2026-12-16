/**
 * The capsule of a bubble's actions beside it, off a touch screen: 8px from
 * the bubble, a 4px shell around 28px keys with no gap between them. Sizes in
 * rem, so they follow the app's text size.
 */
const GAP_REM = 0.5;
const SHELL_REM = 0.25;
const KEY_REM = 1.75;

/** The folded capsule's columns: Reply over two of them, then the rest. */
const FOLD_COLUMNS = 3;

/**
 * The most buttons a capsule holds: a bot's Reply, React, the thread, details
 * and copy; a person's Reply, Edit, the thread, details and copy. Every bubble
 * keeps room for this many in one row, so a bubble that reaches its widest
 * still has its actions in one row beside it. A capsule given a button more
 * than this would no longer fit beside a bubble at its widest.
 */
export const COURIER_STRIP_MOST_BUTTONS = 5;

/** The room in px a one-row capsule of `buttons` needs beside its bubble. */
export function courierCapsuleRowRoomPx(rem: number, buttons: number): number {
  return rem * (GAP_REM + 2 * SHELL_REM + KEY_REM * buttons);
}

/**
 * The room in px the folded capsule needs beside its bubble (`width`), and
 * its height (`height`): two rows of three keys.
 */
export function courierCapsuleFoldPx(rem: number): {
  readonly width: number;
  readonly height: number;
} {
  return {
    width: rem * (GAP_REM + 2 * SHELL_REM + KEY_REM * FOLD_COLUMNS),
    height: rem * (2 * SHELL_REM + 2 * KEY_REM),
  };
}

/** The gap in px between a bubble and the capsule beside it. */
export function courierCapsuleGapPx(rem: number): number {
  return rem * GAP_REM;
}

/**
 * The room a bubble keeps free in its column for the widest capsule, as CSS:
 * the bubble sets it as `--courier-strip-room`, which its width cap subtracts
 * (`COURIER_BOT_BUBBLE_WIDTH`, `COURIER_PERSON_BUBBLE_WIDTH`). It is a pixel
 * more than the one-row capsule needs ({@link courierCapsuleRowRoomPx}): the
 * width bubbles have always kept, so no message rewraps when the actions
 * change form.
 */
export const COURIER_STRIP_ROOM = `calc(${String(
  GAP_REM + 2 * SHELL_REM + KEY_REM * COURIER_STRIP_MOST_BUTTONS,
)}rem + 1px)`;
