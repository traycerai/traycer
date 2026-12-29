import { useSyncExternalStore } from "react";
import { getMobileAppPlatform } from "@/lib/mobile-app";
import {
  readSafeAreaInsets,
  subscribeToSafeAreaInsets,
} from "@/lib/safe-area-insets";

/** The width of the iPhone Duo's column, on whichever side it is. */
const COLUMN_WIDTH_PX = 84;

/** The open Duo's short side. The closed one is 678 tall upright. */
const OPEN_SHORT_SIDE_PX = 669;

/** The height of the strip over the open Duo held upright. */
const STRIP_HEIGHT_PX = 82;

/**
 * How an iPhone Duo is held where the system keeps space beside its clock: an
 * 84pt column down one side of the screen when open on its side, closed and
 * upright, or closed on its side, with the column at that side; and a strip
 * across the top when open and upright.
 */
export type StatusColumn =
  | "open"
  | "open-upright"
  | "closed-upright"
  | "closed-left"
  | "closed-right";

/**
 * The column's place, or `null` on a screen without one. The open Duo keeps it
 * at any width the app is given beside another, so the width is not asked. A
 * conventional phone on its side has an inset at both edges, never at one. The
 * strip counts only at the screen's full width, where the clock is at its end:
 * folding and leaving the app report its inset at the closed size too. The
 * iOS keyboard overlays the page, so typing does not change the answer.
 */
export function readStatusColumn(): StatusColumn | null {
  if (getMobileAppPlatform() !== "ios") return null;
  const { left, right, top } = readSafeAreaInsets();
  // `window.screen` keeps the closed screen's size after the phone is opened.
  const { clientWidth, clientHeight: height } = document.documentElement;
  if (top === STRIP_HEIGHT_PX && left === 0 && right === 0) {
    return clientWidth === OPEN_SHORT_SIDE_PX ? "open-upright" : null;
  }
  if (top !== 0) return null;
  if (left === COLUMN_WIDTH_PX && right === 0) {
    return height < 600 ? "closed-left" : null;
  }
  if (left !== 0 || right !== COLUMN_WIDTH_PX) return null;
  if (height < 600) return "closed-right";
  return height > OPEN_SHORT_SIDE_PX ? "closed-upright" : "open";
}

export function useStatusColumn(): StatusColumn | null {
  return useSyncExternalStore(subscribeToSafeAreaInsets, readStatusColumn);
}
