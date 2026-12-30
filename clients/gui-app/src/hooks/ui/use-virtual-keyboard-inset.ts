import * as React from "react";
import { isMobileApp, isWebApp } from "@/lib/mobile-app";

/**
 * Differences below this are not a keyboard: no soft keyboard is this short,
 * while iOS toolbar expand/collapse can leave the layout and visual viewports
 * disagreeing by up to ~100px at rest. Without the floor that disagreement
 * would read as permanent phantom padding.
 */
const MIN_KEYBOARD_INSET_PX = 120;

/**
 * Height (CSS px) of the layout viewport currently covered by the on-screen
 * keyboard, or 0 when no keyboard is up (or the browser resizes the layout
 * itself, e.g. Android with `interactive-widget=resizes-content`, which
 * leaves nothing covered). The installed iOS app ALSO overlays (`resize:
 * none`) and its shell handles the lift
 * through the `--keyboard-inset` safe-height tokens, and so does the website
 * (`startBrowserKeyboardInset`), so a surface lifts itself by this measurement
 * in neither (`surfaceLiftsForKeyboard`).
 *
 * iOS Safari never resizes the page for the keyboard: it overlays it, so a
 * bar at the bottom of the `h-dvh` app shell disappears behind it. The
 * covered amount is layout-viewport height minus the visual viewport's height
 * and top offset (iOS shifts the visual viewport when it scrolls a focused
 * field into view). `document.documentElement.clientHeight` is the layout
 * anchor here - `window.innerHeight` is useless for this on iOS because it
 * tracks the visual viewport and shrinks with the keyboard.
 */
export function readVirtualKeyboardInset(): number {
  const viewport = window.visualViewport ?? null;
  if (viewport === null) return 0;
  // Pinch zoom shrinks visualViewport.height (CSS px scale with zoom) while
  // the layout viewport doesn't move - at 2x the formula would report half
  // the screen as "keyboard". Zoom is deliberately reachable, so bail to 0
  // rather than mis-measure.
  if (viewport.scale !== 1) return 0;
  const layoutHeight = document.documentElement.clientHeight;
  const inset = Math.round(layoutHeight - viewport.height - viewport.offsetTop);
  return inset < MIN_KEYBOARD_INSET_PX ? 0 : inset;
}

/**
 * Whether the visible part of the page is a keyboard shorter than the page.
 * Not `readVirtualKeyboardInset() > 0`: that is what stays covered, which is
 * nothing once Safari has slid the page up by the whole keyboard.
 */
function readKeyboardCoversPage(): boolean {
  const viewport = window.visualViewport ?? null;
  if (viewport === null || viewport.scale !== 1) return false;
  const short = document.documentElement.clientHeight - viewport.height;
  return short >= MIN_KEYBOARD_INSET_PX;
}

/** Where the visible part of the page starts; 0 while pinched in. */
function readVisibleTop(): number {
  const viewport = window.visualViewport ?? null;
  if (viewport === null || viewport.scale !== 1) return 0;
  return Math.max(0, Math.round(viewport.offsetTop));
}

/**
 * Whether a surface pads itself by the measurement. In the installed app and on
 * the website the shell already subtracts `--keyboard-inset`.
 */
export function surfaceLiftsForKeyboard(): boolean {
  return !isMobileApp() && !isWebApp();
}

export function subscribeToViewportChanges(onChange: () => void): () => void {
  const viewport = window.visualViewport ?? null;
  if (viewport === null) return () => {};
  // `resize` covers keyboard show/hide; `scroll` covers iOS moving the visual
  // viewport within the layout viewport while the keyboard stays up.
  viewport.addEventListener("resize", onChange);
  viewport.addEventListener("scroll", onChange);
  return () => {
    viewport.removeEventListener("resize", onChange);
    viewport.removeEventListener("scroll", onChange);
  };
}

/**
 * Gives the website the installed iPhone app's one number for the keyboard:
 * writes its measured height to `--keyboard-inset`, which every full-height
 * surface, dialog, sheet and picker subtracts. 0 where the browser shrinks the
 * page itself, while the person has pinched in, and on a computer. Called once
 * by the website's entry; answers how to stop.
 *
 * Also writes `--visible-top`: how far iOS Safari has slid the page up to clear
 * the keyboard, taking what is fixed to its top out of sight.
 */
export function startBrowserKeyboardInset(): () => void {
  const write = (): void => {
    const { style } = document.documentElement;
    style.setProperty("--keyboard-inset", `${readVirtualKeyboardInset()}px`);
    style.setProperty("--visible-top", `${readVisibleTop()}px`);
  };
  write();
  return subscribeToViewportChanges(write);
}

function readServerSnapshot(): number {
  return 0;
}

function skipViewportSubscription(): () => void {
  return () => undefined;
}

export function useVirtualKeyboardInset(): number {
  return useVirtualKeyboardInsetWhen(true);
}

/** A hidden keyboard accessory needs neither layout reads nor viewport events. */
export function useVirtualKeyboardInsetWhen(active: boolean): number {
  return React.useSyncExternalStore(
    active ? subscribeToViewportChanges : skipViewportSubscription,
    active ? readVirtualKeyboardInset : readServerSnapshot,
    readServerSnapshot,
  );
}

function readServerCovered(): boolean {
  return false;
}

export function useKeyboardCoversPageWhen(active: boolean): boolean {
  return React.useSyncExternalStore(
    active ? subscribeToViewportChanges : skipViewportSubscription,
    active ? readKeyboardCoversPage : readServerCovered,
    readServerCovered,
  );
}
