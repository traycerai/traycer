import type { BrowserViewEntry } from "./browser-view-entry";

/** One reader's claim that the guest keeps painting while it is not shown. */
export interface BrowserViewGuestThrottlingHold {
  /**
   * Idempotent. The last release hands throttling back, and only that call
   * returns true.
   */
  release(): boolean;
}

/**
 * Background throttling off on a guest, counted per guest. A reader of a
 * guest's pixels needs it off - a minimized or hidden window would otherwise
 * stop the guest's frames - and two readers (PiP and a native capture) can run
 * on one guest at once, so the first stop must not throttle it under the other.
 */
export class BrowserViewGuestThrottling {
  private readonly counts = new Map<BrowserViewEntry, number>();
  private readonly handBackCounts = new WeakMap<BrowserViewEntry, number>();

  isHeld(entry: BrowserViewEntry): boolean {
    return this.counts.has(entry);
  }

  /**
   * How many times the guest's throttling has been handed back: a reset begun
   * for one hand-back stops once another has happened.
   */
  handBacks(entry: BrowserViewEntry): number {
    return this.handBackCounts.get(entry) ?? 0;
  }

  hold(entry: BrowserViewEntry): BrowserViewGuestThrottlingHold {
    const count = this.counts.get(entry) ?? 0;
    // Counted only once it took: a guest that refuses (destroyed) holds nothing.
    if (count === 0) entry.webContents.setBackgroundThrottling(false);
    this.counts.set(entry, count + 1);
    let released = false;
    return {
      release: () => {
        if (released) return false;
        released = true;
        return this.releaseOne(entry);
      },
    };
  }

  /**
   * A page or an iframe has arrived in the guest, an error page included. Its
   * host took the throttling setting as it was made, and no later call reached
   * it, so the setting is said again. Otherwise one whose hold ended while it
   * was on its way would never rest, and a page that arrives in a hidden window
   * under a hold would not draw. An iframe that arrives there still does not:
   * `false` shows iframes only when the page itself was hidden.
   */
  pageArrived(entry: BrowserViewEntry): void {
    entry.webContents.setBackgroundThrottling(!this.isHeld(entry));
  }

  /** The guest is gone: nothing is handed back to it. */
  forget(entry: BrowserViewEntry): void {
    this.counts.delete(entry);
  }

  private releaseOne(entry: BrowserViewEntry): boolean {
    const count = this.counts.get(entry);
    if (count === undefined) return false;
    if (count > 1) {
      this.counts.set(entry, count - 1);
      return false;
    }
    this.counts.delete(entry);
    if (entry.webContents.isDestroyed()) return false;
    entry.webContents.setBackgroundThrottling(true);
    this.handBackCounts.set(entry, this.handBacks(entry) + 1);
    return true;
  }
}
