/** How long a waiting frame may keep keys meant for another frame. */
const PLAYED_FRAME_CHECK_MS = 100;

/**
 * A page that focuses itself again on every blur would trade the keyboard with
 * the app without end.
 */
const MAX_RETURNS = 50;

/**
 * Gives the keyboard back when a script in a frame that waits out of sight
 * takes it. The desktop's Chromium lets a hidden frame focus itself, and
 * `inert` does not stop it; newer Chrome refuses until the frame was pressed.
 *
 * What had the keyboard hears `focusout`, then the window hears `blur` with the
 * frame as its active element. The focus goes back a task later: moved inside
 * the `blur`, Chromium goes on sending the keys to the frame. A keyboard taken
 * from another frame, such as a board being played, announces neither, so that
 * is looked for on a timer, only while another frame has it.
 *
 * `readFrame` is read at each check. Returns the detach.
 */
export function attachWaitingFrameFocusReturn(
  readFrame: () => HTMLIFrameElement | null,
): () => void {
  let returns = 0;
  let left: EventTarget | null = null;
  let forgetLeft: number | undefined;
  let giveBack: number | undefined;
  let check: number | undefined;

  const countReturn = (): void => {
    returns += 1;
    if (returns === MAX_RETURNS) detach();
  };
  const onFocusOut = (event: FocusEvent): void => {
    left = event.target;
    window.clearTimeout(forgetLeft);
    // The blur that belongs to it comes in the same task.
    forgetLeft = window.setTimeout(() => {
      left = null;
    }, 0);
  };
  const checkOtherFrame = (): void => {
    window.clearInterval(check);
    const active = document.activeElement;
    if (!(active instanceof HTMLIFrameElement) || active === readFrame())
      return;
    let played = active;
    check = window.setInterval(() => {
      const now = document.activeElement;
      if (!(now instanceof HTMLIFrameElement)) {
        // In the app's own page, where the events tell the rest.
        window.clearInterval(check);
      } else if (now !== readFrame()) {
        played = now;
      } else {
        // Its window, not the element, which Chromium would go on naming as
        // active when the keyboard is taken again.
        played.contentWindow?.focus();
        countReturn();
      }
    }, PLAYED_FRAME_CHECK_MS);
  };
  const onWindowBlur = (): void => {
    checkOtherFrame();
    const frame = readFrame();
    if (frame === null || document.activeElement !== frame) return;
    const holder = left;
    window.clearTimeout(giveBack);
    giveBack = window.setTimeout(() => {
      // The page may have taken the screen since.
      if (document.activeElement !== frame || readFrame() !== frame) return;
      if (holder instanceof HTMLElement && holder.isConnected)
        holder.focus({ preventScroll: true });
      // Nothing had it, or what had it can no longer take it.
      if (document.activeElement === frame) frame.blur();
      countReturn();
    }, 0);
  };
  function detach(): void {
    window.clearTimeout(forgetLeft);
    window.clearTimeout(giveBack);
    window.clearInterval(check);
    document.removeEventListener("focusout", onFocusOut, true);
    window.removeEventListener("blur", onWindowBlur);
  }

  document.addEventListener("focusout", onFocusOut, true);
  window.addEventListener("blur", onWindowBlur);
  checkOtherFrame();
  return detach;
}
