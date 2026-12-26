import { createContext, use, useLayoutEffect, type RefObject } from "react";

/** The tile a detail panel is in, and its transport bar. */
interface CommGraphTile {
  readonly tileRef: RefObject<HTMLDivElement | null>;
  readonly barRef: RefObject<HTMLDivElement | null>;
  readonly setIsBarCovered: (isBarCovered: boolean) => void;
}

export const CommGraphTileContext = createContext<CommGraphTile | null>(null);

/**
 * Has the detail panel cover the transport bar where the bar would leave it less
 * room than its buttons take, one below the other.
 */
export function useCommGraphCoverBar(panel: {
  readonly panelRef: RefObject<HTMLElement | null>;
  readonly buttonsRef: RefObject<HTMLElement | null>;
  readonly closeRef: RefObject<HTMLElement | null>;
}): void {
  const { buttonsRef, closeRef, panelRef } = panel;
  const tile = use(CommGraphTileContext);
  useLayoutEffect(() => {
    const tileElement = tile?.tileRef.current ?? null;
    const bar = tile?.barRef.current ?? null;
    const panelElement = panelRef.current;
    const buttons = buttonsRef.current;
    if (tile === null || tileElement === null || bar === null) return;
    if (panelElement === null || buttons === null) return;
    const heightOf = (element: Element): number =>
      element.getBoundingClientRect().height;
    // Of what does not depend on whether the bar is covered, or it would be
    // covered and uncovered in turns.
    const update = (): void => {
      const { bottom } = tileElement.getBoundingClientRect();
      const { top } = panelElement.getBoundingClientRect();
      const needed = Array.from(buttons.children).reduce(
        (sum, button) => sum + heightOf(button),
        0,
      );
      const isCovered = bottom - heightOf(bar) - top < needed;
      if (isCovered && bar.contains(document.activeElement)) {
        closeRef.current?.focus();
      }
      tile.setIsBarCovered(isCovered);
    };
    update();
    const observer = new ResizeObserver(update);
    for (const element of [tileElement, bar, panelElement, buttons]) {
      observer.observe(element);
    }
    return () => {
      observer.disconnect();
      tile.setIsBarCovered(false);
    };
  }, [buttonsRef, closeRef, panelRef, tile]);
}
