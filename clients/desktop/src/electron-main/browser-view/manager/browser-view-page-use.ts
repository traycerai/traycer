import { PERSON_USE_MS } from "../storage/site-use";
import type { BrowserViewEntry } from "./browser-view-entry";

interface PageUse {
  lastInputAt: number;
  /** Fires once the use may have ended. */
  timer: NodeJS.Timeout;
}

/**
 * Whether the person is using a guest's page: they gave it input within
 * {@link PERSON_USE_MS}, for `electronTabState.inUse`. An agent's input is
 * never noted here.
 */
export class BrowserViewPageUse {
  private readonly uses = new Map<BrowserViewEntry, PageUse>();
  private readonly onChanged: (entry: BrowserViewEntry) => void;

  /** `onChanged` runs as a page's use begins and as it ends. */
  constructor(onChanged: (entry: BrowserViewEntry) => void) {
    this.onChanged = onChanged;
  }

  note(entry: BrowserViewEntry): void {
    const now = performance.now();
    const use = this.uses.get(entry);
    if (use !== undefined) {
      use.lastInputAt = now;
      return;
    }
    this.uses.set(entry, {
      lastInputAt: now,
      timer: this.checkIn(entry, PERSON_USE_MS),
    });
    this.onChanged(entry);
  }

  isInUse(entry: BrowserViewEntry): boolean {
    return this.uses.has(entry);
  }

  forget(entry: BrowserViewEntry): void {
    const use = this.uses.get(entry);
    if (use === undefined) return;
    clearTimeout(use.timer);
    this.uses.delete(entry);
  }

  private checkIn(entry: BrowserViewEntry, delayMs: number): NodeJS.Timeout {
    return setTimeout(() => {
      const use = this.uses.get(entry);
      if (use === undefined) return;
      const leftMs = use.lastInputAt + PERSON_USE_MS - performance.now();
      if (leftMs > 0) {
        use.timer = this.checkIn(entry, leftMs);
        return;
      }
      this.uses.delete(entry);
      this.onChanged(entry);
    }, delayMs);
  }
}
