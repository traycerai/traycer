import { useSyncExternalStore } from "react";

/**
 * The mobile breakpoint alone would admit a 900px window with little
 * room beside the 380px inspector. Below 1100px, route entry to Layout
 * settings and close a running session with its sample tab.
 */
export const LAYOUT_EDITOR_MIN_WIDTH = 1100;

/**
 * Imperative read, for the command-time call sites that must not re-render on
 * a resize: the door, and the live session's own watcher.
 */
export function layoutEditorFitsWindow(): boolean {
  return window.innerWidth >= LAYOUT_EDITOR_MIN_WIDTH;
}

/**
 * Use resize so the hook and live session both recheck window.innerWidth.
 * A media query could disagree with that measurement.
 */
export function subscribeLayoutEditorFitsWindow(
  onChange: () => void,
): () => void {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
}

export function useLayoutEditorFitsWindow(): boolean {
  return useSyncExternalStore(
    subscribeLayoutEditorFitsWindow,
    layoutEditorFitsWindow,
    serverSnapshot,
  );
}

function serverSnapshot(): boolean {
  return true;
}
