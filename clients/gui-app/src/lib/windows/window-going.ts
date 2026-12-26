const savers = new Set<() => void>();

/**
 * Calls `save` when this window goes, until the returned call. The page is
 * hidden too late for a quit: main takes nothing from a window by then, so a
 * quit goes through `saveBeforeQuit`.
 */
export function onWindowGoing(save: () => void): () => void {
  savers.add(save);
  window.addEventListener("pagehide", save);
  return () => {
    savers.delete(save);
    window.removeEventListener("pagehide", save);
  };
}

/** Saves now what `onWindowGoing` would save as the window goes. */
export function saveBeforeQuit(): void {
  for (const save of savers) save();
}
