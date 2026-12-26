import { describe, expect, it } from "vitest";
import {
  BulkSendWindow,
  SESSION_BULK_SEND_WINDOW_LIMITS,
} from "../bulk-send-window";
import { BULK_CHUNK_SIZE_BYTES } from "../chunking";
import {
  FINE_INITIAL_BULK_SEND_CREDITS,
  PACED_INBOUND_CREDIT_GRANT_BATCH,
} from "../mux";

/** 1 Mbps is 125 bytes per millisecond. */
const BYTES_PER_MS_PER_MBPS = 125;
const ONE_WAY_MS = 50;

/**
 * An endless bulk sender on a virtual FIFO link: frames serialize at
 * `mbps`, cross in `ONE_WAY_MS`, and the receiver grants every
 * `PACED_INBOUND_CREDIT_GRANT_BATCH` of them, which takes `ONE_WAY_MS` back.
 * The credit window caps the frames, as it does in the schedulers.
 */
class VirtualLink {
  now = 0;
  mbps: number;
  ungranted = 0;
  peakUngranted = 0;
  grantedFrames = 0;
  private freeAt = 0;
  private received = 0;
  private readonly grantsDueAt: number[] = [];
  readonly window = new BulkSendWindow(
    () => this.now,
    SESSION_BULK_SEND_WINDOW_LIMITS,
  );

  constructor(
    mbps: number,
    private readonly frameBytes: number,
  ) {
    this.mbps = mbps;
  }

  fill(): void {
    while (
      this.ungranted < FINE_INITIAL_BULK_SEND_CREDITS &&
      this.window.hasRoom()
    ) {
      this.window.noteSent(this.frameBytes);
      this.ungranted += 1;
      this.peakUngranted = Math.max(this.peakUngranted, this.ungranted);
      this.freeAt =
        Math.max(this.now, this.freeAt) +
        this.frameBytes / (this.mbps * BYTES_PER_MS_PER_MBPS);
      this.received += 1;
      if (this.received % PACED_INBOUND_CREDIT_GRANT_BATCH === 0) {
        this.grantsDueAt.push(this.freeAt + 2 * ONE_WAY_MS);
      }
    }
  }

  run(durationMs: number): void {
    const end = this.now + durationMs;
    this.fill();
    while (this.grantsDueAt.length > 0 && this.grantsDueAt[0] <= end) {
      this.now = Math.max(this.now, this.grantsDueAt.shift() ?? end);
      this.window.noteGranted(PACED_INBOUND_CREDIT_GRANT_BATCH);
      this.ungranted -= PACED_INBOUND_CREDIT_GRANT_BATCH;
      this.grantedFrames += PACED_INBOUND_CREDIT_GRANT_BATCH;
      this.fill();
    }
    this.now = end;
  }

  /** Most frames ungranted at once during the next `durationMs`. */
  peakOver(durationMs: number): number {
    this.peakUngranted = this.ungranted;
    this.run(durationMs);
    return this.peakUngranted;
  }

  /** Fraction of the link's rate granted back over the next `durationMs`. */
  utilizationOver(durationMs: number): number {
    const before = this.grantedFrames;
    this.run(durationMs);
    return (
      ((this.grantedFrames - before) * this.frameBytes) /
      (this.mbps * BYTES_PER_MS_PER_MBPS * durationMs)
    );
  }
}

describe("BulkSendWindow", () => {
  it("holds only a few frames ungranted on a slow link", () => {
    const link = new VirtualLink(2, BULK_CHUNK_SIZE_BYTES);
    link.run(20_000);

    expect(link.peakOver(20_000)).toBeLessThanOrEqual(6);
  });

  it("opens far enough to keep a fast link busy", () => {
    const link = new VirtualLink(50, BULK_CHUNK_SIZE_BYTES);
    link.run(1_000);

    expect(link.utilizationOver(5_000)).toBeGreaterThan(0.9);
  });

  it("shrinks when the link slows down", () => {
    const link = new VirtualLink(50, BULK_CHUNK_SIZE_BYTES);
    link.run(5_000);
    expect(link.peakOver(1_000)).toBeGreaterThan(12);

    link.mbps = 2;
    link.run(20_000);

    expect(link.peakOver(5_000)).toBeLessThanOrEqual(6);
  });

  it("grows when the link speeds up", () => {
    const link = new VirtualLink(2, BULK_CHUNK_SIZE_BYTES);
    link.run(20_000);

    link.mbps = 50;
    link.run(3_000);

    expect(link.utilizationOver(5_000)).toBeGreaterThan(0.9);
  });

  it("restarts from the starting window after a cut, whatever the late grants' delay suggests", () => {
    const link = new VirtualLink(50, BULK_CHUNK_SIZE_BYTES);
    link.run(5_000);
    expect(link.ungranted).toBeGreaterThan(20);

    link.window.noteInterrupted();
    // Still ungranted, so still counted.
    expect(link.window.hasRoom()).toBe(false);

    // The grants owed from before the cut arrive 5 s late.
    link.now += 5_000;
    link.run(0);

    expect(link.ungranted).toBeLessThanOrEqual(
      FINE_INITIAL_BULK_SEND_CREDITS / 4,
    );
  });

  // An odd frame sits ungranted through every pause: no grant covers it alone.
  it.each([0, 1])(
    "does not count idle time toward the base delay's age, %i frame left ungranted",
    (leftover) => {
      let now = 0;
      const window = new BulkSendWindow(
        () => now,
        SESSION_BULK_SEND_WINDOW_LIMITS,
      );
      for (let i = 0; i < leftover; i += 1) window.noteSent(100);
      // Two small frames every 11 s: never enough bulk to make a queue.
      for (let cycle = 0; cycle < 10; cycle += 1) {
        now += 11_000;
        window.noteSent(100);
        window.noteSent(100);
        now += 100;
        window.noteGranted(2);
      }

      let sent = 0;
      while (window.hasRoom()) {
        window.noteSent(BULK_CHUNK_SIZE_BYTES);
        sent += 1;
      }
      expect(sent).toBe(12);
    },
  );

  it("always lets two grant batches be in flight, so frames larger than the window still complete", () => {
    const link = new VirtualLink(50, 16 * BULK_CHUNK_SIZE_BYTES);
    link.run(20_000);

    expect(link.grantedFrames).toBeGreaterThan(40);
  });
});

describe("BulkSendWindow for batched reads", () => {
  const limits = {
    initialBytes: 32 * 1024,
    minBytes: 16 * 1024,
    maxBytes: 512 * 1024,
    minInFlight: 2,
  };

  it("keeps room for a second read after a slow answer shrinks the window", () => {
    let now = 0;
    const window = new BulkSendWindow(() => now, limits);
    const fast = window.noteSent(8 * 1024);
    now += 50;
    window.noteAnswered(fast);
    const slow = window.noteSent(8 * 1024);
    now += 1_000;
    window.noteAnswered(slow);

    expect(window.sizeBytes).toBe(16 * 1024);
    window.noteSent(16 * 1024);
    expect(window.hasRoom()).toBe(true);
    window.noteSent(8 * 1024);
    expect(window.hasRoom()).toBe(false);
  });

  it("caps fast batches at 512 KiB of requested bytes", () => {
    let now = 0;
    const window = new BulkSendWindow(() => now, limits);
    let peakBytes = 0;
    expect(window.sizeBytes).toBe(32 * 1024);
    for (let round = 0; round < 16; round += 1) {
      const readBytes = Math.floor(window.sizeBytes / 4);
      const reads = Array.from({ length: 4 }, () => window.noteSent(readBytes));
      peakBytes = Math.max(peakBytes, window.outstandingBytes);
      now += 50;
      for (const read of reads) window.noteAnswered(read);
    }
    expect(peakBytes).toBe(512 * 1024);
  });

  it("releases only the bytes belonging to each out-of-order answer", () => {
    const window = new BulkSendWindow(() => 0, limits);
    const first = window.noteSent(8 * 1024);
    const second = window.noteSent(10 * 1024);
    const third = window.noteSent(12 * 1024);

    window.noteAnswered(second);
    expect(window.outstandingBytes).toBe(20 * 1024);
    window.noteAnswered(third);
    window.noteAnswered(third);
    expect(window.outstandingBytes).toBe(8 * 1024);
    window.noteAnswered(first);
    expect(window.outstandingBytes).toBe(0);
  });
});
