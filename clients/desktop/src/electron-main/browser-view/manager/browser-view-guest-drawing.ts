import { describeLogError, log } from "../../app/logger";
import type { BrowserViewCapturedImage } from "../browser-view-port";
import type {
  BrowserViewDrawHold,
  BrowserViewDrawHolds,
} from "./browser-view-draw-holds";
import type { BrowserViewEntry } from "./browser-view-entry";
import type {
  BrowserViewGuestThrottling,
  BrowserViewGuestThrottlingHold,
} from "./browser-view-guest-throttling";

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

/** How long a hand-back waits on the guest's settling copy. */
const GUEST_SETTLE_DEADLINE_MS = 1_000;

const SETTLE_RECT = { x: 0, y: 0, width: 1, height: 1 };

/**
 * The desktop's own isolated world for the frame fence. Electron runs pages in
 * world 0 and its preload bridge in 999.
 */
const FRAME_FENCE_WORLD_ID = 1_011;

/**
 * Settles on the second animation frame after it starts: by then the guest has
 * committed a frame that includes every change made before the fence.
 */
const FRAME_FENCE_SCRIPT =
  "new Promise(function(resolve){requestAnimationFrame(function(){requestAnimationFrame(function(){resolve(true);});});})";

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
}

interface Releasable {
  release(): unknown;
}

interface ExpiringGuestDrawing extends BrowserViewGuestDrawing {
  /** The deadline's own release: every hold goes back at once, with no copy. */
  expire(): void;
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
   * Copies a frame of the guest that shows every change made before the call.
   * The copy is of the guest's own surface, so it needs no frame on screen.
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
        return entry.webContents.capturePage(undefined);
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
   * than the deadline, handing back included. `drawing.ready` settles once the
   * guest is drawn; a command that waits on the guest's next frame can be sent
   * before it.
   */
  async drawWhile<T>(
    entry: BrowserViewEntry,
    command: (drawing: BrowserViewGuestDrawing) => Promise<T>,
  ): Promise<T> {
    const drawing = this.take(
      entry,
      this.options.now() + GUEST_DRAWING_DEADLINE_MS,
    );
    const timer = setTimeout(() => drawing.expire(), GUEST_DRAWING_DEADLINE_MS);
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
   * `expiresAt` (on the monotonic clock) the drawing is no longer held, and
   * its hand-back has no time left for a settling copy.
   */
  private take(
    entry: BrowserViewEntry,
    expiresAt: number | null,
  ): ExpiringGuestDrawing {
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
      const timeLeft = (): number =>
        expiresAt === null ? Infinity : expiresAt - this.options.now();
      let released = false;
      const releaseWithin = (settleMs: number): void => {
        if (released) return;
        released = true;
        handBack(entry, drawn, unthrottled, window, settleMs);
      };
      return {
        ready: drawn.ready,
        isHeld: () => !released && timeLeft() > 0,
        release: () =>
          releaseWithin(Math.min(GUEST_SETTLE_DEADLINE_MS, timeLeft())),
        expire: () => releaseWithin(0),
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

/**
 * Throttling goes back first, and the guest is then copied once while its
 * window still draws. Chromium hides a guest only on a visibility change, and
 * the one that came while throttling was off was swallowed, so a guest in a
 * hidden window would keep producing frames after the hold. The copy ends
 * with Chromium recomputing the guest's visibility, which hides it again; a
 * copy is answered only by a drawn frame, so the posture and the window are
 * handed back after it, and no later than `settleMs`. With no time left (a
 * command at its deadline) there is no copy, and the guest stays awake until
 * its next visibility change.
 *
 * The window itself has no such reset: a window hidden while held keeps
 * drawing until its next show, restore or occlusion change
 * (`windows/background-rendering.ts`).
 */
function handBack(
  entry: BrowserViewEntry,
  drawn: BrowserViewDrawHold,
  unthrottled: BrowserViewGuestThrottlingHold,
  window: Releasable,
  settleMs: number,
): void {
  const rest = (): void => releaseEach([drawn, window]);
  let handedBack = false;
  try {
    handedBack = unthrottled.release();
  } catch (error) {
    logHandBackFailure(error);
  }
  if (!handedBack || settleMs <= 0 || entry.webContents.isDestroyed()) {
    rest();
    return;
  }
  let settle: Promise<unknown>;
  try {
    settle = entry.webContents.capturePage(SETTLE_RECT);
  } catch (error) {
    logHandBackFailure(error);
    rest();
    return;
  }
  void settleWithin(settle, settleMs)
    .catch(() => null)
    .finally(rest);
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

/** `null` once `ms` passes; a rejection after that has no reader. */
function settleWithin<T>(work: Promise<T>, ms: number): Promise<T | null> {
  work.catch(() => undefined);
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  return Promise.race([work, expired]).finally(() => clearTimeout(timer));
}
