/**
 * A browser guest's preload tells main that the tab's own page got a mouse
 * press on an element that holds an embedded page. The page has let nobody act
 * on that press, and it is the embedded page's.
 */
export const GUEST_FRAME_PRESS_CHANNEL = "traycer:guest:frame:press";

export interface GuestFramePress {
  readonly button: "left" | "middle" | "right";
  /** When it was made, in epoch milliseconds. */
  readonly pressedAt: number;
  /** Where it was, in CSS pixels of the page as the window draws it, pinch included. */
  readonly x: number;
  readonly y: number;
}
