import { useSyncExternalStore } from "react";

/**
 * Reserve room for a 320px inspector beside the app at its 768px breakpoint.
 * The 768px mobile viewport check alone would admit a 900px window.
 * Below 1100px, open the full-width Layout page in Settings on entry and
 * close an active session together with its sample tab.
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
