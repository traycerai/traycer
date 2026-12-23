import { ipcRenderer } from "electron";
import {
  GUEST_FRAME_PRESS_CHANNEL,
  type GuestFramePress,
} from "../ipc-contracts/guest-frame-press-channel";
import { claimButtonOf, claimPresses, pressedAt } from "./press-claims";

/**
 * Right after the guest's box changed size, Chromium can hand a press on a page
 * embedded in the tab to the tab's own page. There it reaches the element that
 * holds the embedded page, which a press inside that page never does. It is
 * stopped before the page acts on it, and main sends it to the embedded page.
 */
export function claimFramePresses(): void {
  claimPresses({
    isClaimed: (event, joinsClaimed) =>
      // One that joins a press already down goes where that one went.
      event.type === "pointerdown" ? isInFrame(event) : joinsClaimed,
    onClaimed: (event) => {
      const button = claimButtonOf(event);
      if (button === undefined) return;
      const view = window.visualViewport;
      const scale = view?.scale ?? 1;
      const press: GuestFramePress = {
        button,
        pressedAt: pressedAt(event),
        x: (event.clientX - (view?.offsetLeft ?? 0)) * scale,
        y: (event.clientY - (view?.offsetTop ?? 0)) * scale,
      };
      ipcRenderer.send(GUEST_FRAME_PRESS_CHANNEL, press);
    },
  });
}

/** Whether `event` is on an embedded page: its element's border is the page's. */
function isInFrame(event: MouseEvent): boolean {
  const frame = event.composedPath()[0];
  if (
    !(frame instanceof HTMLElement) ||
    (frame.localName !== "iframe" && frame.localName !== "frame")
  )
    return false;
  const box = frame.getBoundingClientRect();
  const style = getComputedStyle(frame);
  const x =
    ((event.clientX - box.left) * frame.offsetWidth) / box.width -
    frame.clientLeft;
  const y =
    ((event.clientY - box.top) * frame.offsetHeight) / box.height -
    frame.clientTop;
  return (
    x >= parseFloat(style.paddingLeft) &&
    y >= parseFloat(style.paddingTop) &&
    x < frame.clientWidth - parseFloat(style.paddingRight) &&
    y < frame.clientHeight - parseFloat(style.paddingBottom)
  );
}
