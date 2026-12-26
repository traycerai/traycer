import { useLayoutEffect, useRef, type RefObject } from "react";

/** The control of either canvas that is always there and in view. */
const ALWAYS_SHOWN = '[data-comm-graph-view-modes] [aria-pressed="true"]';

function isHidden(element: Element): boolean {
  const { display, visibility } = getComputedStyle(element);
  return display === "none" || visibility === "hidden";
}

/**
 * Keeps the keyboard focus on something in view while the detail panel is open
 * and once it is gone.
 *
 * In a narrow tile the panel covers the canvas (`styles/comm-graph.css`), and a
 * focus there, or on the handle that resizes the panel, goes to Close. When the
 * panel goes with the focus in it, the focus returns to what had it before the
 * panel opened.
 */
export function useCommGraphPanelFocus(): {
  readonly panelRef: RefObject<HTMLElement | null>;
  readonly closeRef: RefObject<HTMLButtonElement | null>;
} {
  const panelRef = useRef<HTMLElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const openerRef = useRef<HTMLElement | SVGElement | null>(null);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    const tile = panel?.parentElement ?? null;
    if (panel === null || tile === null) return;
    const opener = document.activeElement;
    if (
      (opener instanceof HTMLElement || opener instanceof SVGElement) &&
      opener !== document.body &&
      !panel.contains(opener)
    ) {
      openerRef.current = opener;
      if (tile.contains(opener) && isHidden(opener)) closeRef.current?.focus();
    }
    // A tile that gets narrower with the panel open hides what has the focus,
    // and the browser takes it away without giving it to anything.
    const handleFocusOut = (event: FocusEvent): void => {
      const { relatedTarget, target } = event;
      if (relatedTarget !== null || !(target instanceof Element)) return;
      if (isHidden(target)) closeRef.current?.focus();
    };
    tile.addEventListener("focusout", handleFocusOut);

    return () => {
      tile.removeEventListener("focusout", handleFocusOut);
      if (!panel.contains(document.activeElement)) return;
      // The canvas can take the focus only once the panel is out of the page.
      queueMicrotask(() => {
        if (document.activeElement !== document.body) return;
        const before = openerRef.current;
        const isLeft =
          before !== null && before.isConnected && !isHidden(before);
        const next = isLeft
          ? before
          : tile.querySelector<HTMLElement>(ALWAYS_SHOWN);
        next?.focus({ preventScroll: true });
      });
    };
  }, []);

  return { panelRef, closeRef };
}
