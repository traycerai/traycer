import { useLayoutEffect, useRef, type RefObject } from "react";
import {
  focusInGraph,
  isHidden,
} from "@/components/epic-canvas/comm-graph/comm-graph-focus";

/**
 * Keeps the keyboard focus on something in view while the detail panel is open.
 *
 * In a narrow tile the panel covers the canvas (`styles/comm-graph.css`), and a
 * focus there, or on the handle that resizes the panel, goes to Close. A panel
 * that goes by itself with the focus in it leaves it to the canvas.
 */
export function useCommGraphPanelFocus(): {
  readonly panelRef: RefObject<HTMLElement | null>;
  readonly closeRef: RefObject<HTMLButtonElement | null>;
} {
  const panelRef = useRef<HTMLElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    const tile = panel?.parentElement ?? null;
    if (panel === null || tile === null) return;
    const focused = document.activeElement;
    if (focused !== null && tile.contains(focused) && isHidden(focused)) {
      closeRef.current?.focus();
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
        if (document.activeElement === document.body) focusInGraph(tile, []);
      });
    };
  }, []);

  return { panelRef, closeRef };
}
