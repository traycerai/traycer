import { isDocumentVisible } from "@/lib/dom/document-visibility";

/**
 * Makes a guest's frame not rendered for one forced style pass, then leaves
 * the wrapper as it was. Chromium hides a guest whose frame stops being
 * rendered at once, with no frame, copy or window draw needed.
 *
 * Main turns a guest's background throttling off while it reads the guest.
 * If its window is hidden or minimised by then, Chromium swallows the guest's
 * hide, and the page keeps running animation frames after the read until
 * something makes Chromium hide the guest again. Main hands throttling back
 * before it releases the draw hold, so the hide lasts while the page holding
 * the guest is hidden to Chromium. Where that page still reads visible
 * (measured on macOS for a minimised or hidden window), Chromium shows a
 * presented guest again on its next frame, as it drew before the hold.
 *
 * A guest no person can see gets the pass: an unshown one, and a presented
 * one whose window is off screen by the page's visibility or the desktop
 * shell's on-screen answer (a held window's page can read visible while
 * minimised or hidden). On a guest that was hidden already, the page observes
 * nothing: no resize, no visibility change, no scroll, no reload. A presented
 * guest in a window a person sees keeps its frame: it is meant to be drawn.
 */
export function rehideGuestFrame(
  wrapper: HTMLElement,
  presented: boolean,
): void {
  if (presented && isDocumentVisible()) return;
  wrapper.style.visibility = "hidden";
  window.getComputedStyle(wrapper).getPropertyValue("visibility");
  wrapper.style.removeProperty("visibility");
}
