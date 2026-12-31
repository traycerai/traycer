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
 * Priority scheduler with per-session bulk credits (Architecture §3, audit C2).
 *
 * The unit of queued work is a LOGICAL MESSAGE (`OutboundChunkSource`), not a
 * frame: frames materialize one at a time as the pump pulls, drawing their
 * per-stream `seq` at pull time. Two queues:
 *   - INTERACTIVE (high): keystrokes, live output, unary/control frames. Never
 *     credit-gated — it must not stall on a slow peer. Always drained first.
 *   - BULK (low): large transfers (a >1 MiB body rides BULK regardless of its
 *     stream's class — the chunk source applies that override). Credit-gated,
 *     one frame at a time; between every frame the interactive queue is
 *     re-checked, so a keystroke preempts the next bulk chunk.
 *
 * Ordering: per-stream FIFO holds ACROSS the two queues — an item is skipped
 * while an earlier-enqueued message for the same stream is still queued in
 * the other queue — because interleaving a frame into another message's chunk
 * sequence on the same stream is reassembler corruption on the peer.
 *
 * Relay and pool pacing: EVERY frame — chunked or single — is metered by a `ChunkPacer`
 * kept safely under the relay's per-session rate caps, because the relay
 * counts raw frames with no class distinction and kills a session over
 * budget: an ungated single-frame burst would trade a few ms of latency for
 * losing the whole session. The pacer is clock-fed, so a pace-blocked
 * interactive frame waits on the bucket refill (ms-scale), never on the
 * peer. When only paced work remains, the pump re-arms at the next refill.
 * A local socket has no relay limit and uses no pacer.
 *
 * Writes are serialized (one in flight at a time) so per-stream FIFO survives
 * the async encode+encrypt.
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
   * Invoked after each frame's write settles, with that frame's stream id.
   * Assigned after construction by the owning session (the same shape as
   * `OutboundChunkSource.onDrained`); `null` when nobody is watching.
   *
   * It runs BETWEEN pump iterations - after `write` resolved and before the
   * next `next()` - or, for a frame written inside {@link enqueue}, once that
   * call has returned. Never inside a queue scan, so a listener that enqueues
   * (a tunnel releasing the bytes it held back) appends to a queue nobody is
   * iterating, and never inside a sender's own call, which it would re-enter.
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

  /** Replenishes bulk credits granted by the peer and resumes the pump. */
  grantCredits(credits: number): void {
    if (credits <= 0) {
      return;
    }
    this.bulkCredits += credits;
    this.bulkWindow?.noteGranted(credits);
    void this.pump();
  }

  /**
   * Replaces the unspent send window once the peer's `openAck` proved it
   * grants credits finely (`SESSION_CAPABILITY_FINE_CREDITS`).
   *
   * Assignment rather than `Math.min`, and the direction is the point: a
   * window that ends up LARGER than intended only weakens pacing, while one
   * that ends up smaller than the peer's grant batch deadlocks the first
   * transfer outright. In practice neither happens — no bulk frame can be
   * pulled before the session is ready, so the window is still untouched when
   * this runs — but if that ever stops being true, this fails toward the
   * recoverable side.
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
   * Stops draining WITHOUT dropping what is queued, for the window where the
   * relay leg has no host behind it, or a resume exchange owns the wire.
   * Frames enqueued while paused are held rather than handed to a relay with
   * nobody to deliver them to, and a half-sent chunk source stays where it is.
   * A resend in progress ends here too: the ledger still holds its frames, and
   * the next exchange recomputes the gap.
   *
   * WHAT ENDS THE PAUSE DEPENDS ON WHETHER THE SESSION NEGOTIATED RESUME. With
   * it, the session keeps its Noise channel and {@link resumeAfterResend} ends
   * the pause. Without it, `host_attached` is proof the responder is gone:
   * `onHostAttached` rebuilds through `rebuildForAttachedHost`, whose
   * teardown calls {@link stop}, and the held frames are dropped for the
   * higher layer to re-drive after the handshake, the contract {@link stop}
   * states. Before
   * the leg's attach is acknowledged there is no responder to lose, and a
   * `host_attached` ends the pause with {@link resume}.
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
   * Resends a resume gap, then ends the pause and calls `onDrained`.
   *
   * The gap goes ahead of both queues, so a frame queued during the outage
   * cannot overtake it, and `write` is the serialized seal-and-send without
   * the ledger append. Each frame spends pacing budget, because the relay
   * kills a session over its frame rate whatever the frames are, and no bulk
   * credit for a counted frame. REQUEST and SUBSCRIBE pay at commitment.
   * An established stream has already paid at pull, even for a held send.
   *
   * `onDrained` runs once the last resent frame's write has settled, before
   * anything queued goes out, and never for a resend that {@link pause} or
   * {@link stop} ended. An empty gap drains synchronously unless a pump is
   * already running.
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
   * Remaining body bytes this stream has queued or mid-transfer - the client
   * twin of the host scheduler's `queuedBytesForStream`. A pure read.
   *
   * A scan rather than tracked accounting, deliberately. Its one caller is a
   * tunnel endpoint, which bounds what it queues here by FRAME COUNT as well
   * as bytes: at most `TUNNEL_STREAM_WINDOW_FRAMES` data frames plus three
   * control frames (one coalesced credit, one end, one finished) per stream,
   * whatever the slice size. So the scan costs O(tunnels x 35) entries, not
   * O(bytes), and that holds only because the caller counts frames - a
   * byte-only bound would let one-byte writes queue tens of thousands of
   * entries and make this quadratic. A running total would be a second copy
   * of the truth for `dropStreamOutbound` and `stop` to keep in step.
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
 * Tracks inbound bulk frames consumed and tells the caller when to grant a
 * fresh batch of credits back to the peer (so the peer's send window reopens).
 * Counted at FRAME receipt (post-decrypt, pre-reassembly) on BOTH peers:
 * credits meter transport frames in flight, so reassembly state is irrelevant
 * to them — a per-completed-message count deadlocks any transfer longer than
 * the initial credit window.
 *
 * The batch is `FINE_INBOUND_CREDIT_GRANT_BATCH` with no negotiation, because
 * granting more often is the one direction of the credit change that cannot
 * hurt: extra grants can only un-stall a sender, never stall one. It is the
 * SEND window that must not shrink without the peer's consent. The old "coarse
 * on purpose, credit returns must not become chatter" rationale does not
 * survive the arithmetic: at 32 frames a 34 MB transfer costs ~17 extra
 * sub-100-byte control frames, against a per-session budget of 500 frames per
 * second.
 *
 * A peer that sizes its bulk from these grants (`BulkSendWindow`) is granted
 * every `PACED_INBOUND_CREDIT_GRANT_BATCH` instead; see {@link grantPaced}.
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
