import { useLayoutEffect, useState } from "react";

/**
 * Whether a card's footer stays at the bottom of the view: while the card is
 * taller than the part of its scroller a person sees, whichever of its rows
 * made it so. `footerRef` goes on the footer, a direct child of its card.
 * `coveredRef` goes on an element as tall as what overlays the scroller's foot
 * (`TranscriptEndInsetContext`), which has to be measured to be followed.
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
  return { footer, footerRef, covered, coveredRef, pinned };
}

/**
 * Whether a person sees less than half of `element`, for a pinned `footer`
 * over it or because it is past its scroller's edge. `element` is `null` while
 * there is nothing to ask about.
 */
export function useCoveredByFooter(
  element: HTMLElement | null,
  footer: HTMLElement | null,
  covered: HTMLElement | null,
): boolean {
  const [hidden, setHidden] = useState(false);
  useLayoutEffect(() => {
    if (element === null || footer === null || covered === null) return;
    const root = nearestScroller(element);
    let seen: IntersectionObserver | null = null;
    // The part a pinned footer takes from the view is as tall as the footer.
    const sizes = new ResizeObserver(() => {
      seen?.disconnect();
      seen = new IntersectionObserver(
        (entries) => {
          const latest = entries.at(-1);
          if (latest !== undefined) setHidden(latest.intersectionRatio < 0.5);
        },
        {
          root,
          rootMargin: `0px 0px -${footer.offsetHeight + covered.offsetHeight}px 0px`,
          threshold: 0.5,
        },
      );
      seen.observe(element);
    });
    sizes.observe(footer);
    sizes.observe(covered);
    return () => {
      sizes.disconnect();
      seen?.disconnect();
    };
  }, [element, footer, covered]);
  return element !== null && hidden;
}

export function nearestScroller(element: HTMLElement): HTMLElement | null {
  let parent = element.parentElement;
  while (parent !== null) {
    const { overflowY } = getComputedStyle(parent);
    if (overflowY === "auto" || overflowY === "scroll") return parent;
    parent = parent.parentElement;
  }
  return null;
}
