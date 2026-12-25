import { useSyncExternalStore } from "react";
import { getMobileAppPlatform } from "@/lib/mobile-app";
import {
  readSafeAreaInsets,
  subscribeToSafeAreaInsets,
} from "@/lib/safe-area-insets";

/**
 * Whether the screen is the open iPhone Duo on its side, whose clock and radios
 * sit in an 84pt column at the right. The column is there at any width the app
 * is given beside another, so the width is not asked. A conventional phone's
 * landscape inset is its camera, where no control may go, and the closed Duo is
 * under 600 tall either way it is held on its side. The iOS keyboard overlays
 * the page, so typing does not change the answer.
 */
export function readStatusColumn(): boolean {
  if (getMobileAppPlatform() !== "ios") return false;
  const { left, right, top } = readSafeAreaInsets();
  return (
    left === 0 &&
    top === 0 &&
    right === 84 &&
    document.documentElement.clientHeight >= 600
  );
}

export function useStatusColumn(): boolean {
  return useSyncExternalStore(subscribeToSafeAreaInsets, readStatusColumn);
}
