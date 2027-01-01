import type { TimerHandle } from "../timers";
import {
  FINE_INBOUND_CREDIT_GRANT_BATCH,
  PACED_INBOUND_CREDIT_GRANT_BATCH,
  QosClass,
  type EncodeMuxFrameInput,
} from "@traycer/protocol/host-transport/mux";
import {
  ChunkPacer,
  type OutboundChunkSource,
} from "@traycer/protocol/host-transport/chunking";
import {
  BulkSendWindow,
  SESSION_BULK_SEND_WINDOW_LIMITS,
} from "@traycer/protocol/host-transport/bulk-send-window";

/**
 * Queue logical messages and assign sequence numbers as frames are pulled.
 * After resends, check interactive work before bulk. Only queued bulk spends
 * session credits, including bodies over 1 MiB regardless of stream class.
 *
 * Keep FIFO per stream across both queues. Interleaving messages on a
 * stream corrupts reassembly, so skip work behind an earlier message even
 * across priorities and serialize writes through async encode and encrypt.
 *
 * Relay and pool sockets pace every frame, including single interactive
 * frames. The relay counts all classes and kills over-budget sessions.
 * If pacing blocks progress, wake the pump on clock-driven bucket refill.
 * Local sockets have no relay limit and skip pacing.
 */

interface QueuedSource {
  readonly source: OutboundChunkSource;
  /** Enqueue order across both queues; the per-stream FIFO comparator. */
  readonly serial: number;
}

export interface PrioritySchedulerOptions {
  /** The local carrier has no relay pacer and shares bulk fairly by stream. */
  readonly localCarrier?: true;
  /** Defer the first REQUEST or SUBSCRIBE debit until commitment. */
  readonly reserveStart?: (frame: EncodeMuxFrameInput) => boolean;
  /**
   * Serialized wire write (encode → Noise-encrypt → socket.send). It reports
   * the bytes it sends through `reportSent`: more than the frame was paced for
   * is charged before the next frame is paced. It calls `reportWritten` once
   * the socket has taken the frame, which may be before it returns.
   */
  readonly write: (
    frame: EncodeMuxFrameInput,
    reportSent: (bytes: number) => void,
    reportWritten: () => void,
  ) => Promise<void>;
  /** Invoked once if a write rejects; the pump stops and the session recovers. */
  readonly onWriteError: (error: unknown) => void;
  readonly initialBulkCredits: number;
  /** Injectable clock for the pacer + resume timer; `undefined` = `Date.now`. */
  readonly now: (() => number) | undefined;
}

/** A frame pulled from a queue, with the bytes the pacer took for it. */
interface PacedFrame {
  readonly frame: EncodeMuxFrameInput;
  readonly pacedBytes: number;
}

/** A resume gap draining ahead of both queues. */
interface ResumeResend {
  readonly frames: readonly Uint8Array[];
  /** Reports the bytes it sends, as {@link PrioritySchedulerOptions.write} does. */
  readonly write: (
    muxFrame: Uint8Array,
    reportSent: (bytes: number) => void,
  ) => Promise<void>;
  readonly onDrained: () => void;
  next: number;
}

export class PriorityScheduler {
  private readonly interactive: QueuedSource[] = [];
  private readonly bulk: QueuedSource[] = [];
  private readonly options: PrioritySchedulerOptions;
  private readonly now: () => number;
  private readonly pacer: ChunkPacer | null;
  private bulkCursor = 0;
  /** The stream {@link pullLocalBulk} last served, to give another eligible
   * stream a turn before returning to it. */
  private lastBulkStreamId: number | null = null;
  private bulkCredits: number;
  /** Holds bulk below the credits on a link that is slower than them; see {@link paceBulk}. */
  private bulkWindow: BulkSendWindow | null = null;
  private nextSerial = 0;
  private pumping = false;
  private stopped = false;
  private paused = false;
  private paceResumeTimer: TimerHandle | null = null;
  private paceResumeAtMs: number | null = null;
  /** The resume gap still draining; see {@link resumeAfterResend}. */
  private resend: ResumeResend | null = null;
  /** The one write in flight, for {@link writeSettled}. */
  private inFlightWrite: Promise<void> | null = null;
  /**
   * Notify the session outside queue scans so a listener can enqueue safely
   * without re-entering the sender. For an unchunked frame reported written
   * synchronously, defer notification to a microtask after enqueue returns.
   * Otherwise notify after the write resolves, before the next pull.
   */
  onFrameWritten: ((streamId: number) => void) | null = null;

  constructor(options: PrioritySchedulerOptions) {
    this.options = options;
    this.now = options.now ?? (() => Date.now());
    this.pacer =
      options.localCarrier === true ? null : new ChunkPacer(this.now);
    this.bulkCredits = options.initialBulkCredits;
  }

  enqueue(source: OutboundChunkSource): void {
    if (this.stopped) {
      return;
    }
    const item: QueuedSource = { source, serial: this.nextSerial++ };
    if (source.qos === QosClass.BULK) {
      this.bulk.push(item);
    } else {
      this.interactive.push(item);
    }
    void this.pump();
  }

  grantCredits(credits: number): void {
    if (credits <= 0) {
      return;
    }
    this.bulkCredits += credits;
    this.bulkWindow?.noteGranted(credits);
    void this.pump();
  }

  /**
   * Replace the unspent window only after openAck confirms fine grants.
   * Bulk cannot start before readiness. Even if that changes, assigning
   * the negotiated size is safer than taking the minimum. Excess credit
   * weakens pacing, but a window below one grant batch deadlocks a transfer.
   */
  adoptNegotiatedCreditWindow(credits: number): void {
    this.bulkCredits = credits;
    void this.pump();
  }

  /**
   * Sizes the ungranted bulk from the measured link, once the handshake
   * negotiated it (`negotiatesPacedCredits`).
   */
  paceBulk(): void {
    this.bulkWindow = new BulkSendWindow(
      this.now,
      SESSION_BULK_SEND_WINDOW_LIMITS,
    );
  }

  availableCredits(): number {
    return this.bulkCredits;
  }

  /**
   * Hold new and partially sent messages while the host is absent or a
   * resume exchange owns the wire. Cancel the current resend because the
   * next exchange recomputes the gap from the ledger.
   *
   * Before initial attach acknowledgement, host_attached can simply
   * {@link resume} a paused queue. A successful resume keeps the Noise
   * channel and uses {@link resumeAfterResend}. Otherwise the responder
   * may have lost state, so rebuilding calls {@link stop} to drop work
   * for the higher layer to send again after the handshake.
   */
  pause(): void {
    this.paused = true;
    this.bulkWindow?.noteInterrupted();
    this.resend = null;
  }

  /** Ends a pause with nothing to resend. See {@link pause}. */
  resume(): void {
    if (!this.paused) {
      return;
    }
    this.paused = false;
    void this.pump();
  }

  /**
   * Serialize and resend the gap before either queue, without appending
   * to the ledger again. Resends count against relay pacing but spend no
   * extra bulk credit because the peer grants once per unique frame.
   *
   * REQUEST and SUBSCRIBE pay at commitment. An established stream has
   * already paid at pull, even for a held send.
   *
   * After the last write resolves, end the pause and run onDrained before
   * queued work. An empty gap drains synchronously unless the pump is busy.
   * If {@link pause} or {@link stop} interrupts the resend, skip onDrained.
   */
  resumeAfterResend(
    frames: readonly Uint8Array[],
    write: (
      muxFrame: Uint8Array,
      reportSent: (bytes: number) => void,
    ) => Promise<void>,
    onDrained: () => void,
  ): void {
    if (this.stopped) {
      return;
    }
    this.resend = { frames, write, onDrained, next: 0 };
    void this.pump();
  }

  /**
   * Resolves when the write in flight, if any, has settled. A resume exchange
   * waits on it: sealing is not serialized once a Noise counter is reserved,
   * so a frame still sealing could otherwise reach the peer after RESUME and
   * be counted ahead of the gap. Never rejects; a failed write reports through
   * `onWriteError`.
   */
  writeSettled(): Promise<void> {
    return this.inFlightWrite === null
      ? Promise.resolve()
      : this.inFlightWrite.catch(() => undefined);
  }

  /**
   * Scan both queues for remaining body bytes, including partial transfers.
   * A running total would need updating on dropStreamOutbound and stop.
   *
   * Tunnels bound data by TUNNEL_STREAM_WINDOW_FRAMES plus three control
   * frames per stream (coalesced credit, end, finished). That keeps tunnel
   * entries to 35 per stream. A byte limit alone would allow enough one-byte
   * writes to make repeated scans quadratic.
   */
  queuedBytesForStream(streamId: number): number {
    let total = 0;
    for (const queue of [this.interactive, this.bulk]) {
      for (const item of queue) {
        if (item.source.streamId === streamId) {
          total += item.source.remainingBytes;
        }
      }
    }
    return total;
  }

  /** Queued MESSAGES (a mid-transfer chunk source still counts as one). */
  queuedCount(): number {
    return this.interactive.length + this.bulk.length;
  }

  /**
   * Drops every queued message for one stream — including a partially-sent
   * chunk source. The caller then sends that stream's terminal CLOSE/FATAL,
   * which the peer's reassembler accepts mid-sequence as a transfer abort.
   */
  dropStreamOutbound(streamId: number): void {
    for (const queue of [this.interactive, this.bulk]) {
      for (let index = queue.length - 1; index >= 0; index -= 1) {
        if (queue[index].source.streamId === streamId) {
          queue.splice(index, 1);
        }
      }
    }
  }

  /**
   * Drops all queued frames and halts the pump — called when the underlying
   * session resets (a resume rebuilds the mux, so in-flight frames are re-driven
   * by the higher layer, never replayed blindly).
   */
  stop(): void {
    this.stopped = true;
    this.interactive.length = 0;
    this.bulk.length = 0;
    this.resend = null;
    if (this.paceResumeTimer !== null) {
      clearTimeout(this.paceResumeTimer);
      this.paceResumeTimer = null;
    }
  }

  private blockedByOtherQueue(
    other: readonly QueuedSource[],
    item: QueuedSource,
  ): boolean {
    for (const candidate of other) {
      if (
        candidate.source.streamId === item.source.streamId &&
        candidate.serial < item.serial
      ) {
        return true;
      }
    }
    return false;
  }

  private pullFromQueue(
    queue: QueuedSource[],
    other: readonly QueuedSource[],
  ): PacedFrame | null {
    // Streams already passed over in this scan: a later item for one of them
    // must not overtake the earlier item that was skipped.
    const blockedStreams = new Set<number>();
    for (let index = 0; index < queue.length; index += 1) {
      const item = queue[index];
      const streamId = item.source.streamId;
      if (blockedStreams.has(streamId)) {
        continue;
      }
      if (this.blockedByOtherQueue(other, item)) {
        blockedStreams.add(streamId);
        continue;
      }
      if (!item.source.mayBegin()) {
        queue.splice(index, 1);
        index -= 1;
        continue;
      }
      const frameBytes = item.source.nextFrameByteSize;
      if (this.pacer !== null && !this.pacer.tryConsume(frameBytes)) {
        this.notePaceWait(this.pacer.msUntilAvailable(frameBytes));
        blockedStreams.add(streamId);
        continue;
      }
      const frame = item.source.nextFrame();
      if (item.source.done) {
        queue.splice(index, 1);
      }
      return { frame, pacedBytes: frameBytes };
    }
    return null;
  }

  private next(): PacedFrame | null {
    const interactive = this.pullFromQueue(this.interactive, this.bulk);
    if (interactive !== null) {
      return interactive;
    }
    if (
      this.bulk.length > 0 &&
      this.bulkCredits > 0 &&
      this.bulkWindow?.hasRoom() !== false
    ) {
      const bulk =
        this.options.localCarrier === true
          ? this.pullLocalBulk()
          : this.pullFromQueue(this.bulk, this.interactive);
      if (bulk !== null) {
        if (!this.options.reserveStart?.(bulk.frame))
          this.spendBulkCredit(
            bulk.frame.binary?.byteLength ?? bulk.pacedBytes,
          );
        return bulk;
      }
    }
    return null;
  }

  /** A reserved start holds the only writer until it commits or is discarded. */
  spendBulkCredit(bytes: number): void {
    this.bulkCredits -= 1;
    this.bulkWindow?.noteSent(bytes);
  }

  /** Serve one chunk per stream while preserving each stream's message order. */
  private pullLocalBulk(): PacedFrame | null {
    while (this.bulk.length > 0) {
      const floor = new Map<number, number>();
      for (const item of this.bulk) {
        const streamId = item.source.streamId;
        if (!floor.has(streamId)) floor.set(streamId, item.serial);
      }
      const start = this.bulkCursor % this.bulk.length;
      let sameStreamIndex = -1;
      let chosenIndex = -1;
      for (let scanned = 0; scanned < this.bulk.length; scanned += 1) {
        const index = (start + scanned) % this.bulk.length;
        const item = this.bulk[index];
        if (floor.get(item.source.streamId) !== item.serial) continue;
        if (this.blockedByOtherQueue(this.interactive, item)) continue;
        // Prefer a different stream from the one just served; fall back to
        // this one only if nothing else is eligible this pass.
        if (item.source.streamId === this.lastBulkStreamId) {
          if (sameStreamIndex === -1) sameStreamIndex = index;
          continue;
        }
        chosenIndex = index;
        break;
      }
      if (chosenIndex === -1) chosenIndex = sameStreamIndex;
      if (chosenIndex === -1) return null;
      const item = this.bulk[chosenIndex];
      if (!item.source.mayBegin()) {
        this.bulk.splice(chosenIndex, 1);
        this.bulkCursor = chosenIndex;
        continue;
      }
      const frameBytes = item.source.nextFrameByteSize;
      const frame = item.source.nextFrame();
      this.lastBulkStreamId = item.source.streamId;
      if (item.source.done) this.bulk.splice(chosenIndex, 1);
      this.bulkCursor =
        this.bulk.length === 0
          ? 0
          : (item.source.done ? chosenIndex : chosenIndex + 1) %
            this.bulk.length;
      return { frame, pacedBytes: frameBytes };
    }
    return null;
  }

  private notePaceWait(waitMs: number): void {
    const resumeAt = this.now() + waitMs;
    if (this.paceResumeAtMs === null || resumeAt < this.paceResumeAtMs) {
      this.paceResumeAtMs = resumeAt;
    }
  }

  private armPaceResume(): void {
    const resumeAt = this.paceResumeAtMs;
    this.paceResumeAtMs = null;
    if (
      resumeAt === null ||
      this.stopped ||
      (this.paused && this.resend === null) ||
      this.paceResumeTimer !== null
    ) {
      return;
    }
    const delay = Math.max(1, resumeAt - this.now());
    this.paceResumeTimer = setTimeout(() => {
      this.paceResumeTimer = null;
      void this.pump();
    }, delay);
  }

  /**
   * One step of the resend. Returns whether the pump goes on: `false` means
   * paced out, with the refill armed.
   */
  private async pumpResend(resend: ResumeResend): Promise<boolean> {
    const frame = resend.frames[resend.next];
    if (frame === undefined) {
      this.resend = null;
      this.paused = false;
      resend.onDrained();
      return true;
    }
    this.paceResumeAtMs = null;
    if (this.pacer !== null && !this.pacer.tryConsume(frame.byteLength)) {
      this.notePaceWait(this.pacer.msUntilAvailable(frame.byteLength));
      this.armPaceResume();
      return false;
    }
    resend.next += 1;
    await this.trackWrite(
      resend.write(frame, (sent) => {
        this.chargeBeyondPaced(sent, frame.byteLength);
      }),
    );
    return true;
  }

  private async trackWrite(write: Promise<void>): Promise<void> {
    this.inFlightWrite = write;
    try {
      await write;
    } finally {
      this.inFlightWrite = null;
    }
  }

  /** A write that sent more than it was paced for pays the rest; less earns nothing back. */
  private chargeBeyondPaced(sentBytes: number, pacedBytes: number): void {
    if (sentBytes > pacedBytes) this.pacer?.charge(sentBytes - pacedBytes);
  }

  private tellFrameWritten(streamId: number): void {
    try {
      this.onFrameWritten?.(streamId);
    } catch {
      // A listener's failure is not a write failure: letting it reach the
      // pump would tear the whole connection down for it.
    }
  }

  private async pump(): Promise<void> {
    if (this.pumping || this.stopped || (this.paused && this.resend === null)) {
      return;
    }
    this.pumping = true;
    try {
      for (;;) {
        if (this.stopped) {
          return;
        }
        if (this.resend !== null) {
          if (!(await this.pumpResend(this.resend))) {
            return;
          }
          continue;
        }
        if (this.paused) {
          return;
        }
        this.paceResumeAtMs = null;
        const paced = this.next();
        if (paced === null) {
          this.armPaceResume();
          return;
        }
        const { streamId, chunked } = paced.frame;
        const progress = { written: false };
        const write = this.options.write(
          paced.frame,
          (sent) => {
            this.chargeBeyondPaced(sent, paced.pacedBytes);
          },
          () => {
            progress.written = true;
          },
        );
        // Nothing is left to wait for, so what the same call stack sends next
        // leaves in it too. A long message's chunks still take turns with the
        // work its sender has queued.
        if (progress.written && !chunked) {
          queueMicrotask(() => this.tellFrameWritten(streamId));
          continue;
        }
        await this.trackWrite(write);
        this.tellFrameWritten(streamId);
      }
    } catch (error) {
      try {
        this.options.onWriteError(error);
      } catch {
        // onWriteError must not throw; swallow to avoid an unhandled rejection.
      }
    } finally {
      this.pumping = false;
    }
  }
}

/**
 * Both peers count bulk frames after decryption and before reassembly.
 * Counting completed messages would deadlock transfers larger than the
 * sender's credit window.
 *
 * Granting more often can only unblock a sender, so fine grants need no
 * negotiation. Shrinking the send window requires peer agreement because
 * it must fit a full grant batch. Use {@link grantPaced} for peers that
 * size outstanding bulk from these more frequent grants.
 */
export class InboundCreditTracker {
  private consumed = 0;
  private batch = FINE_INBOUND_CREDIT_GRANT_BATCH;

  /** The handshake negotiated pacing (`negotiatesPacedCredits`). */
  grantPaced(): void {
    this.batch = PACED_INBOUND_CREDIT_GRANT_BATCH;
  }

  /** Records one consumed inbound bulk frame; returns credits to grant, or 0. */
  onBulkFrameConsumed(): number {
    this.consumed += 1;
    if (this.consumed >= this.batch) {
      const grant = this.consumed;
      this.consumed = 0;
      return grant;
    }
    return 0;
  }

  reset(): void {
    this.consumed = 0;
  }
}
