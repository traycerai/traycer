/**
 * What a browser guest's frame-watch preload leaves in Electron's isolated
 * world of each document of the page, every frame's, for the desktop to read
 * over CDP when it screenshots a frame. The page's own world cannot reach it.
 */
export const GUEST_FRAME_WATCH_GLOBAL = "__traycerGuestFrameWatch";

/** The name Chromium reports for Electron's isolated world, where preloads run. */
export const ELECTRON_ISOLATED_WORLD_NAME = "Electron Isolated Context";

export interface GuestFrameWatch {
  /** How many scroll and scroll-end events the document has had, of any target. */
  readonly scrolls: () => number;
  /**
   * How many events of input that can scroll the document or one holding it
   * (`wheel`, `touchstart`, `touchmove`, `pointerdown`, `keydown`) it had.
   */
  readonly inputs: () => number;
  /** Whether its listeners are still there: `document.open()` drops them. */
  readonly alive: () => boolean;
}
