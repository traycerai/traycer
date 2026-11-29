import type {
  BrowserScreencastMetadata,
  NativeCaptureParams,
} from "@traycer/protocol/host/browser/contracts";
import { describeLogError, log } from "../../app/logger";
import type { BrowserViewDebugger } from "../browser-view-port";
import type { BrowserDebugLease } from "../debug/browser-debug-session";
import { isRecord } from "../guards";
import type {
  NativeCaptureDrawState,
  NativeCaptureSource,
  NativeCaptureSourceSink,
} from "./native-capture-source";

/** Whether the machine can draw at all right now (screen lock, suspend). */
export interface NativeCaptureDrawSignal {
  readonly current: () => NativeCaptureDrawState;
  readonly subscribe: (listener: () => void) => () => void;
}

/** How long a return to drawing waits for a frame newer than the block. */
export const RECOVERY_FENCE_MS = 1_000;

/**
 * How far the wall clock must disagree with a frame's stamp before it counts
 * as having stepped. Far wider than the gap between Chromium's sub-millisecond
 * stamps and `Date.now()`'s whole milliseconds, far narrower than a step a
 * suspend or a time sync makes.
 */
export const CLOCK_STEP_TOLERANCE_SECONDS = 1;

export interface CdpScreencastSourceDeps {
  readonly debugger: () => BrowserViewDebugger | null;
  /**
   * A lease on the attachment alone: the screencast needs no CDP domain, so
   * the page gets no `Runtime.enable` (which a page can detect) for being
   * watched.
   */
  readonly acquireDebugger: () => BrowserDebugLease;
  /**
   * Holds the guest drawn and its background throttling off: a parked guest
   * draws nothing, and a throttled one stops when its window is minimized.
   */
  readonly holdDrawn: () => { release(): void };
  readonly drawSignal: NativeCaptureDrawSignal;
  /** Device pixels per CSS pixel the guest renders at. */
  readonly devicePixelRatio: () => number;
  /**
   * The guest's page zoom. Chromium reports a frame's size in compositor
   * DIPs, which a page zoom scales away from the CSS viewport the page lays
   * out in, and the host matches the CSS viewport.
   */
  readonly pageZoom: () => number;
  /**
   * True when the guest's dialogs are NOT relayed to the host (the relay's
   * guard refused this Electron). A dialog open then is the desktop's alone,
   * and the capture reads `blocked` while it is up, so the host refuses remote
   * input instead of typing into a page frozen behind a box it cannot see.
   */
  readonly dialogsUnrelayed: () => boolean;
}

/**
 * Frames from `Page.startScreencast` on the guest's own debugger. Chromium
 * sends a frame only when the guest paints, so an idle page sends nothing
 * (the producer's heartbeat says it is still drawing), and starting the
 * screencast always sends the current picture once - which is how a
 * `configure` and a return from `blocked` produce the fresh frame the host
 * re-admits input on.
 *
 * Every frame Chromium captures is asked for (no `everyNthFrame`): it skips
 * by a counter that a start resets, so subsampling can drop that one
 * guaranteed picture, and the producer enforces the host's rate anyway.
 * The host reads the next frame as the page drawing again and as the layout
 * it asked for, so no frame older than what it already has may follow:
 *
 * - The screencast runs only while drawing: a block stops it, a return to
 *   drawing starts it afresh, and a frame that arrives while it is stopped
 *   is dropped.
 * - Frames go out in capture order. Chromium stamps a frame when the
 *   capturer hands it over, before its encode, and encodes run in parallel
 *   and can finish out of order - or, paused by a suspend, after the wake. A
 *   frame stamped before the newest one sent, or before the last block or
 *   zoom change began, is dropped (the floor).
 * - A page zoom changes the CSS viewport without changing the frame's size
 *   in DIPs, so a frame drawn at the old zoom would read as the new layout.
 *   The first frame at a new zoom raises the floor to that moment and
 *   restarts the screencast instead of going out.
 * - After a return or a zoom change, an unstamped frame cannot show it is
 *   new and is dropped until a stamped one goes out. If none does within
 *   {@link RECOVERY_FENCE_MS}, the screencast restarts.
 * - A wall clock stepped back past the floor would hold every frame under
 *   it. A frame under the floor while the clock itself reads well below the
 *   floor shows the step: the frame is not sent (its pixels may be from
 *   either side of the step), the floor moves to now and the screencast
 *   restarts. A frame stamped well ahead of the clock can only be from
 *   before a step back, and is never sent. A smaller step back drops the
 *   frames under the floor without a restart, so one restart is scheduled
 *   for when the clock passes the floor. Until then no frame is sent: one
 *   at or above the floor was stamped before the step back.
 */
export class CdpScreencastSource implements NativeCaptureSource {
  private readonly deps: CdpScreencastSourceDeps;
  private params: NativeCaptureParams | null = null;
  private sink: NativeCaptureSourceSink | null = null;
  private lease: BrowserDebugLease | null = null;
  private drawn: { release(): void } | null = null;
  private attached: BrowserViewDebugger | null = null;
  private unsubscribeDraw: (() => void) | null = null;
  private drawState: NativeCaptureDrawState = "drawing";
  private unrelayedDialogOpen = false;
  /** From sending `Page.startScreencast` until sending its stop. */
  private screencasting = false;
  /** Seconds since the epoch: a frame stamped earlier is not sent. */
  private floorSeconds: number | null = null;
  /** After a return or a zoom change, until a stamped frame goes out. */
  private recovery: NodeJS.Timeout | null = null;
  /**
   * A frame was dropped under the floor while the clock itself read behind
   * the floor (a step back within the tolerance): a restart once the clock
   * passes the floor, since an idle page may not paint again by itself.
   * While it is pending, every frame is dropped.
   */
  private catchUp: NodeJS.Timeout | null = null;
  private lastZoom: number | null = null;
  private stopped = false;
  private readonly onMessage = (...args: unknown[]): void => {
    this.handleMessage(args);
  };
  private readonly onDetach = (): void => {
    // A destroyed guest takes its debugger with it; that is not a failure
    // worth another attempt.
    this.sink?.failed(
      this.deps.debugger() === null ? "guest_gone" : "capture_failed",
    );
  };

  constructor(deps: CdpScreencastSourceDeps) {
    this.deps = deps;
  }

  start(params: NativeCaptureParams, sink: NativeCaptureSourceSink): void {
    if (this.stopped || this.sink !== null) return;
    this.params = params;
    this.sink = sink;
    this.drawn = this.deps.holdDrawn();
    this.drawState = this.currentDrawState();
    if (this.drawState === "blocked") sink.drawState("blocked");
    this.unsubscribeDraw = this.deps.drawSignal.subscribe(() => {
      this.handleDrawSignal();
    });
    const lease = this.deps.acquireDebugger();
    this.lease = lease;
    void lease
      .ready()
      .then(() => {
        if (this.stopped) return;
        const browserDebugger = this.deps.debugger();
        if (browserDebugger === null || !browserDebugger.isAttached()) {
          sink.failed("guest_gone");
          return;
        }
        this.attached = browserDebugger;
        browserDebugger.on("message", this.onMessage);
        browserDebugger.on("detach", this.onDetach);
        // The dialog events need the Page domain; the screencast does not.
        if (this.deps.dialogsUnrelayed()) {
          void browserDebugger
            .sendCommand("Page.enable", {}, undefined)
            .catch(() => undefined);
        }
        this.startScreencast();
      })
      .catch((error: unknown) => {
        if (this.stopped) return;
        log.warn("[native-capture] debugger lease failed", {
          error: describeLogError(error),
        });
        sink.failed("source_unavailable");
      });
  }

  configure(params: NativeCaptureParams): void {
    if (this.stopped) return;
    this.params = params;
    this.restartScreencast();
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.endRecovery();
    this.cancelCatchUp();
    this.unsubscribeDraw?.();
    this.unsubscribeDraw = null;
    const browserDebugger = this.attached;
    this.attached = null;
    if (browserDebugger !== null) {
      browserDebugger.off("message", this.onMessage);
      browserDebugger.off("detach", this.onDetach);
      if (browserDebugger.isAttached()) {
        void browserDebugger
          .sendCommand("Page.stopScreencast", {}, undefined)
          .catch(() => undefined);
      }
    }
    this.lease?.release();
    this.lease = null;
    this.drawn?.release();
    this.drawn = null;
    this.sink = null;
  }

  private currentDrawState(): NativeCaptureDrawState {
    return this.deps.drawSignal.current() === "blocked" ||
      this.unrelayedDialogOpen
      ? "blocked"
      : "drawing";
  }

  private handleDrawSignal(): void {
    if (this.stopped) return;
    const next = this.currentDrawState();
    if (next === this.drawState) return;
    this.drawState = next;
    this.sink?.drawState(next);
    if (next === "blocked") {
      this.raiseFloor(Date.now() / 1_000);
      this.endRecovery();
      this.cancelCatchUp();
      this.stopScreencast();
      return;
    }
    // Drawing again: the picture may have changed while nothing could be
    // read, and starting sends it even for an idle page.
    this.beginRecovery();
    this.startScreencast();
  }

  private currentZoom(): number {
    const zoom = this.deps.pageZoom();
    return Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  }

  private raiseFloor(seconds: number): void {
    this.floorSeconds =
      this.floorSeconds === null
        ? seconds
        : Math.max(this.floorSeconds, seconds);
  }

  private beginRecovery(): void {
    this.endRecovery();
    this.recovery = setTimeout(() => {
      this.recovery = null;
      this.restartScreencast();
    }, RECOVERY_FENCE_MS);
  }

  private endRecovery(): void {
    if (this.recovery !== null) clearTimeout(this.recovery);
    this.recovery = null;
  }

  private scheduleCatchUp(behindSeconds: number): void {
    if (this.catchUp !== null) return;
    this.catchUp = setTimeout(
      () => {
        this.catchUp = null;
        this.restartScreencast();
      },
      Math.ceil(behindSeconds * 1_000) + 1,
    );
  }

  private cancelCatchUp(): void {
    if (this.catchUp !== null) clearTimeout(this.catchUp);
    this.catchUp = null;
  }

  private restartScreencast(): void {
    if (this.drawState === "blocked") return;
    const stopped = this.stopScreencast();
    void stopped.then(() => {
      if (!this.stopped && this.drawState === "drawing") {
        this.startScreencast();
      }
    });
  }

  private stopScreencast(): Promise<unknown> {
    const browserDebugger = this.attached;
    this.screencasting = false;
    if (browserDebugger === null || !browserDebugger.isAttached()) {
      return Promise.resolve();
    }
    return browserDebugger
      .sendCommand("Page.stopScreencast", {}, undefined)
      .catch(() => undefined);
  }

  private startScreencast(): void {
    const browserDebugger = this.attached;
    const params = this.params;
    if (
      browserDebugger === null ||
      params === null ||
      this.stopped ||
      this.drawState === "blocked" ||
      this.screencasting
    ) {
      return;
    }
    this.screencasting = true;
    // The zoom the first frame is checked against: one that changes before
    // that frame arrives is a layout change like any other.
    this.lastZoom ??= this.currentZoom();
    void browserDebugger
      .sendCommand(
        "Page.startScreencast",
        {
          format: "jpeg",
          quality: params.quality,
          maxWidth: params.maxWidth,
          maxHeight: params.maxHeight,
          everyNthFrame: 1,
        },
        undefined,
      )
      .catch((error: unknown) => {
        if (this.stopped) return;
        log.warn("[native-capture] screencast start failed", {
          error: describeLogError(error),
        });
        this.sink?.failed("capture_failed");
      });
  }

  private handleMessage(args: readonly unknown[]): void {
    // (event, method, params, sessionId): only the guest's own page, never
    // an out-of-process iframe's session.
    if (this.stopped || args[3] !== undefined) return;
    const method = args[1];
    if (
      method === "Page.javascriptDialogOpening" ||
      method === "Page.javascriptDialogClosed"
    ) {
      if (!this.deps.dialogsUnrelayed()) return;
      this.unrelayedDialogOpen = method === "Page.javascriptDialogOpening";
      this.handleDrawSignal();
      return;
    }
    if (method !== "Page.screencastFrame") return;
    const params = args[2];
    if (!isRecord(params)) return;
    const { sessionId, data } = params;
    if (typeof sessionId !== "number" || typeof data !== "string") return;
    // Acked at once: the producer, not Chromium, decides which frames wait.
    void this.attached
      ?.sendCommand("Page.screencastFrameAck", { sessionId }, undefined)
      .catch(() => undefined);
    const metadata = readMetadata(params.metadata);
    if (metadata === null) return;
    if (!this.screencasting || this.drawState === "blocked") return;
    const stamp =
      isRecord(params.metadata) && typeof params.metadata.timestamp === "number"
        ? metadata.timestamp
        : null;
    const nowSeconds = Date.now() / 1_000;
    if (stamp === null) {
      if (this.recovery !== null || this.catchUp !== null) return;
    } else {
      if (stamp > nowSeconds + CLOCK_STEP_TOLERANCE_SECONDS) return;
      if (this.floorSeconds !== null && stamp < this.floorSeconds) {
        if (nowSeconds >= this.floorSeconds - CLOCK_STEP_TOLERANCE_SECONDS) {
          if (nowSeconds < this.floorSeconds) {
            this.scheduleCatchUp(this.floorSeconds - nowSeconds);
          }
          return;
        }
        // The wall clock went back past the floor: order from now, and take
        // the picture from a fresh start.
        this.floorSeconds = nowSeconds;
        this.cancelCatchUp();
        this.beginRecovery();
        this.restartScreencast();
        return;
      }
      // The clock is still behind the floor, so a stamp at or above it was
      // taken before the step back, and may predate the change the dropped
      // frame showed.
      if (this.catchUp !== null) return;
    }
    const scale = this.currentZoom();
    if (this.lastZoom !== null && scale !== this.lastZoom) {
      this.lastZoom = scale;
      this.raiseFloor(nowSeconds);
      this.beginRecovery();
      this.restartScreencast();
      return;
    }
    this.lastZoom = scale;
    if (stamp !== null) {
      this.raiseFloor(stamp);
      this.endRecovery();
    }
    const width = Math.round(metadata.deviceWidth / scale);
    const height = Math.round(metadata.deviceHeight / scale);
    if (width < 1 || height < 1) return;
    this.sink?.frame({
      jpeg: Buffer.from(data, "base64"),
      metadata,
      logicalViewport: {
        width,
        height,
        dpr: this.deps.devicePixelRatio(),
      },
    });
  }
}

function readMetadata(value: unknown): BrowserScreencastMetadata | null {
  if (!isRecord(value)) return null;
  const read = (key: string): number | null => {
    const field = value[key];
    return typeof field === "number" && Number.isFinite(field) ? field : null;
  };
  const offsetTop = read("offsetTop");
  const pageScaleFactor = read("pageScaleFactor");
  const deviceWidth = read("deviceWidth");
  const deviceHeight = read("deviceHeight");
  const scrollOffsetX = read("scrollOffsetX");
  const scrollOffsetY = read("scrollOffsetY");
  if (
    offsetTop === null ||
    pageScaleFactor === null ||
    deviceWidth === null ||
    deviceHeight === null ||
    scrollOffsetX === null ||
    scrollOffsetY === null
  ) {
    return null;
  }
  return {
    offsetTop,
    pageScaleFactor,
    deviceWidth,
    deviceHeight,
    scrollOffsetX,
    scrollOffsetY,
    // Chromium's frame time when present, seconds since the epoch.
    timestamp: read("timestamp") ?? Date.now() / 1_000,
  };
}
