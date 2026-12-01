import type { BrowserViewEntry } from "./browser-view-entry";
import type { BrowserViewDrawHolds } from "./browser-view-draw-holds";
import type { BrowserViewGuestThrottling } from "./browser-view-guest-throttling";

/**
 * How long one command may keep an unshown guest drawing. A frame that has
 * not come by then is not coming (the machine is asleep, or the guest is
 * wedged), and holding the window unthrottled past it would be a standing
 * cost nobody reads.
 */
export const GUEST_DRAWING_DEADLINE_MS = 15_000;

/** One reader's claim that the guest produces frames until it releases. */
export interface BrowserViewGuestDrawing {
  /** Settles once the renderer has drawn the guest, or its ready deadline passed. */
  readonly ready: Promise<void>;
  /** Idempotent. */
  release(): void;
}

export interface BrowserViewGuestDrawingOptions {
  readonly drawHolds: BrowserViewDrawHolds;
  readonly throttling: BrowserViewGuestThrottling;
  /**
   * Keeps the guest's window drawing while unseen, locked or on another
   * Space, until released.
   */
  readonly holdWindowDrawing: (entry: BrowserViewEntry) => {
    release(): void;
  };
}

/**
 * Everything that has to keep drawing for a guest's frame to exist, held as
 * one. Three things can withhold that frame, and each reader of a guest that
 * no person may be looking at needs all three for exactly as long as it reads:
 *
 * - the renderer parks an unshown guest where its compositor does not draw it
 *   (the draw hold moves it to a drawn, invisible posture);
 * - the guest's own background throttling stops its frames once its window is
 *   minimised or hidden;
 * - the window's compositor stops when the window is covered, minimised, on
 *   another Space or behind a locked screen.
 *
 * A remote device's capture holds it for its whole run; an agent's screenshot
 * and its frame-aligned input hold it for one command. Nothing here shows a
 * window or changes what a person sees.
 */
export class BrowserViewGuestDrawingHolds {
  constructor(private readonly options: BrowserViewGuestDrawingOptions) {}

  /**
   * Reads the guest once it is drawn, holding it drawing until the read
   * settles. `null` when no read settled within the deadline: the holds end
   * then, and a later answer is dropped.
   */
  async readDrawn<T extends object>(
    entry: BrowserViewEntry,
    read: () => Promise<T>,
  ): Promise<T | null> {
    const drawing = this.hold(entry);
    let timer: NodeJS.Timeout | undefined;
    const expired = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), GUEST_DRAWING_DEADLINE_MS);
    });
    const value = drawing.ready.then(read);
    // A read the deadline outran may still reject; nobody is waiting for it.
    value.catch(() => undefined);
    try {
      return await Promise.race([value, expired]);
    } finally {
      clearTimeout(timer);
      drawing.release();
    }
  }

  /**
   * Holds the guest drawing while `command` is outstanding, and no longer
   * than the deadline. The command itself is sent at once: what it waits on
   * is the guest's next frame, which the hold brings.
   */
  async drawWhile<T>(
    entry: BrowserViewEntry,
    command: () => Promise<T>,
  ): Promise<T> {
    const drawing = this.hold(entry);
    const timer = setTimeout(
      () => drawing.release(),
      GUEST_DRAWING_DEADLINE_MS,
    );
    try {
      return await command();
    } finally {
      clearTimeout(timer);
      drawing.release();
    }
  }

  hold(entry: BrowserViewEntry): BrowserViewGuestDrawing {
    const drawn = this.options.drawHolds.hold(entry);
    const unthrottled = this.options.throttling.hold(entry);
    const window = this.options.holdWindowDrawing(entry);
    let released = false;
    return {
      ready: drawn.ready,
      release: () => {
        if (released) return;
        released = true;
        drawn.release();
        unthrottled.release();
        window.release();
      },
    };
  }
}
