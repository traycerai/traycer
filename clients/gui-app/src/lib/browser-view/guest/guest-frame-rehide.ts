/**
 * Makes a guest's frame not rendered for one forced style pass, then leaves
 * the wrapper as it was. Chromium hides a guest whose frame stops being
 * rendered, with no frame, copy or window draw needed.
 *
 * Main asks for it after a read that turned the guest's throttling off while
 * its window was hidden or minimised: Chromium swallowed the guest's hide
 * then, and the guest would keep running animation frames. It holds for a
 * window Chromium treats as hidden; for one it treats as occluded, Chromium
 * shows the guest again on its next frame, so main resets those another way
 * (`pickGuestReset` in the desktop's `browser-view-guest-drawing.ts`). The
 * page observes nothing: no resize, no visibility change, no scroll, no
 * reload.
 */
export function rehideGuestFrame(wrapper: HTMLElement): void {
  wrapper.style.visibility = "hidden";
  window.getComputedStyle(wrapper).getPropertyValue("visibility");
  wrapper.style.removeProperty("visibility");
}
