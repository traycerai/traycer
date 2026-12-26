import { useSyncExternalStore } from "react";
import { getMobileAppPlatform } from "@/lib/mobile-app";
import {
  readSafeAreaInsets,
  subscribeToSafeAreaInsets,
} from "@/lib/safe-area-insets";

/** The width of the iPhone Duo's column, on whichever side it is. */
const COLUMN_WIDTH_PX = 84;

/** The short side of the closed Duo's screen. The open one's is 669. */
const CLOSED_SCREEN_SHORT_SIDE_PX = 466;

/**
 * How an iPhone Duo is held where the system keeps an 84pt column down one side
 * of the screen: open on its side, closed and upright, or closed on its side,
 * with the column at that side.
 */
export type StatusColumn =
  | "open"
  | "closed-upright"
  | "closed-left"
  | "closed-right";

/**
 * The column's place, or `null` on a screen without one. The open Duo keeps it
 * at any width the app is given beside another, so the width is not asked. A
 * conventional phone on its side has an inset at both edges, never at one. The
 * iOS keyboard overlays the page, so typing does not change the answer.
 */
export function readStatusColumn(): StatusColumn | null {
  if (getMobileAppPlatform() !== "ios") return null;
  const { left, right, top } = readSafeAreaInsets();
  if (top !== 0) return null;
  const onItsSide = document.documentElement.clientHeight < 600;
  if (left === COLUMN_WIDTH_PX && right === 0) {
    return onItsSide ? "closed-left" : null;
  }
  if (left !== 0 || right !== COLUMN_WIDTH_PX) return null;
  if (onItsSide) return "closed-right";
  return Math.min(window.screen.width, window.screen.height) <=
    CLOSED_SCREEN_SHORT_SIDE_PX
    ? "closed-upright"
    : "open";
}

export function useStatusColumn(): StatusColumn | null {
  return useSyncExternalStore(subscribeToSafeAreaInsets, readStatusColumn);
}
