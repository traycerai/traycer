import { RELAY_PONG_TIMEOUT_MS } from "@traycer/protocol/host-transport/remote/config";

/**
 * A machine sleep inferred from the clocks, for a window that may get no other
 * signal of one: a browser tab can see no visibility change when a laptop lid
 * closes. `Date.now()` goes on across a sleep while `performance.now()` stops
 * where the browser pauses it, so their difference jumps by the time asleep.
 * Where `performance.now()` does not stop, the difference stays put and no
 * sleep is inferred.
 *
 * A jump of more than one relay pong timeout is a sleep; a smaller one is a
 * clock adjustment, and is not. A wall clock stepped forward by more (a manual
 * change, a large NTP step) reads as a sleep too: it costs one wake settle and
 * a resume, and never a backgrounding, so it ends no call.
 */
export function clockOffset(): number {
  return Date.now() - performance.now();
}

/**
 * Whether the clocks have jumped by more than a sleep's worth since `offset`
 * was read.
 */
export function sleptSince(offset: number): boolean {
  return clockOffset() - offset > RELAY_PONG_TIMEOUT_MS;
}

/**
 * One reader's baseline. Every reader in the window keeps its own, so each
 * finds each sleep, whichever of them reads first after it.
 */
export class SleepGapReader {
  private lastOffset: number | null = null;

  /**
   * Takes a reading. Returns how long the machine slept since this reader's
   * last one, or null when it did not; every reading is the baseline of the
   * next.
   */
  take(): number | null {
    const previous = this.lastOffset;
    const offset = clockOffset();
    this.lastOffset = offset;
    if (previous === null || !sleptSince(previous)) return null;
    return offset - previous;
  }
}
