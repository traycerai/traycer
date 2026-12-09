type SurfaceFocusRestore = () => void;

const restores = new Set<SurfaceFocusRestore>();

/**
 * Registers, while a top-level surface holds focus, that surface's own answer
 * to where focus goes inside it, in the order it ranks its endpoints. A close
 * step with nowhere recorded to put focus (an overlay that opened over the
 * body, or whose places are gone) asks it, instead of picking one endpoint for
 * the surface: the Start Page puts a maximized terminal ahead of the composer
 * the panel covers.
 */
export function registerSurfaceFocusRestore(
  restore: SurfaceFocusRestore,
): () => void {
  restores.add(restore);
  return () => {
    restores.delete(restore);
  };
}

/**
 * Runs the focused surface's restore; nothing when no surface registered one.
 * While a switch has not yet unregistered the surface it left, the one that
 * registered last is the one that took focus.
 */
export function restoreFocusedSurfaceFocus(): void {
  let latest: SurfaceFocusRestore | null = null;
  for (const restore of restores) latest = restore;
  latest?.();
}
