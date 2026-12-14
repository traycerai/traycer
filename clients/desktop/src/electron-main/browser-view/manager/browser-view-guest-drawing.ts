import { describeLogError, log } from "../../app/logger";
import type { BrowserViewCapturedImage } from "../browser-view-port";
import type { BrowserViewDrawHolds } from "./browser-view-draw-holds";
import type { BrowserViewEntry } from "./browser-view-entry";
import type { BrowserViewGuestRest } from "./browser-view-guest-rest";
import type { BrowserViewGuestThrottling } from "./browser-view-guest-throttling";

/**
 * Settles on the second animation frame after it starts: by then the document
 * it runs in has committed a frame that includes every change made before the
 * fence.
 */
const FRAME_FENCE_SCRIPT =
  "new Promise(function(resolve){requestAnimationFrame(function(){requestAnimationFrame(function(){resolve(true);});});})";

/**
 * How long one command may keep an unshown guest drawing. A frame that has
 * not come by then is not coming (the machine is asleep, or the guest is
 * wedged), and holding the window unthrottled past it would be a standing
 * cost nobody reads.
 */
export const GUEST_DRAWING_DEADLINE_MS = 15_000;

/**
 * When the desktop gives up on a read whose guest never drew. Later than the
 * host's own screenshot deadline (15 s, started before the command reached
 * the desktop), so the host's typed timeout always answers the agent first and
 * this only ends a read nobody is waiting for.
 */
const GUEST_READ_ABANDON_MS = GUEST_DRAWING_DEADLINE_MS + 5_000;

/**
 * The desktop's own isolated world for the frame fence. Electron runs pages in
 * world 0 and its preload bridge in 999.
 */
const FRAME_FENCE_WORLD_ID = 1_011;

/**
 * A retained guest can run animation callbacks without presenting new pixels.
 * Require Chromium's own guest paint AND presentation after this placement.
 * Compare the two renderer clocks via timeOrigin, leaving a millisecond for
 * timestamp coarsening. An old document with no new paint stays masked.
 */
export async function waitForVisibleGuestFrame(
  entry: BrowserViewEntry,
  visibleSince: number,
): Promise<boolean> {
  if (!Number.isFinite(visibleSince) || visibleSince <= 0) return false;
  const result = await entry.webContents.executeJavaScriptInIsolatedWorld(
    FRAME_FENCE_WORLD_ID,
    [
      {
        code: `(async () => {
      await ${FRAME_FENCE_SCRIPT};
      if (document.hidden) return false;
      const since = ${visibleSince} - performance.timeOrigin + 1;
      const fresh = entries => entries.some(entry =>
        (entry.name === "first-paint" || entry.name === "first-contentful-paint") &&
        entry.paintTime > 0 && entry.paintTime > since &&
        entry.presentationTime >= entry.paintTime);
      const paints = performance.getEntriesByType("paint");
      if (paints.length) return fresh(paints);
      return new Promise(resolve => {
        const finish = value => {
          observer.disconnect();
          clearTimeout(deadline);
          resolve(value);
        };
        const observer = new PerformanceObserver(list => {
          finish(!document.hidden && fresh(list.getEntries()));
        });
        const deadline = setTimeout(() => finish(false), ${GUEST_DRAWING_DEADLINE_MS});
        observer.observe({ type: "paint", buffered: true });
      });
    })()`,
      },
    ],
    false,
  );
  return result === true;
}

/** One reader's claim that the guest produces frames until it releases. */
export interface BrowserViewGuestDrawing {
  /** Settles once the renderer has drawn the guest, or its ready deadline passed. */
  readonly ready: Promise<void>;
  /** False once released, by its reader or by its deadline. */
  isHeld(): boolean;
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
  /** A monotonic clock in milliseconds: a command's deadline is read from it. */
  readonly now: () => number;
  readonly rest: BrowserViewGuestRest;
}

interface Releasable {
  release(): unknown;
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
 *
 * A release hands all three back at once, whatever the guest did, throttling
 * first, and then has the guest put back to sleep the way its window needs
 * (`browser-view-guest-rest.ts`). The window has no such reset: one hidden
 * while held keeps drawing until its next show, restore or occlusion change
 * (`windows/background-rendering.ts`).
 */
export class BrowserViewGuestDrawingHolds {
  constructor(private readonly options: BrowserViewGuestDrawingOptions) {}

  /**
   * Copies a frame of the guest that shows every change made before the call.
   * The copy is of the guest's own surface, so it needs no frame on screen,
   * and it leaves a hidden guest hidden: a copy that never gets a frame keeps
   * nothing awake.
   * `null` when no frame came (the machine is asleep, or the guest is wedged).
   */
  readFrame(entry: BrowserViewEntry): Promise<BrowserViewCapturedImage | null> {
    return this.drawWhile(entry, async (drawing) => {
      let timer: NodeJS.Timeout | undefined;
      const abandoned = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), GUEST_READ_ABANDON_MS);
      });
      // Past the drawing deadline the guest is no longer held, so nothing may
      // copy it; the answer then waits for the abandon time.
      const copy = (async (): Promise<BrowserViewCapturedImage | null> => {
        await drawing.ready;
        if (!drawing.isHeld()) return abandoned;
        await entry.webContents.executeJavaScriptInIsolatedWorld(
          FRAME_FENCE_WORLD_ID,
          [{ code: FRAME_FENCE_SCRIPT }],
          false,
        );
        if (!drawing.isHeld()) return abandoned;
        return entry.webContents.capturePage(undefined, {
          stayHidden: true,
        });
      })();
      // A copy the abandon time outran may still reject; nobody is waiting.
      copy.catch(() => undefined);
      try {
        return await Promise.race([copy, abandoned]);
      } finally {
        clearTimeout(timer);
      }
    });
  }

  /**
   * Holds the guest drawing while `command` is outstanding, and no longer
   * than the deadline. `drawing.ready` settles once the guest is drawn; a
   * command that waits on the guest's next frame can be sent before it.
   */
  async drawWhile<T>(
    entry: BrowserViewEntry,
    command: (drawing: BrowserViewGuestDrawing) => Promise<T>,
  ): Promise<T> {
    const drawing = this.take(
      entry,
      this.options.now() + GUEST_DRAWING_DEADLINE_MS,
    );
    const timer = setTimeout(
      () => drawing.release(),
      GUEST_DRAWING_DEADLINE_MS,
    );
    try {
      return await command(drawing);
    } finally {
      clearTimeout(timer);
      drawing.release();
    }
  }

  /**
   * Holds the guest drawing until released, with no deadline of its own: a
   * remote device's capture holds it for its whole run.
   */
  hold(entry: BrowserViewEntry): BrowserViewGuestDrawing {
    return this.take(entry, null);
  }

  /**
   * Throws, holding nothing, when any of the three cannot be taken. Past
   * `workEndsAt` (on the monotonic clock) the drawing no longer admits work,
   * even before its timer has released it.
   */
  private take(
    entry: BrowserViewEntry,
    workEndsAt: number | null,
  ): BrowserViewGuestDrawing {
    if (entry.webContents.isDestroyed()) {
      throw new Error("The tab is closed.");
    }
    const taken: Releasable[] = [];
    try {
      const drawn = takeInto(taken, () => this.options.drawHolds.hold(entry));
      const unthrottled = takeInto(taken, () =>
        this.options.throttling.hold(entry),
      );
      const window = takeInto(taken, () =>
        this.options.holdWindowDrawing(entry),
      );
      let released = false;
      return {
        ready: drawn.ready,
        isHeld: () =>
          !released && (workEndsAt === null || this.options.now() < workEndsAt),
        release: () => {
          if (released) return;
          released = true;
          // Only the release that hands throttling back has a swallowed hide
          // to recover; the guest is still meant to draw for another reader.
          let handedBack = false;
          try {
            handedBack = unthrottled.release();
          } catch (error) {
            logHandBackFailure(error);
          }
          releaseEach([drawn, window]);
          if (handedBack) this.options.rest.afterHandBack(entry);
        },
      };
    } catch (error) {
      releaseEach(taken.reverse());
      throw error;
    }
  }
}

function takeInto<T extends Releasable>(taken: Releasable[], take: () => T): T {
  const hold = take();
  taken.push(hold);
  return hold;
}

/** Every hold is released even when one of them throws. */
function releaseEach(holds: readonly Releasable[]): void {
  for (const hold of holds) {
    try {
      hold.release();
    } catch (error) {
      logHandBackFailure(error);
    }
  }
}

function logHandBackFailure(error: unknown): void {
  log.warn("[browser-view] guest drawing hand-back failed", {
    error: describeLogError(error),
  });
}
