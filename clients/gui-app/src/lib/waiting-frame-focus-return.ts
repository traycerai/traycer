/** How long a waiting frame may keep keys meant for another frame. */
const FRAME_CHECK_MS = 100;

/**
 * How often the focus goes back at once. A page that focuses itself again
 * whenever it loses the keyboard would trade it with the app without a pause;
 * past this, only the check gives it back.
 */
const MAX_IMMEDIATE_RETURNS = 50;

/**
 * Gives the keyboard back when a script in a frame that waits out of sight
 * takes it. The desktop's Chromium lets a hidden frame focus itself, and
 * `inert` does not stop it; newer Chrome refuses until the frame was pressed.
 *
 * What had the keyboard hears `focusout`, then the window hears `blur` with the
 * frame as its active element. The focus goes back a task later: moved inside
 * the `blur`, Chromium goes on sending the keys to the frame. A keyboard taken
 * from another frame, such as a board being played, announces neither, so that
 * is looked for on a timer, only while a frame has it.
 *
 * `readFrame` is read at each check. `isOnScreen` tells a frame the person can
 * type in from another one that waits, which must never be given the keyboard.
 * Returns the detach.
 */
export function attachWaitingFrameFocusReturn(
  readFrame: () => HTMLIFrameElement | null,
  isOnScreen: (frame: HTMLIFrameElement) => boolean,
): () => void {
  let returns = 0;
  /** What had the keyboard before a waiting frame took it. */
  let holder: EventTarget | null = null;
  let left: EventTarget | null = null;
  let forgetLeft: number | undefined;
  let immediateReturn: number | undefined;
  let check: number | undefined;

  const giveBack = (): void => {
    const frame = readFrame();
    if (frame === null || document.activeElement !== frame) return;
    returns += 1;
    // A frame's window, not the element, which Chromium would go on naming as
    // active when the keyboard is taken again.
    if (holder instanceof HTMLIFrameElement) holder.contentWindow?.focus();
    else if (holder instanceof HTMLElement && holder.isConnected)
      holder.focus({ preventScroll: true });
    // Nothing had it, or what had it can no longer take it.
    if (document.activeElement === frame) frame.blur();
  };
  const onFocusOut = (event: FocusEvent): void => {
    left = event.target;
    window.clearTimeout(forgetLeft);
    // The blur that belongs to it comes in the same task.
    forgetLeft = window.setTimeout(() => {
      left = null;
    }, 0);
  };
  const checkFrames = (): void => {
    window.clearInterval(check);
    const active = document.activeElement;
    if (!(active instanceof HTMLIFrameElement)) return;
    holder = isOnScreen(active) ? active : left;
    check = window.setInterval(() => {
      const now = document.activeElement;
      if (!(now instanceof HTMLIFrameElement)) {
        // In the app's own page, where the events tell the rest.
        window.clearInterval(check);
      } else if (now === readFrame()) giveBack();
      else if (isOnScreen(now)) holder = now;
    }, FRAME_CHECK_MS);
  };
  const onWindowBlur = (): void => {
    checkFrames();
    if (returns >= MAX_IMMEDIATE_RETURNS) return;
    window.clearTimeout(immediateReturn);
    immediateReturn = window.setTimeout(giveBack, 0);
  };

  document.addEventListener("focusout", onFocusOut, true);
  window.addEventListener("blur", onWindowBlur);
  checkFrames();
  return () => {
    window.clearTimeout(forgetLeft);
    window.clearTimeout(immediateReturn);
    window.clearInterval(check);
    document.removeEventListener("focusout", onFocusOut, true);
    window.removeEventListener("blur", onWindowBlur);
  };
}
