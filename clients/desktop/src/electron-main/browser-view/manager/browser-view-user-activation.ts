import type { Input } from "electron";
import { isBareModifierKey } from "./browser-view-chords";
import type { BrowserViewEntry } from "./browser-view-entry";
import { BROWSER_VIEW_POPUP_GESTURE_WINDOW_MS } from "./browser-view-popup-gesture";

/**
 * Which of a guest's committed navigations followed the person's own local
 * activation input on it, for `electronTabState.userActivated`.
 *
 * Activation input is a press the desktop's per-event attribution reads as
 * the person's, a key-down of the person's that is not Escape or a modifier
 * alone, or the tile's own address bar and navigation buttons. Nothing a
 * viewer or an agent dispatched over CDP is ever noted here, and neither is a
 * wheel, a move, a release or a key-up. A main-frame, cross-document
 * navigation that starts within the window after it is activated, and only
 * the report of its commit says so.
 */
export class BrowserViewUserActivation {
  private readonly now: () => number;
  private readonly activatedAt = new WeakMap<BrowserViewEntry, number>();
  private readonly activatedNavigations = new WeakSet<BrowserViewEntry>();
  private reportingCommitOf: BrowserViewEntry | null = null;

  constructor(now: () => number) {
    this.now = now;
  }

  /** The person's own activation input on `entry`'s guest, just now. */
  activated(entry: BrowserViewEntry): void {
    this.activatedAt.set(entry, this.now());
  }

  /** A main-frame, cross-document navigation started in `entry`'s guest. */
  navigationStarted(entry: BrowserViewEntry): void {
    const at = this.activatedAt.get(entry);
    if (
      at !== undefined &&
      this.now() - at <= BROWSER_VIEW_POPUP_GESTURE_WINDOW_MS
    ) {
      this.activatedNavigations.add(entry);
    } else {
      this.activatedNavigations.delete(entry);
    }
  }

  /**
   * Runs `report` as the report of `entry`'s main-frame commit: while it
   * runs, {@link isReportingActivatedCommit} says whether the committed
   * navigation was activated. Each started navigation is reported once.
   */
  reportCommit(entry: BrowserViewEntry, report: () => void): void {
    this.reportingCommitOf = this.activatedNavigations.delete(entry)
      ? entry
      : null;
    try {
      report();
    } finally {
      this.reportingCommitOf = null;
    }
  }

  isReportingActivatedCommit(entry: BrowserViewEntry): boolean {
    return this.reportingCommitOf === entry;
  }
}

/** A key-down that activates: not Escape, and not a modifier alone. */
export function isActivationKey(input: Input): boolean {
  return (
    input.type === "keyDown" &&
    input.key !== "Escape" &&
    !isBareModifierKey(input.key)
  );
}
