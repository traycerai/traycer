import {
  FINE_INITIAL_BULK_SEND_CREDITS,
  PACED_INBOUND_CREDIT_GRANT_BATCH,
} from "./mux";
import { BULK_CHUNK_SIZE_BYTES } from "./chunking";

interface BulkSendWindowLimits {
  readonly initialBytes: number;
  readonly minBytes: number;
  readonly maxBytes: number;
  readonly minInFlight: number;
}

/**
 * Ungranted bytes a session may send before its first measurement. Smaller
 * holds up the first transfer on a fast link; larger queues ahead of live
 * frames on a slow one.
 */
const INITIAL_WINDOW_BYTES = 12 * BULK_CHUNK_SIZE_BYTES;

const MAX_WINDOW_BYTES = FINE_INITIAL_BULK_SEND_CREDITS * BULK_CHUNK_SIZE_BYTES;

/**
 * Frames that may always be ungranted, whatever their size. Two grant batches:
 * one below {@link PACED_INBOUND_CREDIT_GRANT_BATCH} deadlocks the transfer,
 * and exactly one leaves the link idle for a round trip.
 */
const MIN_WINDOW_FRAMES = 2 * PACED_INBOUND_CREDIT_GRANT_BATCH;

export const SESSION_BULK_SEND_WINDOW_LIMITS: BulkSendWindowLimits = {
  initialBytes: INITIAL_WINDOW_BYTES,
  minBytes: (MIN_WINDOW_FRAMES - 1) * BULK_CHUNK_SIZE_BYTES,
  maxBytes: MAX_WINDOW_BYTES,
  minInFlight: MIN_WINDOW_FRAMES,
};

/** Queueing delay the window aims for: what live frames may wait behind bulk. */
const TARGET_QUEUE_MS = 150;

/** How long a base delay is believed before it is measured again. */
const BASE_DELAY_MAX_AGE_MS = 10_000;

/** Back-to-back grants the delivery rate is read over. */
const RATE_GRANTS = 3;

interface SentFrame {
  readonly index: number;
  readonly at: number;
  readonly bytes: number;
  readonly grantedBytesAtSend: number;
  /** The window was at least half used, so this frame's grant may grow it. */
  readonly windowUsed: boolean;
}

/**
 * Sizes outstanding bulk bytes so that live frames wait about
 * {@link TARGET_QUEUE_MS} behind them, not behind a full credit window.
 *
 * Neither peer can see the relay's socket buffer, where bulk bytes pile up in
 * front of live frames on a slow link. The grants show it: a grant that takes
 * longer than the shortest one seen has waited in that queue. The window is
 * the measured delivery rate times (base delay + target queue), so it follows
 * the link in both directions. Sessions release frames in grant order, while
 * callers that track replies can release each request independently.
 */
export class BulkSendWindow {
  private readonly inFlight: SentFrame[] = [];
  private inFlightBytes = 0;
  private grantedBytes = 0;
  private windowBytes: number;
  private baseDelayMs = Number.POSITIVE_INFINITY;
  private baseMeasuredAt: number;
  private nextIndex = 0;
  /** Frames sent before this one say nothing about the link as it is now. */
  private firstSampledIndex = 0;
  private lastGrantAt = Number.NEGATIVE_INFINITY;
  private recentGrants: { readonly at: number; readonly bytes: number }[] = [];

  constructor(
    private readonly now: () => number,
    private readonly limits: BulkSendWindowLimits,
  ) {
    this.windowBytes = limits.initialBytes;
    this.baseMeasuredAt = now();
  }

  get sizeBytes(): number {
    return this.windowBytes;
  }

  get outstandingBytes(): number {
    return this.inFlightBytes;
  }

  hasRoom(): boolean {
    return (
      this.inFlight.length < this.limits.minInFlight ||
      this.inFlightBytes < this.windowBytes
    );
  }

  noteSent(bytes: number): number {
    const index = this.nextIndex++;
    this.inFlightBytes += bytes;
    this.inFlight.push({
      index,
      at: this.now(),
      bytes,
      grantedBytesAtSend: this.grantedBytes,
      windowUsed: this.inFlightBytes >= this.windowBytes / 2,
    });
    return index;
  }

  noteGranted(frames: number): void {
    const granted = this.inFlight.splice(0, frames);
    const newest = granted.at(-1);
    if (newest === undefined) return;
    let bytes = 0;
    for (const frame of granted) bytes += frame.bytes;
    // The peer grants on receiving `newest`, so its delay is exact. An older
    // frame of the batch may have waited for the batch to fill.
    this.noteDelivery(newest, bytes);
  }

  noteAnswered(index: number): void {
    const offset = this.inFlight.findIndex((frame) => frame.index === index);
    if (offset === -1) return;
    const [answered] = this.inFlight.splice(offset, 1);
    this.noteDelivery(answered, answered.bytes);
  }

  private noteDelivery(frame: SentFrame, bytes: number): void {
    this.inFlightBytes -= bytes;
    this.grantedBytes += bytes;
    const now = this.now();
    // The base delay ages only while bulk keeps flowing. A frame sent after
    // the previous grant marks a pause with no queue to drain, and counting it
    // would shrink the window of a session that was only idle. A lone ungranted
    // frame can sit through such a pause, so an empty window does not mark it.
    this.baseMeasuredAt += Math.max(
      0,
      frame.at - Math.max(this.lastGrantAt, this.baseMeasuredAt),
    );
    if (frame.index >= this.firstSampledIndex) {
      this.sample(frame, bytes, now);
    }
    this.lastGrantAt = now;
  }

  /** The link was cut: keep what is still ungranted, forget what was measured. */
  noteInterrupted(): void {
    this.windowBytes = Math.min(this.windowBytes, this.limits.initialBytes);
    this.measureBaseAgain(this.now());
  }

  private measureBaseAgain(now: number): void {
    this.baseDelayMs = Number.POSITIVE_INFINITY;
    this.baseMeasuredAt = now;
    this.firstSampledIndex = this.nextIndex;
    this.recentGrants = [];
  }

  private sample(frame: SentFrame, bytes: number, now: number): void {
    if (now - this.baseMeasuredAt > BASE_DELAY_MAX_AGE_MS) {
      // Half the window drains the queue, so the next samples see the link
      // without it.
      this.resize(this.windowBytes / 2);
      this.measureBaseAgain(now);
      return;
    }
    const delayMs = Math.max(1, now - frame.at);
    this.baseDelayMs = Math.min(this.baseDelayMs, delayMs);
    const targetDelayMs = this.baseDelayMs + TARGET_QUEUE_MS;
    const trainRate = this.trainRate(frame, now);

    if (delayMs > targetDelayMs) {
      if (this.windowBytes <= this.limits.minBytes) {
        // Nothing left to take off the queue: this is the link's own delay.
        this.baseDelayMs = delayMs;
        return;
      }
      const flightRate =
        (this.grantedBytes - frame.grantedBytesAtSend) / delayMs;
      this.resize(
        Math.min(
          this.windowBytes,
          Math.max(trainRate, flightRate) * targetDelayMs,
        ),
      );
      return;
    }
    if (frame.windowUsed) {
      this.resize(
        Math.min(
          2 * this.windowBytes,
          Math.max(
            // About one frame per round trip, so rounding to whole frames
            // cannot hold the window under the link's rate.
            this.windowBytes + (bytes * frame.bytes) / this.windowBytes,
            trainRate * targetDelayMs,
          ),
        ),
      );
    }
  }

  /**
   * Bytes per millisecond over the latest back-to-back grants, or 0 with fewer
   * than two. It reads a fast link's rate from its first few frames, a round
   * trip before the bytes delivered per flight can show it.
   */
  private trainRate(frame: SentFrame, now: number): number {
    if (frame.at >= this.lastGrantAt) this.recentGrants = [];
    this.recentGrants.push({ at: now, bytes: this.grantedBytes });
    if (this.recentGrants.length > RATE_GRANTS) this.recentGrants.shift();
    const first = this.recentGrants[0];
    return (this.grantedBytes - first.bytes) / Math.max(1, now - first.at);
  }

  private resize(bytes: number): void {
    this.windowBytes = Math.min(
      this.limits.maxBytes,
      Math.max(this.limits.minBytes, bytes),
    );
  }
}
