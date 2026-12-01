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

/**
 * How long a reset copy may stay pending before it is helped. While pending it
 * counts as a hidden capturer, and Chromium keeps painting a guest that has
 * one; it ends once a frame of the guest is drawn, which a window hidden since
 * the hand-back no longer does.
 */
export const GUEST_RESET_COPY_GRACE_MS = 500;

/** How long the window is held drawing for a reset copy that is pending. */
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

type CopyOutcome = "copied" | "failed" | "pending";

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
  /** Guests with a reset copy still pending, at most one each. */
  private readonly copying = new WeakSet<BrowserViewEntry>();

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
    // A pending copy recomputes the guest's visibility as it ends and picks
    // again then, so a second one would only add a capturer.
    if (this.copying.has(entry) || !withinSteps(step)) return;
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
    this.copying.add(entry);
    let windowHold: { release(): void } | null = null;
    let windowTimer: NodeJS.Timeout | undefined;
    let ended = false;
    const end = (outcome: CopyOutcome): void => {
      if (ended) return;
      ended = true;
      clearTimeout(graceTimer);
      clearTimeout(windowTimer);
      this.copying.delete(entry);
      if (windowHold !== null) releaseQuietly(windowHold);
      this.afterCopy(entry, outcome, step);
    };
    const graceTimer = setTimeout(() => {
      if (!this.isCurrent(entry, handBack)) return;
      // A hidden window draws no frame of the guest, but the re-hide does not
      // need one: a guest whose frame is not rendered is hidden whatever
      // capturers it has.
      if (this.options.pickReset(entry) === "rehide") {
        void this.options.drawHolds.rehideFrame(entry);
        return;
      }
      try {
        windowHold = this.options.holdWindowDrawing(entry);
      } catch (error) {
        logResetFailure(error);
        return;
      }
      windowTimer = setTimeout(
        () => end("pending"),
        GUEST_RESET_WINDOW_HOLD_MS,
      );
    }, GUEST_RESET_COPY_GRACE_MS);
    // Electron resolves an empty image, counting no capturer, for a guest with
    // no size, and rejects one with no surface before counting it.
    copy.then(
      (image) => end(image.isEmpty() ? "failed" : "copied"),
      () => end("failed"),
    );
  }

  private afterCopy(
    entry: BrowserViewEntry,
    outcome: CopyOutcome,
    step: number,
  ): void {
    const handBack = this.options.throttling.handBacks(entry);
    if (!this.isCurrent(entry, handBack)) return;
    if (outcome === "failed") {
      this.retry(entry, handBack, step);
      return;
    }
    if (this.options.pickReset(entry) === "rehide") {
      this.rehide(entry, handBack, step + 1);
      return;
    }
    if (outcome === "pending") {
      log.warn("[browser-view] guest reset copy got no frame in time");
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

function releaseQuietly(hold: { release(): void }): void {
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
