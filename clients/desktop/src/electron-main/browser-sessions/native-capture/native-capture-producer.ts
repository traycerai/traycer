import type {
  BrowserScreencastMetadata,
  NativeCaptureParams,
} from "@traycer/protocol/host/browser/contracts";
import {
  NATIVE_CAPTURE_HEARTBEAT_INTERVAL_MS,
  NATIVE_CAPTURE_MAX_FRAMES_IN_FLIGHT,
} from "@traycer/protocol/host/browser/native-capture";
import type { BrowserViewportGeometry } from "@traycer/protocol/host/browser/viewport";
import { log } from "../../app/logger";
import type {
  NativeCaptureDrawState,
  NativeCaptureFailure,
  NativeCaptureSource,
  NativeCaptureSourceFrame,
} from "../../browser-view/capture/native-capture-source";

export interface NativeCaptureFrameHeader {
  readonly captureGeneration: number;
  readonly sequence: number;
  readonly metadata: BrowserScreencastMetadata;
  readonly logicalViewport: BrowserViewportGeometry;
  readonly navigationGeneration: number;
  readonly viewGeneration: number;
}

export interface NativeCaptureDrawStateReport {
  readonly captureGeneration: number;
  readonly state: NativeCaptureDrawState;
  readonly lastSequence: number | null;
}

/** The generation's capture stream, as the producer writes to it. */
export interface NativeCaptureOutput {
  readonly sendFrame: (
    header: NativeCaptureFrameHeader,
    jpeg: Uint8Array,
  ) => void;
  readonly sendDrawState: (report: NativeCaptureDrawStateReport) => void;
}

export interface NativeCaptureProducerOptions {
  readonly captureGeneration: number;
  readonly params: NativeCaptureParams;
  readonly maxFrameBytes: number;
  readonly source: NativeCaptureSource;
  readonly output: NativeCaptureOutput;
  readonly onFailed: (reason: NativeCaptureFailure) => void;
  readonly now: () => number;
}

/**
 * One capture generation of one native binding: the source's frames go out in
 * sequence from 0, at most {@link NATIVE_CAPTURE_MAX_FRAMES_IN_FLIGHT} ahead
 * of the host's acks, never faster than `maxFramesPerSecond`. Past either
 * bound only the newest frame waits, so a stalled ack costs one frame of
 * memory and the next frame sent is the current picture, never an old one.
 *
 * After `stop` nothing more is written: a source frame, an ack, a timer or a
 * failure that arrives late is dropped here, which is what lets the
 * coordinator fence a generation by dropping its producer.
 */
export class NativeCaptureProducer {
  private readonly options: NativeCaptureProducerOptions;
  private params: NativeCaptureParams;
  private stopped = false;
  private started = false;
  private nextSequence = 0;
  /** Highest sequence the host acked; acks come in send order. */
  private ackedThrough = -1;
  private pending: NativeCaptureSourceFrame | null = null;
  private lastSentAt: number | null = null;
  private rateTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private sentSinceHeartbeat = false;
  private drawState: NativeCaptureDrawState = "drawing";
  private readonly startedAt: number;
  private droppedFrames = 0;
  private oversizedFrames = 0;
  private blockedEdges = 0;

  constructor(options: NativeCaptureProducerOptions) {
    this.options = options;
    this.params = options.params;
    this.startedAt = options.now();
  }

  get captureGeneration(): number {
    return this.options.captureGeneration;
  }

  start(): void {
    if (this.started || this.stopped) return;
    this.started = true;
    this.reportDrawState();
    this.armHeartbeat();
    try {
      this.options.source.start(this.params, {
        frame: (frame) => this.acceptFrame(frame),
        drawState: (state) => this.changeDrawState(state),
        failed: (reason) => this.fail(reason),
      });
    } catch (error) {
      log.warn("[native-capture] source failed to start", {
        captureGeneration: this.options.captureGeneration,
        error: error instanceof Error ? error.name : "unknown",
      });
      this.fail("source_unavailable");
    }
  }

  configure(params: NativeCaptureParams): void {
    if (this.stopped) return;
    this.params = params;
    this.options.source.configure(params);
    // A lower ceiling may move the next send later; a higher one earlier,
    // which a wait armed at the old one would hold back.
    if (this.rateTimer !== null) clearTimeout(this.rateTimer);
    this.rateTimer = null;
    this.flushPending();
  }

  handleAck(sequence: number): void {
    if (this.stopped) return;
    // A frame not yet sent, or one already acked, names nothing in flight.
    if (sequence >= this.nextSequence || sequence <= this.ackedThrough) return;
    this.ackedThrough = sequence;
    this.flushPending();
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.pending = null;
    this.clearTimers();
    this.options.source.stop();
    log.info("[native-capture] generation ended", {
      captureGeneration: this.options.captureGeneration,
      framesSent: this.nextSequence,
      framesDropped: this.droppedFrames,
      framesOversized: this.oversizedFrames,
      blockedEdges: this.blockedEdges,
      durationMs: this.options.now() - this.startedAt,
    });
  }

  private fail(reason: NativeCaptureFailure): void {
    if (this.stopped) return;
    this.stop();
    this.options.onFailed(reason);
  }

  private acceptFrame(frame: NativeCaptureSourceFrame): void {
    if (this.stopped) return;
    if (frame.jpeg.byteLength > this.options.maxFrameBytes) {
      this.oversizedFrames += 1;
      return;
    }
    // The host reads the next frame as the page drawing again.
    if (this.drawState === "blocked") {
      this.droppedFrames += 1;
      return;
    }
    if (this.pending !== null) this.droppedFrames += 1;
    this.pending = frame;
    this.flushPending();
  }

  private flushPending(): void {
    if (this.stopped || this.pending === null) return;
    const inFlight = this.nextSequence - 1 - this.ackedThrough;
    if (inFlight >= NATIVE_CAPTURE_MAX_FRAMES_IN_FLIGHT) return;
    const wait = this.rateWaitMs();
    if (wait > 0) {
      if (this.rateTimer === null) {
        this.rateTimer = setTimeout(() => {
          this.rateTimer = null;
          this.flushPending();
        }, wait);
      }
      return;
    }
    const frame = this.pending;
    this.pending = null;
    const sequence = this.nextSequence;
    this.nextSequence += 1;
    if (sequence === 0) {
      log.info("[native-capture] first frame", {
        captureGeneration: this.options.captureGeneration,
        afterMs: this.options.now() - this.startedAt,
      });
    }
    this.lastSentAt = this.options.now();
    this.sentSinceHeartbeat = true;
    this.options.output.sendFrame(
      {
        captureGeneration: this.options.captureGeneration,
        sequence,
        metadata: frame.metadata,
        logicalViewport: frame.logicalViewport,
        navigationGeneration: frame.navigationGeneration,
        viewGeneration: frame.viewGeneration,
      },
      frame.jpeg,
    );
  }

  private rateWaitMs(): number {
    if (this.lastSentAt === null) return 0;
    const minIntervalMs = 1_000 / Math.max(1, this.params.maxFramesPerSecond);
    return Math.max(0, this.lastSentAt + minIntervalMs - this.options.now());
  }

  private changeDrawState(state: NativeCaptureDrawState): void {
    if (this.stopped || state === this.drawState) return;
    this.drawState = state;
    if (state === "blocked") {
      this.blockedEdges += 1;
      // A picture from before the block, which an ack would otherwise send
      // after the blocked report, where it reads as drawing again.
      if (this.pending !== null) {
        this.pending = null;
        this.droppedFrames += 1;
      }
      log.info("[native-capture] drawing blocked", {
        captureGeneration: this.options.captureGeneration,
      });
    }
    this.reportDrawState();
    this.armHeartbeat();
  }

  private reportDrawState(): void {
    this.options.output.sendDrawState({
      captureGeneration: this.options.captureGeneration,
      state: this.drawState,
      lastSequence: this.nextSequence === 0 ? null : this.nextSequence - 1,
    });
  }

  /** Every interval with no frame sent repeats the draw state. */
  private armHeartbeat(): void {
    if (this.heartbeatTimer !== null) clearTimeout(this.heartbeatTimer);
    this.sentSinceHeartbeat = false;
    this.heartbeatTimer = setTimeout(() => {
      this.heartbeatTimer = null;
      if (this.stopped) return;
      if (!this.sentSinceHeartbeat) this.reportDrawState();
      this.armHeartbeat();
    }, NATIVE_CAPTURE_HEARTBEAT_INTERVAL_MS);
  }

  private clearTimers(): void {
    if (this.rateTimer !== null) clearTimeout(this.rateTimer);
    this.rateTimer = null;
    if (this.heartbeatTimer !== null) clearTimeout(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }
}
