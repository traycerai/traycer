import { createContext, use, useCallback, useEffect, useState } from "react";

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

/**
 * A menu whose close never hands focus back (its content never mounted) is
 * released after this long.
 */
const MENU_CLOSE_HOLD_LIMIT_MS = 1_000;

/**
 * Holds the surrounding anchor while a menu is open, and after it closes until
 * it has given focus back to its trigger. Radix returns that focus only when
 * the menu's content unmounts, after its closing animation; released at the
 * close, the anchor could leave first and take the trigger with it, dropping
 * focus to the page. Pass the returned handler as the content's
 * `onCloseAutoFocus`: the trigger is focused right after it runs, and a
 * windowed list keeps its focused row from then on.
 */
export function useMenuAnchorHold(open: boolean): (event: Event) => void {
  const [closing, setClosing] = useState(false);
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    setClosing(!open);
  }
  useOverlayAnchorHold(open || closing);
  useEffect(() => {
    if (!closing) return;
    const limit = window.setTimeout(() => {
      setClosing(false);
    }, MENU_CLOSE_HOLD_LIMIT_MS);
    return () => {
      window.clearTimeout(limit);
    };
  }, [closing]);
  return useCallback(() => {
    // After the trigger has taken focus, which follows this handler.
    queueMicrotask(() => {
      setClosing(false);
    });
  }, []);
}
