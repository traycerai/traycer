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

export const GUEST_READING_PLACE_KEY = "traycerReadingPlace";
export const GUEST_FRAMES_KEY = "traycerGuestFrames";

/** Electron runs a preload with context isolation in this world. */
export const PRELOAD_WORLD_ID = 999;

/** A point of the page a frame holds, in that page's CSS pixels. */
export interface FramePoint {
  readonly x: number;
  readonly y: number;
}

/**
 * Where a point of the layout viewport is in the page `frame` holds. Only
 * Chromium knows every way a page can turn, slant or enlarge an element, and it
 * tells where an event is in the one that hears it. Main also sends this
 * function's source into the page, so it uses nothing from outside itself.
 */
export function pointInFrame(
  frame: HTMLElement,
  clientX: number,
  clientY: number,
): FramePoint {
  // No page can guess it and listen.
  const name = crypto.getRandomValues(new Uint32Array(4)).join("-");
  const offsetIn = (target: Node, x: number, y: number): FramePoint => {
    const offset = { x: NaN, y: NaN };
    target.addEventListener(
      name,
      (event) => {
        if (!(event instanceof PointerEvent)) return;
        offset.x = event.offsetX;
        offset.y = event.offsetY;
      },
      { once: true },
    );
    // Unlike a mouse event's, a pointer event's offset is not rounded.
    target.dispatchEvent(new PointerEvent(name, { clientX: x, clientY: y }));
    return offset;
  };
  // Chromium takes the place a script gives a pointer event for one already
  // multiplied by the page's zoom. No style reaches the document itself, so
  // there the offset is that place divided by the zoom, and nothing else.
  const zoom = 1000 / offsetIn(document, 1000, 0).x;
  const offset = offsetIn(frame, clientX * zoom, clientY * zoom);
  const style = getComputedStyle(frame);
  return {
    x: offset.x / frame.currentCSSZoom - parseFloat(style.paddingLeft),
    y: offset.y / frame.currentCSSZoom - parseFloat(style.paddingTop),
  };
}

/**
 * Whether `point` is on the page `frame` holds: its border and padding are the
 * page's around it. Its source is sent into the page as well.
 */
export function isOnFrameContent(
  frame: HTMLElement,
  { x, y }: FramePoint,
): boolean {
  const style = getComputedStyle(frame);
  const width =
    frame.clientWidth -
    parseFloat(style.paddingLeft) -
    parseFloat(style.paddingRight);
  const height =
    frame.clientHeight -
    parseFloat(style.paddingTop) -
    parseFloat(style.paddingBottom);
  return x >= 0 && y >= 0 && x < width && y < height;
}
