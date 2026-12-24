import {
  flip,
  offset,
  shift,
  size,
  type Middleware,
  type Padding,
} from "@floating-ui/dom";

import { readNativeKeyboardInsetPx } from "@/lib/native-keyboard";
import { readSafeAreaInsets } from "@/lib/safe-area-insets";

const MENU_CARET_GAP_PX = 6;
const MENU_VIEWPORT_PADDING_PX = 8;

// Open-time preference only: how much room a side needs before it is worth
// opening into. The rendered menu routinely exceeds this - a full roster of
// files or terminals grows the list to its `max-h` viewport cap - and that is
// fine, because `flip()` re-picks the side once the real height is known and
// `shift()` clamps the menu inside the usable viewport on both axes. Nothing
// here bounds the menu.
const MENU_HEIGHT_ESTIMATE = 280;

export type ComposerMenuPlacement = "bottom-start" | "top-start";

/**
 * Strips along each edge of the viewport that are on screen but not the
 * menu's to use: the device's safe-area insets (status bar, sensor housing,
 * home indicator) and the software keyboard covering the bottom. The menu is
 * portalled outside `#root`, so none of the app's own safe-area reservation
 * applies to it. Every edge is 0 wherever nothing covers the viewport -
 * desktop, the browser, and shells whose OS resizes the page for the keyboard.
 */
export interface ComposerMenuReservedEdges {
  readonly topPx: number;
  readonly bottomPx: number;
  readonly leftPx: number;
  readonly rightPx: number;
}

/**
 * The edges as they stand right now. Read on every positioning pass: the
 * keyboard moves them while a menu is open, and `subscribeNativeKeyboardState`
 * is the signal that it has.
 */
export function readComposerMenuReservedEdges(): ComposerMenuReservedEdges {
  const insets = readSafeAreaInsets();
  return {
    topPx: insets.top,
    // The larger, not the sum: the keyboard's height is its whole frame,
    // which already covers the home-indicator strip beneath it.
    bottomPx: Math.max(insets.bottom, readNativeKeyboardInsetPx()),
    leftPx: insets.left,
    rightPx: insets.right,
  };
}

/**
 * The fewest result rows a menu kept clear of the composer's row still shows:
 * what `clearOfRow`'s `rowsHeightPx` has to hold.
 */
export const COMPOSER_MENU_ROWS_ABOVE_ROW = 3;

/**
 * `reserved` with the composer's own row added to the bottom edge, so the menu
 * ends above it: on the keyboard focus layout's one row, the query being typed
 * sits in that row, and a menu over it hides what the person types. The row
 * comes off only while the room above it, between the gutters, still holds the
 * menu down to its third result row (`rowsHeightPx`, measured from the menu's
 * top, header included). With less room the rows win: the menu keeps
 * `reserved` and runs over the row.
 */
export function clearOfRow(
  reserved: ComposerMenuReservedEdges,
  rowTopPx: number,
  viewportHeightPx: number,
  rowsHeightPx: number,
): ComposerMenuReservedEdges {
  const room = rowTopPx - reserved.topPx - 2 * MENU_VIEWPORT_PADDING_PX;
  if (rowsHeightPx > room) return reserved;
  return {
    ...reserved,
    bottomPx: Math.max(reserved.bottomPx, viewportHeightPx - rowTopPx),
  };
}

/**
 * `reserved` with the composer being typed in, and the changes bar standing on
 * it, added to the bottom edge: a preview over them hides the draft, the model
 * and Send. A menu opened under the draft (`menuTopPx`) keeps `reserved`.
 */
export function clearOfComposer(
  reserved: ComposerMenuReservedEdges,
  menuTopPx: number,
): ComposerMenuReservedEdges {
  const shell =
    document.activeElement?.closest<HTMLElement>("[data-composer-shell]") ??
    null;
  if (shell === null) return reserved;
  // An open list makes the frame tall, and a preview above it is far from its
  // row.
  const bar = shell
    .closest('[data-testid="chat-tile"]')
    ?.querySelector<HTMLElement>(
      '[data-testid="chat-dock-frame"]:not([data-dock-list-open])',
    );
  const barRect = bar?.getBoundingClientRect() ?? null;
  const shellTop = shell.getBoundingClientRect().top;
  const top =
    barRect === null || barRect.height === 0
      ? shellTop
      : Math.min(shellTop, barRect.top);
  // A short menu above the draft can start inside the bar.
  if (menuTopPx >= shellTop) return reserved;
  return {
    ...reserved,
    bottomPx: Math.max(reserved.bottomPx, window.innerHeight - top),
  };
}

/**
 * The padding the composer's floating surfaces keep from the viewport: a small
 * gutter on every side, plus that side's reserved edge.
 */
export function composerMenuViewportPadding(
  reserved: ComposerMenuReservedEdges,
): Padding {
  return {
    top: MENU_VIEWPORT_PADDING_PX + reserved.topPx,
    bottom: MENU_VIEWPORT_PADDING_PX + reserved.bottomPx,
    left: MENU_VIEWPORT_PADDING_PX + reserved.leftPx,
    right: MENU_VIEWPORT_PADDING_PX + reserved.rightPx,
  };
}

/**
 * Positioning for the composer's picker menu, opened at `bottom-start` or
 * `top-start` of the caret. The area it may use is the viewport less the
 * padding and the `reserved` edges, so the menu never occupies the strip the
 * software keyboard covers.
 *
 * - `flip()` picks the side of the caret with room for the menu, and within
 *   that side the start/end alignment that overflows least.
 * - `shift()` then clamps the menu inside that area on BOTH axes.
 *   Horizontally, that is what keeps a menu opened at a caret near either
 *   edge fully on screen; the menu's width is capped at 90% of the viewport's,
 *   so on any real screen the clamp has room. Vertically, a menu taller than
 *   the room on either side of the caret is slid back into the area, over the
 *   caret line if need be, rather than left with its header or rows out of
 *   reach.
 * - `size()` caps the menu's height at the area's height, so a menu taller
 *   than the whole area - a long list above an open keyboard - scrolls its
 *   list instead of running past either edge.
 */
export function composerMenuMiddleware(
  reserved: ComposerMenuReservedEdges,
): Array<Middleware> {
  const padding = composerMenuViewportPadding(reserved);
  return [
    offset(MENU_CARET_GAP_PX),
    flip({ padding }),
    shift({ mainAxis: true, crossAxis: true, padding }),
    size({
      padding,
      apply: ({ availableHeight, elements }) => {
        elements.floating.style.maxHeight = `${Math.max(0, Math.floor(availableHeight))}px`;
      },
    }),
  ];
}

/**
 * The side of the caret the menu opens on, judged against the same usable
 * area `composerMenuMiddleware` positions it in. No rect yet falls back to
 * below; the menu repositions once the rect becomes available.
 */
export function initialComposerMenuPlacement(
  caret: DOMRect | null,
  viewportHeight: number,
  reserved: ComposerMenuReservedEdges,
): ComposerMenuPlacement {
  if (caret === null) return "bottom-start";
  const spaceBelow = viewportHeight - reserved.bottomPx - caret.bottom;
  const spaceAbove = caret.top - reserved.topPx;
  if (spaceBelow >= MENU_HEIGHT_ESTIMATE) return "bottom-start";
  if (spaceAbove >= MENU_HEIGHT_ESTIMATE) return "top-start";
  return spaceBelow >= spaceAbove ? "bottom-start" : "top-start";
}
