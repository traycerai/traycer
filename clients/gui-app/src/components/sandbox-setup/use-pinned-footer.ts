import { useLayoutEffect, useState } from "react";

/**
 * Whether a card's footer stays at the bottom of the view: while the card is
 * taller than the part of its scroller a person sees, whichever of its rows
 * made it so. `footerRef` goes on the footer, a direct child of its card.
 * `coveredRef` goes on an element as tall as what overlays the scroller's foot
 * (`--transcript-end-inset`), which has to be measured to be followed.
 */
export function usePinnedFooter() {
  const [footer, footerRef] = useState<HTMLElement | null>(null);
  const [covered, coveredRef] = useState<HTMLElement | null>(null);
  const [pinned, setPinned] = useState(false);
  const card = footer?.parentElement ?? null;
  useLayoutEffect(() => {
    if (card === null || covered === null) return;
    const scroller = nearestScroller(card);
    if (scroller === null) return;
    const observer = new ResizeObserver(() => {
      setPinned(
        card.offsetHeight > scroller.clientHeight - covered.offsetHeight,
      );
    });
    for (const element of [card, scroller, covered]) observer.observe(element);
    return () => observer.disconnect();
  }, [card, covered]);
  return { footerRef, coveredRef, pinned };
}

function nearestScroller(element: HTMLElement): HTMLElement | null {
  let parent = element.parentElement;
  while (parent !== null) {
    const { overflowY } = getComputedStyle(parent);
    if (overflowY === "auto" || overflowY === "scroll") return parent;
    parent = parent.parentElement;
  }
  return null;
}
