import { createContext, use } from "react";

/**
 * DOM node that a popover or a submenu portals into instead of
 * `document.body`; `null` means `document.body`.
 *
 * A modal dialog that hosts overlays (today the new-agent modal) publishes
 * its content node; a dialog that does not gets none. A modal Radix `Dialog`
 * runs a body scroll-lock that only recognizes wheel/touch scrolling on
 * content that is an actual DOM descendant of the dialog - an overlay
 * portalled to `document.body` renders as a DOM sibling of the dialog
 * instead, so the lock silently swallows wheel input over it even though the
 * content itself scrolls fine (e.g. via a dragged scrollbar or a programmatic
 * `scrollTop`).
 *
 * Every ui popover and menu, and the @/slash composer menu, then re-provides
 * it for its own subtree as the node it portalled into, so a nested overlay
 * lands beside its parent. Two equal-`z` layers stack by DOM order only
 * within one stacking context, so a child portalled anywhere else can paint
 * beneath its parent.
 */
export const DialogOverlayBoundaryContext = createContext<HTMLElement | null>(
  null,
);

export function useDialogOverlayBoundaryEl(): HTMLElement | null {
  return use(DialogOverlayBoundaryContext);
}

/**
 * The value an overlay re-provides for its subtree, from the node it portalled
 * into. A Radix portal also accepts a `DocumentFragment` or a non-HTML
 * `Element`; nested overlays then fall back to `document.body`.
 */
export function nestedOverlayBoundary(
  portalContainer: Element | DocumentFragment | null,
): HTMLElement | null {
  return portalContainer instanceof HTMLElement ? portalContainer : null;
}
