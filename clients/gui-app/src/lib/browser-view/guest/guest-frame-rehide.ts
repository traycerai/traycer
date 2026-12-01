/**
 * Makes an unshown guest's frame not rendered for one forced style pass, then
 * leaves the wrapper as it was. Chromium hides a guest whose frame stops
 * being rendered at once, with no frame, copy or window draw needed.
 *
 * Main turns an unshown guest's background throttling off while it reads the
 * guest. If its window is hidden or minimised by then, Chromium swallows the
 * guest's hide, and the page keeps running animation frames after the read
 * until something makes Chromium hide the guest again. Main hands throttling
 * back before it releases the draw hold, so this hide sticks. On a guest that
 * was hidden already, or in a window a person sees, the page observes
 * nothing: no resize, no visibility change, no scroll, no reload.
 */
export function rehideGuestFrame(wrapper: HTMLElement): void {
  wrapper.style.visibility = "hidden";
  window.getComputedStyle(wrapper).getPropertyValue("visibility");
  wrapper.style.removeProperty("visibility");
}
