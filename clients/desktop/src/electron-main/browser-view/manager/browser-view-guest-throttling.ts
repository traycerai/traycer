import type { BrowserViewEntry } from "./browser-view-entry";

/** One reader's claim that the guest keeps painting while it is not shown. */
export interface BrowserViewGuestThrottlingHold {
  /** Idempotent. The last release hands throttling back. */
  release(): void;
}

/**
 * Background throttling off on a guest, counted per guest. A reader of a
 * guest's pixels needs it off - a minimized or hidden window would otherwise
 * stop the guest's frames - and two readers (PiP and a native capture) can run
 * on one guest at once, so the first stop must not throttle it under the other.
 */
export class BrowserViewGuestThrottling {
  private readonly counts = new Map<BrowserViewEntry, number>();

  hold(entry: BrowserViewEntry): BrowserViewGuestThrottlingHold {
    const count = this.counts.get(entry) ?? 0;
    // Counted only once it took: a guest that refuses (destroyed) holds nothing.
    if (count === 0) entry.webContents.setBackgroundThrottling(false);
    this.counts.set(entry, count + 1);
    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        this.releaseOne(entry);
      },
    };
  }

  /** The guest is gone: nothing is handed back to it. */
  forget(entry: BrowserViewEntry): void {
    this.counts.delete(entry);
  }

  private releaseOne(entry: BrowserViewEntry): void {
    const count = this.counts.get(entry);
    if (count === undefined) return;
    if (count > 1) {
      this.counts.set(entry, count - 1);
      return;
    }
    this.counts.delete(entry);
    if (!entry.webContents.isDestroyed()) {
      entry.webContents.setBackgroundThrottling(true);
    }
  }
}
