/**
 * Inbound timing for one chunked message on the client session.
 *
 * A per-chunk record (the histograms below) is allocated only once plaintext
 * reaches {@link INBOUND_TRANSFER_TRACE_MIN_BYTES}, or when the reassembly
 * watchdog reopens the stream. Before that, the only state is a fixed set of
 * counters — chunk count, byte totals, the first and last socket times, gap
 * maxima — so a message that stays under 4 MiB and is never reopened can be
 * dropped with no per-chunk record and no log line. Those counters are what
 * let a later stall verdict still report the last chunk's age. They are freed
 * with the reassembly entry.
 *
 * Measurement only. Nothing here decides a watchdog, credit, reassembly, or
 * reopen outcome.
 */

/** Plaintext accumulated size at which a chunked message keeps a per-chunk record. */
export const INBOUND_TRANSFER_TRACE_MIN_BYTES = 4 * 1024 * 1024;

/** Gap between consecutive socket callbacks counted as long. */
export const INBOUND_TRANSFER_GAP_5_MS = 5_000;

/** Gap between consecutive socket callbacks counted as a stall-sized gap. */
export const INBOUND_TRANSFER_GAP_20_MS = 20_000;

/** How an inbound chunked transfer's summary ended. */
export type InboundTransferVerdict =
  | "complete"
  | "reassembly-stalled"
  | "close"
  | "connection-drop";

const METHOD_NAME = /^[A-Za-z][A-Za-z0-9.-]{0,127}$/;
const UUID_TEXT =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HISTOGRAM_BUCKETS = 18;

export interface InboundChunkTiming {
  readonly streamId: number;
  readonly method: string;
  readonly socketAtMs: number;
  readonly wireBytes: number;
  readonly plaintextBytes: number;
  readonly waitMs: number;
  readonly decryptMs: number;
  readonly inflateMs: number;
}

/**
 * Fixed log histogram. Bucket 0 is 0 ms. Later buckets are ceilings
 * 1, 2, 4, … so a percentile is the bucket ceiling, while the exact maximum
 * is tracked beside it.
 */
class DurationHistogram {
  private readonly buckets = new Uint32Array(HISTOGRAM_BUCKETS);
  private count = 0;
  private maxMs = 0;

  add(ms: number): void {
    const value = ms > 0 ? ms : 0;
    this.count += 1;
    if (value > this.maxMs) this.maxMs = value;
    this.buckets[bucketIndex(value)] += 1;
  }

  percentile(percent: number): number {
    if (this.count === 0) return 0;
    const rank = Math.ceil((percent / 100) * this.count);
    let seen = 0;
    for (let index = 0; index < this.buckets.length; index += 1) {
      seen += this.buckets[index] ?? 0;
      if (seen >= rank) return bucketCeiling(index);
    }
    return this.maxMs;
  }

  exactMax(scalarMax: number): number {
    return scalarMax > this.maxMs ? scalarMax : this.maxMs;
  }
}

interface PhaseHistograms {
  readonly gaps: DurationHistogram;
  readonly wait: DurationHistogram;
  readonly decrypt: DurationHistogram;
  readonly inflate: DurationHistogram;
  readonly dispatch: DurationHistogram;
}

interface TransferTotals {
  streamId: number;
  method: string;
  readonly openedAt: number;
  replacement: boolean;
  /**
   * The per-chunk record. Null until the message reaches 4 MiB or the stream
   * is a stall replacement. Absent means this transfer has allocated none.
   */
  phases: PhaseHistograms | null;
  chunks: number;
  wireBytes: number;
  plaintextBytes: number;
  firstSocketAt: number;
  lastSocketAt: number;
  gapMax: number;
  gapOver5s: number;
  gapOver20s: number;
  waitMax: number;
  decryptMax: number;
  inflateMax: number;
  dispatchMax: number;
  creditGrants: number;
  creditMaxMs: number;
  creditTotalMs: number;
  subscribeQueuedAt: number;
  subscribeSentAt: number;
  /** Set while the completing message's consumer is still running. */
  completing: boolean;
  settled: boolean;
  verdict: InboundTransferVerdict;
  finishedAt: number;
}

interface PendingCredit {
  readonly streamId: number;
  readonly queuedAt: number;
  counted: boolean;
}

/**
 * Per-session inbound transfer timings. Freed when that stream's reassembly
 * entry is freed.
 */
export class InboundTransferTraces {
  private readonly traces = new Map<number, TransferTotals>();
  private readonly pendingCredits: PendingCredit[] = [];
  private readonly pendingCreditCount = new Map<number, number>();
  private readonly waitingForCredit = new Set<number>();
  private lastBulkAt: number | null = null;

  /** How many streams currently hold a per-chunk timing record. */
  perChunkRecordCount(): number {
    let count = 0;
    for (const trace of this.traces.values()) {
      if (trace.phases !== null) count += 1;
    }
    return count;
  }

  tracking(streamId: number): boolean {
    return this.traces.has(streamId);
  }

  noteBulk(socketAtMs: number): void {
    this.lastBulkAt = socketAtMs;
  }

  noteChunk(timing: InboundChunkTiming): void {
    const trace = this.ensure(
      timing.streamId,
      timing.method,
      timing.socketAtMs,
    );
    if (trace.method === "unknown" && timing.method !== "unknown") {
      trace.method = timing.method;
    }
    trace.chunks += 1;
    trace.wireBytes += timing.wireBytes;
    trace.plaintextBytes = timing.plaintextBytes;
    if (
      trace.phases === null &&
      trace.plaintextBytes >= INBOUND_TRANSFER_TRACE_MIN_BYTES
    ) {
      this.retain(trace);
    }
    if (trace.firstSocketAt === 0) trace.firstSocketAt = timing.socketAtMs;
    if (trace.lastSocketAt !== 0) {
      const gap = timing.socketAtMs - trace.lastSocketAt;
      const gapMs = gap > 0 ? gap : 0;
      if (gapMs > trace.gapMax) trace.gapMax = gapMs;
      if (gapMs > INBOUND_TRANSFER_GAP_5_MS) trace.gapOver5s += 1;
      if (gapMs > INBOUND_TRANSFER_GAP_20_MS) trace.gapOver20s += 1;
      trace.phases?.gaps.add(gapMs);
    }
    trace.lastSocketAt = timing.socketAtMs;
    trace.waitMax = larger(trace.waitMax, timing.waitMs);
    trace.decryptMax = larger(trace.decryptMax, timing.decryptMs);
    trace.inflateMax = larger(trace.inflateMax, timing.inflateMs);
    trace.phases?.wait.add(timing.waitMs);
    trace.phases?.decrypt.add(timing.decryptMs);
    trace.phases?.inflate.add(timing.inflateMs);
    this.countPendingGrants(timing.streamId);
  }

  noteDispatch(streamId: number, dispatchMs: number): void {
    const trace = this.traces.get(streamId);
    if (trace === undefined) return;
    trace.dispatchMax = larger(trace.dispatchMax, dispatchMs);
    trace.phases?.dispatch.add(dispatchMs);
  }

  /** The completing message is inside its consumer; a nested caller close is not a second ending. */
  markCompleting(streamId: number): void {
    const trace = this.traces.get(streamId);
    if (trace !== undefined) trace.completing = true;
  }

  callerCloseSuppressed(streamId: number): boolean {
    return this.traces.get(streamId)?.completing === true;
  }

  noteCreditQueued(streamId: number, queuedAt: number): void {
    const grant: PendingCredit = { streamId, queuedAt, counted: false };
    this.pendingCredits.push(grant);
    this.pendingCreditCount.set(
      streamId,
      (this.pendingCreditCount.get(streamId) ?? 0) + 1,
    );
    this.countGrant(grant);
  }

  /**
   * A queued credit grant reached `socket.send`. Returns its stream id so the
   * caller can emit a summary that was waiting on this send.
   */
  noteCreditSent(sentAt: number): number | null {
    const grant = this.pendingCredits.shift();
    if (grant === undefined) return null;
    const left = (this.pendingCreditCount.get(grant.streamId) ?? 1) - 1;
    if (left <= 0) this.pendingCreditCount.delete(grant.streamId);
    else this.pendingCreditCount.set(grant.streamId, left);
    const trace = this.traces.get(grant.streamId);
    if (trace !== undefined) {
      const duration = sentAt - grant.queuedAt;
      const ms = duration > 0 ? duration : 0;
      if (ms > trace.creditMaxMs) trace.creditMaxMs = ms;
      trace.creditTotalMs += ms;
    }
    return grant.streamId;
  }

  beginReplacement(streamId: number, method: string, at: number): void {
    const trace = this.ensure(streamId, method, at);
    trace.replacement = true;
    this.retain(trace);
  }

  noteSubscribeQueued(streamId: number, method: string, at: number): void {
    const trace = this.ensure(streamId, method, at);
    trace.replacement = true;
    this.retain(trace);
    if (trace.subscribeQueuedAt === 0) trace.subscribeQueuedAt = at;
  }

  noteSubscribeSent(streamId: number, at: number): void {
    const trace = this.traces.get(streamId);
    if (trace === undefined || !trace.replacement) return;
    if (trace.subscribeSentAt === 0) trace.subscribeSentAt = at;
  }

  /**
   * Ends the transfer. Returns the summary line when it should be logged now.
   * `null` when the transfer is not one we report, or when a credit grant
   * queued for it has not reached the socket yet ({@link takeReadyLine}).
   */
  finish(
    streamId: number,
    verdict: InboundTransferVerdict,
    now: number,
  ): string | null {
    const trace = this.traces.get(streamId);
    if (trace === undefined || trace.settled) return null;
    trace.settled = true;
    trace.verdict = verdict;
    trace.finishedAt = now;
    if (!reports(trace)) {
      this.drop(streamId);
      return null;
    }
    if ((this.pendingCreditCount.get(streamId) ?? 0) > 0) {
      this.waitingForCredit.add(streamId);
      return null;
    }
    return this.emit(streamId);
  }

  /** The summary for a transfer that was waiting on its credit send, if that send just happened. */
  takeReadyLine(streamId: number): string | null {
    if (!this.waitingForCredit.has(streamId)) return null;
    if ((this.pendingCreditCount.get(streamId) ?? 0) > 0) return null;
    this.waitingForCredit.delete(streamId);
    return this.emit(streamId);
  }

  /** Connection teardown: one line per transfer we were reporting, then drop the rest. */
  releaseAll(verdict: InboundTransferVerdict, now: number): string[] {
    const lines: string[] = [];
    for (const streamId of [...this.traces.keys()]) {
      const line = this.finish(streamId, verdict, now);
      if (line !== null) {
        lines.push(line);
        continue;
      }
      if (this.waitingForCredit.has(streamId)) {
        this.waitingForCredit.delete(streamId);
        const forced = this.emit(streamId);
        if (forced !== null) lines.push(forced);
      }
    }
    this.pendingCredits.length = 0;
    this.pendingCreditCount.clear();
    this.waitingForCredit.clear();
    this.traces.clear();
    return lines;
  }

  private ensure(streamId: number, method: string, at: number): TransferTotals {
    const existing = this.traces.get(streamId);
    if (existing !== undefined) return existing;
    const trace: TransferTotals = {
      streamId,
      method,
      openedAt: at,
      replacement: false,
      phases: null,
      chunks: 0,
      wireBytes: 0,
      plaintextBytes: 0,
      firstSocketAt: 0,
      lastSocketAt: 0,
      gapMax: 0,
      gapOver5s: 0,
      gapOver20s: 0,
      waitMax: 0,
      decryptMax: 0,
      inflateMax: 0,
      dispatchMax: 0,
      creditGrants: 0,
      creditMaxMs: 0,
      creditTotalMs: 0,
      subscribeQueuedAt: 0,
      subscribeSentAt: 0,
      completing: false,
      settled: false,
      verdict: "complete",
      finishedAt: 0,
    };
    this.traces.set(streamId, trace);
    return trace;
  }

  /** Allocates the per-chunk record. Later chunks fill it; earlier ones stay in the counters. */
  private retain(trace: TransferTotals): void {
    if (trace.phases !== null) return;
    trace.phases = {
      gaps: new DurationHistogram(),
      wait: new DurationHistogram(),
      decrypt: new DurationHistogram(),
      inflate: new DurationHistogram(),
      dispatch: new DurationHistogram(),
    };
  }

  private countPendingGrants(streamId: number): void {
    for (const grant of this.pendingCredits) {
      if (grant.streamId === streamId) this.countGrant(grant);
    }
  }

  private countGrant(grant: PendingCredit): void {
    if (grant.counted) return;
    const trace = this.traces.get(grant.streamId);
    if (trace === undefined) return;
    grant.counted = true;
    trace.creditGrants += 1;
  }

  private emit(streamId: number): string | null {
    const trace = this.traces.get(streamId);
    if (trace === undefined) return null;
    this.traces.delete(streamId);
    this.waitingForCredit.delete(streamId);
    if (!reports(trace)) return null;
    return formatLine(trace, this.lastBulkAt);
  }

  private drop(streamId: number): void {
    this.traces.delete(streamId);
    this.waitingForCredit.delete(streamId);
    // The grant stays in `pendingCredits` until its CREDIT frame is sent.
    // That queue is paired in order with the frames the scheduler still has;
    // removing one would time a later send against the wrong stream.
    this.pendingCreditCount.delete(streamId);
  }
}

function reports(trace: TransferTotals): boolean {
  return (
    trace.phases !== null ||
    trace.replacement ||
    trace.verdict === "reassembly-stalled"
  );
}

function larger(current: number, sample: number): number {
  const value = sample > 0 ? sample : 0;
  return value > current ? value : current;
}

function formatLine(trace: TransferTotals, lastBulkAt: number | null): string {
  const phases = trace.phases;
  // Completion, not the later credit send. Credit delay is creditMaxMs.
  const endedAt = trace.finishedAt;
  const totalMs =
    trace.firstSocketAt === 0 ? 0 : Math.max(0, endedAt - trace.firstSocketAt);
  const lastChunkAgeMs =
    trace.lastSocketAt === 0 ? 0 : Math.max(0, endedAt - trace.lastSocketAt);
  const bulkInFinal20s =
    lastBulkAt !== null && endedAt - lastBulkAt <= INBOUND_TRANSFER_GAP_20_MS
      ? 1
      : 0;
  const replacementNoFrame = trace.replacement && trace.chunks === 0 ? 1 : 0;
  const subscribeQueuedMs =
    trace.subscribeQueuedAt === 0
      ? -1
      : Math.max(0, trace.subscribeQueuedAt - trace.openedAt);
  const subscribeSentMs =
    trace.subscribeSentAt === 0
      ? -1
      : Math.max(0, trace.subscribeSentAt - trace.openedAt);
  const outcome = trace.verdict === "complete" ? "complete" : "abandoned";
  return (
    `[remote-session] inbound transfer stream=${safeMethod(trace.method)}#${trace.streamId} ` +
    `outcome=${outcome} ` +
    `chunks=${trace.chunks} wireBytes=${trace.wireBytes} plaintextBytes=${trace.plaintextBytes} ` +
    `totalMs=${totalMs} ` +
    `gapP50=${phases?.gaps.percentile(50) ?? 0} gapP95=${phases?.gaps.percentile(95) ?? 0} ` +
    `gapMax=${phases?.gaps.exactMax(trace.gapMax) ?? trace.gapMax} ` +
    `gapOver5s=${trace.gapOver5s} gapOver20s=${trace.gapOver20s} ` +
    `waitP50=${phases?.wait.percentile(50) ?? 0} waitP95=${phases?.wait.percentile(95) ?? 0} ` +
    `waitMax=${phases?.wait.exactMax(trace.waitMax) ?? trace.waitMax} ` +
    `decryptP50=${phases?.decrypt.percentile(50) ?? 0} decryptP95=${phases?.decrypt.percentile(95) ?? 0} ` +
    `decryptMax=${phases?.decrypt.exactMax(trace.decryptMax) ?? trace.decryptMax} ` +
    `inflateP50=${phases?.inflate.percentile(50) ?? 0} inflateP95=${phases?.inflate.percentile(95) ?? 0} ` +
    `inflateMax=${phases?.inflate.exactMax(trace.inflateMax) ?? trace.inflateMax} ` +
    `dispatchP50=${phases?.dispatch.percentile(50) ?? 0} dispatchP95=${phases?.dispatch.percentile(95) ?? 0} ` +
    `dispatchMax=${phases?.dispatch.exactMax(trace.dispatchMax) ?? trace.dispatchMax} ` +
    `creditGrants=${trace.creditGrants} creditMaxMs=${trace.creditMaxMs} ` +
    `creditTotalMs=${trace.creditTotalMs} ` +
    `verdict=${trace.verdict} lastChunkAgeMs=${lastChunkAgeMs} ` +
    `bulkInFinal20s=${bulkInFinal20s} replacementNoFrame=${replacementNoFrame} ` +
    `subscribeQueuedMs=${subscribeQueuedMs} subscribeSentMs=${subscribeSentMs}`
  );
}

function safeMethod(method: string): string {
  if (
    !METHOD_NAME.test(method) ||
    UUID_TEXT.test(method) ||
    method.includes("@")
  ) {
    return "unknown";
  }
  return method;
}

function bucketIndex(ms: number): number {
  if (ms <= 0) return 0;
  if (ms <= 1) return 1;
  const power = Math.ceil(Math.log2(ms));
  const index = power + 1;
  return index >= HISTOGRAM_BUCKETS ? HISTOGRAM_BUCKETS - 1 : index;
}

function bucketCeiling(index: number): number {
  if (index <= 0) return 0;
  if (index === 1) return 1;
  return 2 ** (index - 1);
}
