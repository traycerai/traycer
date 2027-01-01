import { useSyncExternalStore } from "react";
import { isMac } from "@/lib/keybindings/platform";
import { isPhoneLayoutOnly } from "@/lib/mobile-app";

/**
 * INPUT signal: "is a touch-grade pointer driving this window?"
 *
 * The device counterpart of `useIsMobileViewport()`, which answers a pure
 * layout question. A narrow desktop window is not coarse, and a tablet at
 * desktop width is - so this is the signal for anything that turns on the
 * input hardware rather than on width or on which build is running:
 *
 * - chrome whose CSS is already behind `@media(pointer:fine)` and whose work
 *   is worth skipping when it cannot paint - hover affordances that measure;
 * - whether an action costs a software keyboard, which is what makes
 *   auto-focusing a text field free on one device and expensive on another.
 */
const COARSE_POINTER_QUERY = "(pointer: coarse)";

function subscribeToCoarsePointerQuery(onChange: () => void): () => void {
  const mediaQuery = window.matchMedia(COARSE_POINTER_QUERY);
  mediaQuery.addEventListener("change", onChange);
  return () => mediaQuery.removeEventListener("change", onChange);
}

/**
 * The installed app is touch-first whatever else the device reports: Android
 * ranks a stylus as a fine pointer, so a phone with a pen would otherwise lose
 * the touch floors and summon the keyboard over every picker.
 */
function readCoarsePointerSnapshot(): boolean {
  if (isPhoneLayoutOnly()) return true;
  return window.matchMedia(COARSE_POINTER_QUERY).matches;
}

function readCoarsePointerServerSnapshot(): boolean {
  return false;
}

/**
 * Imperative read of the same query for command-time call sites (key
 * handlers) that must not re-render when the pointer changes.
 */
export function isCoarsePointer(): boolean {
  return readCoarsePointerSnapshot();
}

/**
 * Whether this browser runs on a phone or a tablet. An iPad with a trackpad
 * reports a fine pointer and calls itself a Mac, but has touch points, and no
 * real Mac has any.
 */
export function isPhoneOrTabletBrowser(): boolean {
  return isCoarsePointer() || (isMac() && navigator.maxTouchPoints > 1);
}

export function useCoarsePointer(): boolean {
  return useSyncExternalStore(
    subscribeToCoarsePointerQuery,
    readCoarsePointerSnapshot,
    readCoarsePointerServerSnapshot,
  );
}
