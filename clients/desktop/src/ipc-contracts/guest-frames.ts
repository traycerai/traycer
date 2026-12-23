/**
 * What a browser guest's preload offers main in its own world, under
 * `GUEST_FRAMES_KEY`. The page sees none of it.
 */
export interface GuestFrames {
  /**
   * The event the preload asks with which embedded page is at a point, for the
   * ones in closed shadow roots, which it cannot see into. Its name is made for
   * each document and known to no page. Whoever can see one there cancels it.
   */
  readonly question: string;
  /** Whether a page is embedded at a point, in CSS pixels as the window draws it. */
  readonly isFrameAt: (x: number, y: number) => boolean;
}

export const GUEST_FRAMES_KEY = "traycerGuestFrames";

/** Electron runs a preload with context isolation in this world. */
export const PRELOAD_WORLD_ID = 999;

/**
 * Whether a point of the layout viewport is on the page `frame` holds: its
 * border and padding are the page's around it. Main also sends this function's
 * source into the page, so it uses nothing from outside itself.
 */
export function isOnFrameContent(
  frame: HTMLElement,
  x: number,
  y: number,
): boolean {
  const box = frame.getBoundingClientRect();
  const style = getComputedStyle(frame);
  const left =
    ((x - box.left) * frame.offsetWidth) / box.width - frame.clientLeft;
  const top =
    ((y - box.top) * frame.offsetHeight) / box.height - frame.clientTop;
  return (
    left >= parseFloat(style.paddingLeft) &&
    top >= parseFloat(style.paddingTop) &&
    left < frame.clientWidth - parseFloat(style.paddingRight) &&
    top < frame.clientHeight - parseFloat(style.paddingBottom)
  );
}
