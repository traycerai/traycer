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

/** A Radix menu's content, root or submenu, during its exit animation. */
const CLOSING_MENU_CONTENT = '[data-radix-menu-content][data-state="closed"]';

/**
 * Holds the surrounding anchor while a menu is open, and after it closes until
 * focus lands again. Radix returns focus to the trigger only when the menu's
 * content unmounts, after its closing animation; released at the close, the
 * anchor could leave first and take the trigger with it, dropping focus to the
 * page. Pass the returned handler as the content's `onCloseAutoFocus`: the
 * trigger is focused right after it runs, and a windowed list keeps its
 * focused row from then on. Focus landing anywhere else first, as when the
 * person moves it on before the menu has finished closing, ends the hold too:
 * the row no longer has focus to give back.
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
    // Focus is already in place when `focusin` reaches the document, and a
    // list that keeps its focused row has taken that row over. A closing
    // menu's items stay mounted through its exit animation and can still take
    // focus from the pointer or the keyboard; that is not focus landing.
    const releaseOnFocus = (event: FocusEvent): void => {
      if (
        event.target instanceof Element &&
        event.target.closest(CLOSING_MENU_CONTENT) !== null
      ) {
        return;
      }
      setClosing(false);
    };
    document.addEventListener("focusin", releaseOnFocus);
    const limit = window.setTimeout(() => {
      setClosing(false);
    }, MENU_CLOSE_HOLD_LIMIT_MS);
    return () => {
      document.removeEventListener("focusin", releaseOnFocus);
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
