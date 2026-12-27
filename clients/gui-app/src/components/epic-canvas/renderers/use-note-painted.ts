import { useLayoutEffect, type RefObject } from "react";
import {
  noteOpeningPainted,
  type OpeningPart,
} from "@/stores/chats/opening-transcript";

const ON_SCREEN = { opacityProperty: true, visibilityProperty: true } as const;

/**
 * Notes `part`, which this render draws, once the `tile` can be seen in a frame
 * or, for what is drawn beside it, the place the tile is in. The tile alone is
 * invisible while a wait covers it, and both are behind another tab.
 *
 * A size observer reports inside the frame, after its layout and right before
 * its paint, so no word of the host can come between the two. A frame that does
 * not show it is no paint: the next one is asked again.
 */
export function useNotePainted(
  part: OpeningPart | null,
  tile: RefObject<HTMLElement | null>,
  where: "in the tile" | "beside it",
): void {
  useLayoutEffect(() => {
    const own = tile.current;
    const place = where === "in the tile" ? own : (own?.parentElement ?? null);
    if (part === null || place === null) return;
    let nextFrame = 0;
    const observer = new ResizeObserver(() => {
      observer.disconnect();
      if (place.checkVisibility(ON_SCREEN)) noteOpeningPainted(part);
      else nextFrame = requestAnimationFrame(() => observer.observe(place));
    });
    observer.observe(place);
    return () => {
      cancelAnimationFrame(nextFrame);
      observer.disconnect();
    };
  }, [part, tile, where]);
}
