/** How long a waiting frame may keep keys meant for another frame. */
const PLAYED_FRAME_CHECK_MS = 100;

/**
 * Gives the keyboard back when a script in a frame that waits out of sight
 * takes it. The desktop's Chromium lets a hidden frame focus itself, and
 * `inert` does not stop it; newer Chrome refuses until the frame was pressed.
 *
 * What had the keyboard hears `focusout`, then the window hears `blur` with the
 * frame as its active element. The focus goes back a task later: moved inside
 * the `blur`, Chromium goes on sending the keys to the frame. A keyboard taken
 * from another frame, such as a board being played, announces neither, so that
 * is looked for on a timer, only when a frame had it at the start.
 *
 * `readFrame` is read at each check. Returns the detach.
 */
export function attachWaitingFrameFocusReturn(
  readFrame: () => HTMLIFrameElement | null,
): () => void {
  let left: EventTarget | null = null;
  const onFocusOut = (event: FocusEvent): void => {
    left = event.target;
    // The blur that belongs to it comes in the same task.
    window.setTimeout(() => {
      left = null;
    }, 0);
  };
  const onWindowBlur = (): void => {
    const frame = readFrame();
    if (frame === null || document.activeElement !== frame) return;
    const holder = left;
    window.setTimeout(() => {
      if (document.activeElement !== frame) return;
      if (holder instanceof HTMLElement && holder.isConnected)
        holder.focus({ preventScroll: true });
      else frame.blur();
    }, 0);
  };
  document.addEventListener("focusout", onFocusOut, true);
  window.addEventListener("blur", onWindowBlur);

  const played = document.activeElement;
  let check: number | undefined;
  if (played instanceof HTMLIFrameElement)
    check = window.setInterval(() => {
      const frame = readFrame();
      // Its window, not the element: Chromium does not say when the keyboard is
      // taken from a focused element a second time.
      if (frame !== null && document.activeElement === frame)
        played.contentWindow?.focus();
    }, PLAYED_FRAME_CHECK_MS);
  // Once the keyboard is in the app's own page, the events above tell the rest.
  const stopChecking = (): void => window.clearInterval(check);
  document.addEventListener("focusin", stopChecking, true);
  return () => {
    stopChecking();
    document.removeEventListener("focusin", stopChecking, true);
    document.removeEventListener("focusout", onFocusOut, true);
    window.removeEventListener("blur", onWindowBlur);
  };
}
