import { useEffectEvent, useLayoutEffect, useRef } from "react";
import { remeasureTileSurfaceGeometry } from "@/components/epic-canvas/surface-host/tile-surface-geometry-coordinator";

/**
 * Re-reads every hosted slot when a surface that was shown, and still is, has
 * a new placement. Hosted chat bodies (`StableTileSurfaceHost`) are positioned
 * by rects the geometry coordinator reads inside a ResizeObserver callback,
 * and a ResizeObserver reports SIZE changes only. A placement change can move
 * a surface without resizing it - "Reverse views" swaps the two sides' `left`
 * offsets while each side keeps its width (`1 - leftRatio` on the other side
 * is the width it already had) - and without this the two hosted bodies stay
 * painted at their pre-swap rects while the tab strips and sidebars around
 * them have already crossed over.
 *
 * A surface the change shows or hides goes between `display:none` and a box,
 * which the ResizeObserver does report, so a plain tab switch reads nothing
 * here: a read in a layout effect lays the document out before paint, once
 * more than the frame itself does.
 *
 * `shownPlacements` maps each shown surface to a key that is unique to the
 * surface and changes exactly when its placement does. Layout effect, not
 * effect: the placement styles land in this same commit and the re-read has to
 * see them before paint. Parent layout effects run after the children's, so
 * every record's own registration already exists by then.
 */
export function useRemeasureMovedSurfaces(
  shownPlacements: ReadonlyMap<string, string>,
): void {
  const signature = Array.from(shownPlacements.values()).join("\u001f");
  const shownBeforeRef = useRef<ReadonlyMap<string, string>>(new Map());
  const remeasureIfMoved = useEffectEvent((): void => {
    const before = shownBeforeRef.current;
    shownBeforeRef.current = shownPlacements;
    for (const [surface, placement] of shownPlacements) {
      const previous = before.get(surface);
      if (previous !== undefined && previous !== placement) {
        remeasureTileSurfaceGeometry();
        return;
      }
    }
  });
  useLayoutEffect(() => {
    remeasureIfMoved();
  }, [signature]);
}
