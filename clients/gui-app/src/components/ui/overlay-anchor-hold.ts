import { createContext, use, useEffect } from "react";

/**
 * Keeps an open overlay's anchor in the page.
 *
 * A windowed list unmounts a row as soon as it leaves the window, and a card,
 * tooltip or menu anchored to that row would go with it. The list provides
 * this per row: `hold` keeps the row mounted until the returned release runs.
 * Nothing provides it anywhere else, and the hook below then does nothing.
 */
export const OverlayAnchorHoldContext = createContext<
  (() => () => void) | null
>(null);

/** Virtual rows register their DOM anchor for dialogs opened outside their React tree. */
const anchorHolds = new WeakMap<Element, () => () => void>();

export function registerOverlayAnchor(
  element: Element,
  hold: () => () => void,
): () => void {
  anchorHolds.set(element, hold);
  return () => {
    anchorHolds.delete(element);
  };
}

/** Holds the nearest registered ancestor until the overlay's focus return finishes. */
export function holdOverlayAnchor(
  element: Element | null,
): (() => void) | null {
  for (
    let current = element;
    current !== null;
    current = current.parentElement
  ) {
    const hold = anchorHolds.get(current);
    if (hold !== undefined) return hold();
  }
  return null;
}

/** Holds the surrounding anchor while `open`. */
export function useOverlayAnchorHold(open: boolean): void {
  const hold = use(OverlayAnchorHoldContext);
  useEffect(() => {
    if (hold === null || !open) return;
    return hold();
  }, [hold, open]);
}
