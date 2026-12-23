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
  /** Grants counted on this message that have not reached the socket. */
  unsentCreditGrants: number;
  creditMaxMs: number;
  creditTotalMs: number;
  subscribeQueuedAt: number;
  subscribeSentAt: number;
  /** Set while the completing message's consumer is still running. */
  completing: boolean;
  settled: boolean;
  /** The summary string was already built. Later credit sends do not rewrite it. */
  lineEmitted: boolean;
  verdict: InboundTransferVerdict;
  finishedAt: number;
  /** The session's last bulk frame as of `finishedAt`. Later traffic does not move it. */
  lastBulkAtFinish: number | null;
}

interface PendingCredit {
  readonly streamId: number;
  readonly queuedAt: number;
  counted: boolean;
  /** The message that earned this grant. A later message on the stream does not take its send. */
  owner: TransferTotals | null;
}

/**
 * Per-session inbound transfer timings. Freed when that stream's reassembly
 * entry is freed.
 */
export class InboundTransferTraces {
  /** The in-flight message on each stream. A settled message is not stored here. */
  private readonly traces = new Map<number, TransferTotals>();
  /**
   * One settled message per stream whose credit grant has not reached the
   * socket. It is not in {@link traces}, so the next message starts fresh.
   * A second settle on that stream emits the one already waiting, then
   * takes this slot.
   */
  private readonly waiting = new Map<number, TransferTotals>();
  /**
   * Credit grants in scheduler order. A grant stays until its CREDIT frame
   * is sent or the connection tears down. Removing one would time a later
   * send against the wrong stream.
   */
  private readonly pendingCredits: PendingCredit[] = [];
  /** Set when a waiting message's own grants have all been sent. */
  private creditReady: TransferTotals | null = null;
  private lastBulkAt: number | null = null;

  /** How many streams currently hold a per-chunk timing record. */
  perChunkRecordCount(): number {
    let count = 0;
    for (const trace of this.traces.values()) {
      if (trace.phases !== null && !trace.lineEmitted) count += 1;
    }
    for (const trace of this.waiting.values()) {
      if (trace.phases !== null && !trace.lineEmitted) count += 1;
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
    // The live message only. A settled one waiting on credit is not this close.
    return this.traces.get(streamId)?.completing === true;
  }

  noteCreditQueued(streamId: number, queuedAt: number): void {
    const grant: PendingCredit = {
      streamId,
      queuedAt,
      counted: false,
      owner: null,
    };
    this.pendingCredits.push(grant);
    this.countGrant(grant);
  }

  /**
   * A queued credit grant reached `socket.send`. Returns its stream id so the
   * caller can emit a summary that was waiting on this send.
   */
  noteCreditSent(sentAt: number): number | null {
    const grant = this.pendingCredits.shift();
    if (grant === undefined) return null;
    const trace = grant.owner;
    if (trace !== null) {
      const duration = sentAt - grant.queuedAt;
      const ms = duration > 0 ? duration : 0;
      if (ms > trace.creditMaxMs) trace.creditMaxMs = ms;
      trace.creditTotalMs += ms;
      if (trace.unsentCreditGrants > 0) trace.unsentCreditGrants -= 1;
      if (
        trace.unsentCreditGrants === 0 &&
        trace.settled &&
        !trace.lineEmitted &&
        reports(trace)
      ) {
        this.creditReady = trace;
      }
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
    trace.lastBulkAtFinish = this.lastBulkAt;
    this.traces.delete(streamId);
    if (!reports(trace)) {
      // Close frees the live message and the one already waiting on credit.
      if (verdict === "close") return this.emitWaiting(streamId);
      return null;
    }
    // One settled message per stream waits on credit. A second settle emits
    // the one already waiting, then takes its slot.
    if (trace.unsentCreditGrants > 0) return this.parkWaiting(trace);
    return this.emitTrace(trace);
  }

  /** The summary for a transfer whose own credit grants were just sent. */
  takeReadyLine(streamId: number): string | null {
    const ready = this.creditReady;
    this.creditReady = null;
    if (ready === null || ready.streamId !== streamId) return null;
    return this.emitTrace(ready);
  }

  /** Connection teardown: one line per transfer we were reporting, then drop the rest. */
  releaseAll(verdict: InboundTransferVerdict, now: number): string[] {
    const lines: string[] = [];
    for (const streamId of [...this.traces.keys()]) {
      const line = this.finish(streamId, verdict, now);
      if (line !== null) lines.push(line);
    }
    for (const trace of [...this.waiting.values()]) {
      const line = this.emitTrace(trace);
      if (line !== null) lines.push(line);
    }
    const ready = this.creditReady;
    this.creditReady = null;
    if (ready !== null) {
      const line = this.emitTrace(ready);
      if (line !== null) lines.push(line);
    }
    this.pendingCredits.length = 0;
    this.waiting.clear();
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
      unsentCreditGrants: 0,
      creditMaxMs: 0,
      creditTotalMs: 0,
      subscribeQueuedAt: 0,
      subscribeSentAt: 0,
      completing: false,
      settled: false,
      lineEmitted: false,
      verdict: "complete",
      finishedAt: 0,
      lastBulkAtFinish: null,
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
    if (trace === undefined || trace.settled || trace.lineEmitted) return;
    grant.counted = true;
    grant.owner = trace;
    trace.creditGrants += 1;
    trace.unsentCreditGrants += 1;
  }

  /**
   * Keeps `trace` as the one settled message waiting on credit for its
   * stream. The message already in that slot is emitted now.
   */
  private parkWaiting(trace: TransferTotals): string | null {
    const displaced = this.emitWaiting(trace.streamId);
    this.waiting.set(trace.streamId, trace);
    return displaced;
  }

  private emitWaiting(streamId: number): string | null {
    const waiting = this.waiting.get(streamId);
    if (waiting === undefined) return null;
    return this.emitTrace(waiting);
  }

  private emitTrace(trace: TransferTotals): string | null {
    if (trace.lineEmitted) return null;
    trace.lineEmitted = true;
    if (this.waiting.get(trace.streamId) === trace) {
      this.waiting.delete(trace.streamId);
    }
    if (this.creditReady === trace) this.creditReady = null;
    if (!reports(trace)) return null;
    return formatLine(trace);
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

function formatLine(trace: TransferTotals): string {
  const phases = trace.phases;
  // Completion, not the later credit send. Credit delay is creditMaxMs.
  const endedAt = trace.finishedAt;
  const totalMs =
    trace.firstSocketAt === 0 ? 0 : Math.max(0, endedAt - trace.firstSocketAt);
  const lastChunkAgeMs =
    trace.lastSocketAt === 0 ? 0 : Math.max(0, endedAt - trace.lastSocketAt);
  const lastBulkAt = trace.lastBulkAtFinish;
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
