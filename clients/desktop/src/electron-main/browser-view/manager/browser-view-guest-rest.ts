import { describeLogError, log } from "../../app/logger";
import type { BrowserViewCapturedImage } from "../browser-view-port";
import type { BrowserViewDrawHolds } from "./browser-view-draw-holds";
import type { BrowserViewEntry } from "./browser-view-entry";
import type { BrowserViewGuestThrottling } from "./browser-view-guest-throttling";

/**
 * How a guest is put back to sleep after a reader turned its throttling off.
 * Chromium swallowed the guest's hide while throttling was off, and recovers
 * it on one of two paths, depending on how it holds the window:
 *
 * - `rehide`: a window it treats as hidden (hidden or minimised, on Windows and
 *   Linux). The page makes the guest's frame not rendered for one pass, and
 *   Chromium hides the guest.
 * - `copy`: a window it treats as occluded (covered, on any platform; every
 *   unseen state on macOS, minimised and hidden included) or on screen. A copy
 *   that keeps the guest hidden ends with Chromium recomputing the guest's
 *   visibility, which occludes it again.
 *
 * Each path wakes the guest in the other state, so one is picked from the
 * window's state. Neither changes what a person sees.
 */
export type BrowserViewGuestReset = "rehide" | "copy";

export function pickGuestReset(
  platform: NodeJS.Platform,
  windowOnScreen: boolean,
): BrowserViewGuestReset {
  if (platform === "darwin" || windowOnScreen) return "copy";
  return "rehide";
}

/** How long a reset copy may stay pending before it is helped. */
export const GUEST_RESET_COPY_GRACE_MS = 500;

/**
 * How long the window is held drawing for a reset copy that is pending. A
 * hand-back's reset takes at most one such hold, whatever its copies, retries
 * and re-asks: after a command's own 15 s, the window draws for at most this
 * much more, and only while a copy is stuck in a window that wants a copy.
 */
export const GUEST_RESET_WINDOW_HOLD_MS = 2_000;

/** A reset copy that failed is tried again after this. */
export const GUEST_RESET_RETRY_MS = 1_000;

/**
 * The most re-hides and copies one hand-back's reset makes. Main and the page
 * can disagree about whether the window is on screen (the page declines the
 * re-hide main picked), and each would otherwise hand the reset back to the
 * other for ever.
 */
export const GUEST_RESET_STEPS = 3;

export interface BrowserViewGuestRestOptions {
  readonly drawHolds: BrowserViewDrawHolds;
  readonly throttling: BrowserViewGuestThrottling;
  /** Keeps the guest's window drawing until released. */
  readonly holdWindowDrawing: (entry: BrowserViewEntry) => {
    release(): void;
  };
  /** How the guest's window wants it put back to sleep, read when it runs. */
  readonly pickReset: (entry: BrowserViewEntry) => BrowserViewGuestReset;
}

type CopyOutcome = "copied" | "failed";

/**
 * A reset copy Electron has not settled yet. It stays counted on the guest
 * until it does, however long that takes, so it is tracked until then; the
 * window hold that helps it along is bounded on its own.
 *
 * It belongs to the newest hand-back that wanted a copy: one that finds it
 * pending adopts it, with that hand-back's own step and rescue budget, rather
 * than starting a second.
 */
interface PendingCopy {
  handBack: number;
  step: number;
  rescues: number;
  rescueTimer: NodeJS.Timeout | undefined;
  windowHold: { release(): void } | null;
  windowTimer: NodeJS.Timeout | undefined;
}

/**
 * Puts a guest back to sleep once the last reader of it handed its throttling
 * back, whichever reader that was (an agent's command, a remote device's
 * capture or PiP). The reader calls {@link afterHandBack} once it has released
 * its other holds.
 *
 * Everything a reset does after its first step belongs to the hand-back that
 * started it: once a reader takes the guest again, nothing more runs for it,
 * and that reader's own hand-back resets the guest when it ends. The reset is
 * picked again at each step, since the window can be shown, hidden or covered
 * while it runs.
 */
export class BrowserViewGuestRest {
  /** A guest's pending reset copy: never more than one native copy each. */
  private readonly copies = new WeakMap<BrowserViewEntry, PendingCopy>();
  /** The last hand-back whose reset held the guest's window drawing. */
  private readonly windowHeldFor = new WeakMap<BrowserViewEntry, number>();

  constructor(private readonly options: BrowserViewGuestRestOptions) {}

  afterHandBack(entry: BrowserViewEntry): void {
    this.reset(entry, this.options.throttling.handBacks(entry), 1);
  }

  /** Whether the guest is still unheld since the hand-back `handBack`. */
  private isCurrent(entry: BrowserViewEntry, handBack: number): boolean {
    return (
      !entry.webContents.isDestroyed() &&
      !this.options.throttling.isHeld(entry) &&
      this.options.throttling.handBacks(entry) === handBack
    );
  }

  private reset(entry: BrowserViewEntry, handBack: number, step: number): void {
    if (!this.isCurrent(entry, handBack)) return;
    if (this.options.pickReset(entry) === "copy") {
      this.copy(entry, handBack, step);
      return;
    }
    this.rehide(entry, handBack, step);
  }

  private rehide(
    entry: BrowserViewEntry,
    handBack: number,
    step: number,
  ): void {
    if (!withinSteps(step)) return;
    void this.options.drawHolds.rehideFrame(entry).then((rehidden) => {
      // The page declines while the window is on screen again, where a copy
      // resets the guest.
      if (rehidden === false && this.isCurrent(entry, handBack)) {
        this.copy(entry, handBack, step + 1);
      }
    });
  }

  private copy(entry: BrowserViewEntry, handBack: number, step: number): void {
    const pending = this.copies.get(entry);
    if (pending !== undefined) {
      // That copy recomputes the guest's visibility as it ends, and a second
      // would only add a capturer.
      pending.handBack = handBack;
      pending.step = step;
      pending.rescues = 0;
      this.rescueLater(entry, pending);
      return;
    }
    if (!withinSteps(step)) return;
    let copy: Promise<BrowserViewCapturedImage>;
    try {
      // An empty rect: a hidden capture with a size would also set the
      // guest's preferred size for capture.
      copy = entry.webContents.capturePage(undefined, { stayHidden: true });
    } catch (error) {
      logResetFailure(error);
      this.retry(entry, handBack, step);
      return;
    }
    const started: PendingCopy = {
      handBack,
      step,
      rescues: 0,
      rescueTimer: undefined,
      windowHold: null,
      windowTimer: undefined,
    };
    this.copies.set(entry, started);
    this.rescueLater(entry, started);
    // Electron resolves an empty image, counting no capturer, for a guest with
    // no size, and rejects one with no surface before counting it.
    copy.then(
      (image) => {
        this.copyEnded(entry, started, image.isEmpty() ? "failed" : "copied");
      },
      () => {
        this.copyEnded(entry, started, "failed");
      },
    );
  }

  /**
   * A pending copy is counted as a hidden capturer, and Chromium keeps
   * painting a guest that has one; the copy ends once a frame of the guest is
   * drawn, which a window hidden since the hand-back no longer does.
   */
  private rescueLater(entry: BrowserViewEntry, pending: PendingCopy): void {
    clearTimeout(pending.rescueTimer);
    pending.rescueTimer = setTimeout(() => {
      this.rescue(entry, pending);
    }, GUEST_RESET_COPY_GRACE_MS);
  }

  private isRescuable(entry: BrowserViewEntry, pending: PendingCopy): boolean {
    return (
      this.copies.get(entry) === pending &&
      this.isCurrent(entry, pending.handBack)
    );
  }

  private rescue(entry: BrowserViewEntry, pending: PendingCopy): void {
    if (!this.isRescuable(entry, pending)) return;
    if (pending.rescues >= GUEST_RESET_STEPS) {
      log.warn("[browser-view] guest reset gave up", {
        steps: GUEST_RESET_STEPS,
      });
      return;
    }
    pending.rescues += 1;
    // The re-hide needs no frame: a guest whose frame is not rendered is
    // hidden whatever capturers it has.
    if (this.options.pickReset(entry) === "rehide") {
      void this.options.drawHolds.rehideFrame(entry).then((rehidden) => {
        // Declined: the window is on screen again, and is asked once more.
        if (rehidden === false && this.isRescuable(entry, pending)) {
          this.rescueLater(entry, pending);
        }
      });
      return;
    }
    if (pending.windowHold !== null) return;
    if (this.windowHeldFor.get(entry) === pending.handBack) {
      log.warn("[browser-view] guest reset copy got no frame in time");
      return;
    }
    this.windowHeldFor.set(entry, pending.handBack);
    try {
      pending.windowHold = this.options.holdWindowDrawing(entry);
    } catch (error) {
      logResetFailure(error);
      return;
    }
    pending.windowTimer = setTimeout(() => {
      releaseWindow(pending);
      // A window hidden while it was held can still take the re-hide.
      if (
        this.isRescuable(entry, pending) &&
        this.options.pickReset(entry) === "rehide"
      ) {
        this.rescue(entry, pending);
        return;
      }
      log.warn("[browser-view] guest reset copy got no frame in time");
    }, GUEST_RESET_WINDOW_HOLD_MS);
  }

  private copyEnded(
    entry: BrowserViewEntry,
    pending: PendingCopy,
    outcome: CopyOutcome,
  ): void {
    this.copies.delete(entry);
    clearTimeout(pending.rescueTimer);
    releaseWindow(pending);
    const handBack = this.options.throttling.handBacks(entry);
    if (!this.isCurrent(entry, handBack)) return;
    // The budget is the copy's owner's; a later hand-back that picked a
    // re-hide instead starts its own.
    const step = pending.handBack === handBack ? pending.step : 1;
    if (outcome === "failed") {
      this.retry(entry, handBack, step);
      return;
    }
    if (this.options.pickReset(entry) === "rehide") {
      this.rehide(entry, handBack, step + 1);
    }
  }

  private retry(entry: BrowserViewEntry, handBack: number, step: number): void {
    if (!withinSteps(step + 1)) return;
    setTimeout(() => {
      this.reset(entry, handBack, step + 1);
    }, GUEST_RESET_RETRY_MS);
  }
}

function withinSteps(step: number): boolean {
  if (step <= GUEST_RESET_STEPS) return true;
  log.warn("[browser-view] guest reset gave up", { steps: GUEST_RESET_STEPS });
  return false;
}

function releaseWindow(pending: PendingCopy): void {
  clearTimeout(pending.windowTimer);
  const hold = pending.windowHold;
  if (hold === null) return;
  pending.windowHold = null;
  try {
    hold.release();
  } catch (error) {
    logResetFailure(error);
  }
}

function logResetFailure(error: unknown): void {
  log.warn("[browser-view] guest reset failed", {
    error: describeLogError(error),
  });
}
