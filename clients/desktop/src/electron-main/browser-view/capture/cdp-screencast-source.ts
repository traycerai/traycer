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
  NativeCaptureNavigationEvent,
  NativeCaptureSource,
  NativeCaptureSourceSink,
} from "./native-capture-source";

/** Whether the machine can draw at all right now (not while suspended). */
export interface NativeCaptureDrawSignal {
  readonly current: () => NativeCaptureDrawState;
  readonly subscribe: (listener: () => void) => () => void;
}

/**
 * The guest's debug session detaching and attaching afresh on purpose,
 * leases kept: the capture outlives it.
 */
export interface NativeCaptureDebuggerRenewals {
  /** True while the renewal's own detach event is being delivered. */
  readonly isRenewing: () => boolean;
  /** After a renewal's detach: whether the fresh attachment came up. */
  readonly onRenewed: (listener: (attached: boolean) => void) => () => void;
}

/**
 * The guest's cross-document navigations of its top frame, from the
 * browser's own events, which run before any picture of the new document
 * can be captured.
 */
export interface NativeCaptureNavigations {
  /**
   * Where the guest stands as a capture starts: whether a navigation has
   * started and neither committed nor stopped, and when (monotonic) the
   * latest document committed.
   */
  readonly current: () => {
    readonly inFlight: boolean;
    readonly committedAtMs: number | null;
  };
  readonly subscribe: (
    listener: (event: NativeCaptureNavigationEvent) => void,
  ) => () => void;
}

/**
 * How long after a commit the previous document's picture can still be on
 * screen. Chromium holds it until the new document's first contentful paint,
 * or for at most 4 s (`kNewContentRenderingDelay`), and then clears it.
 */
export const PAINT_HOLDING_LIMIT_MS = 5_000;

/** How long a return to drawing waits for a frame newer than the block. */
export const RECOVERY_FENCE_MS = 1_000;

/**
 * How far ahead of `Date.now()` a current stamp can read. Chromium stamps a
 * frame from the same wall clock, in this process, when it captures it, and
 * the floor is made of those stamps and `Date.now()` readings, so only
 * `Date.now()`'s whole milliseconds put either ahead of it. Further ahead,
 * the clock has stepped back.
 */
export const STAMP_PRECISION_SECONDS = 0.01;

/**
 * The longest single wait for the wall clock to pass a pre-step mark. Node
 * fires a longer timeout at once; the wait re-arms until the clock is there.
 */
export const PRE_STEP_WAIT_MAX_MS = 60_000;

export interface CdpScreencastSourceDeps {
  readonly debugger: () => BrowserViewDebugger | null;
  /**
   * A lease on the attachment alone: the screencast needs no CDP domain, so
   * the page gets no `Runtime.enable` (which a page can detect) for being
   * watched.
   */
  readonly acquireDebugger: () => BrowserDebugLease;
  /**
   * Holds the guest drawn, its background throttling off and its window
   * drawing: a parked guest draws nothing, a throttled one stops when its
   * window is minimized, and Chromium sends no frame from a window whose
   * compositor stopped (off-screen, on another Space, or behind a locked
   * screen).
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
  /** Milliseconds on a clock that no wall-clock step moves. */
  readonly monotonicMs: () => number;
  readonly renewals: NativeCaptureDebuggerRenewals;
  readonly navigations: NativeCaptureNavigations;
}

/** A top-level navigation whose new document may not be on screen yet. */
interface PendingNavigation {
  /** A document committed since the navigation started. */
  committed: boolean;
  /** The committed document as `frameId loaderId`, once the guest names it. */
  document: string | null;
  /** Documents whose first paint has been presented, as `frameId loaderId`. */
  readonly painted: Set<string>;
  /**
   * The committed document is on screen: its first paint was presented, or
   * the paint-holding limit has passed. The navigation ends at a frame
   * captured after the next screencast start.
   */
  settled: boolean;
  /** Seconds since the epoch: a frame stamped later ends the navigation. */
  endAfterSeconds: number | null;
  fallback: NodeJS.Timeout | null;
  /** Which document query may name {@link document}. */
  query: number;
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
 * - A wall clock stepped back would hold every frame under the floor. A
 *   frame stamped ahead of the clock, or under a floor that is itself ahead
 *   of the clock (beyond {@link STAMP_PRECISION_SECONDS}), shows the step:
 *   it is not sent, the floor moves to now and the screencast restarts.
 *   An encode from before the step that arrives once the clock has passed
 *   its stamp again reads like a current frame, seen or not. Every such
 *   stamp is at most what the clock read before the step, which is the
 *   furthest the wall clock has read ahead of the monotonic clock, plus
 *   monotonic now: the pre-step mark. Once the clock passes the mark, the
 *   floor rises to it and the screencast restarts, so the picture that
 *   start sends is newer than every frame from before the step, and none of
 *   those can follow it. A frame sent that is stamped above the mark first
 *   makes that restart unnecessary. A frame under a floor less than the
 *   precision ahead of the clock is not a step, but may be the page's last
 *   paint, so it waits for the same restart.
 *
 * Every frame carries a navigation generation, and no two frames with the
 * same one show different top-level documents. Chromium's paint holding is
 * why the generation cannot just follow commits: after a commit, the
 * previous document's picture stays on screen until the new document's first
 * paint, for up to {@link PAINT_HOLDING_LIMIT_MS}. So from a navigation's
 * start until a frame provably shows the new document, every frame gets a
 * value of its own, and the first frame after gets one more that later
 * frames share:
 *
 * - The navigation begins at the browser's `start` event, which runs before
 *   the commit and so before any picture of the new document; a `commit`
 *   with no `start` seen begins it too, and so does a capture starting in
 *   the middle of one.
 * - Once the browser reports the commit, the guest names its committed
 *   document (`Page.getFrameTree`), and the navigation settles when that
 *   document's first paint has been presented (`Page.lifecycleEvent`
 *   `firstPaint` or `firstContentfulPaint`, which Blink sends on
 *   presentation), or once the paint-holding limit has passed since the
 *   commit. Nothing from the old document is on screen after either.
 * - Settling restarts the screencast. A frame is stamped as Chromium hands
 *   it to the screencast, and the stop ends the old capturer's frames, so a
 *   frame stamped after the restart's start comes from the new capturer,
 *   which captures only what is on screen from then on: that frame ends the
 *   navigation.
 * - A `stop` with no commit since the start is a navigation that never
 *   replaced the document (cancelled, a download, a 204); it ends there.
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
   * The furthest the wall clock has read ahead of the monotonic clock since
   * the last pre-step restart: plus monotonic now, what the wall clock would
   * read had it not stepped back since.
   */
  private wallAheadMs: number | null = null;
  /** The pre-step mark: no frame from before the step is stamped later. */
  private preStepSeconds: number | null = null;
  /** The restart for when the clock passes {@link preStepSeconds}. */
  private preStepRestart: NodeJS.Timeout | null = null;
  private lastZoom: number | null = null;
  /** The newest frame's navigation generation. */
  private navigationGeneration = 0;
  private navigation: PendingNavigation | null = null;
  private documentQueries = 0;
  private unsubscribeNavigations: (() => void) | null = null;
  private stopped = false;
  private readonly onMessage = (...args: unknown[]): void => {
    this.handleMessage(args);
  };
  private unsubscribeRenewed: (() => void) | null = null;
  /** Attachments a renewal retired; their requests' failures are theirs. */
  private retiredAttachments = 0;
  private readonly onDetach = (): void => {
    if (this.deps.renewals.isRenewing()) {
      this.retiredAttachments += 1;
      return;
    }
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
    this.readWallSeconds();
    this.drawn = this.deps.holdDrawn();
    this.drawState = this.currentDrawState();
    if (this.drawState === "blocked") sink.drawState("blocked");
    this.unsubscribeDraw = this.deps.drawSignal.subscribe(() => {
      this.handleDrawSignal();
    });
    this.joinNavigation();
    this.unsubscribeNavigations = this.deps.navigations.subscribe((event) => {
      this.handleNavigation(event);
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
        this.unsubscribeRenewed = this.deps.renewals.onRenewed((attached) => {
          this.handleRenewed(attached);
        });
        this.enablePageEvents();
        this.queryDocument();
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
    this.endPreStep();
    if (this.navigation !== null) {
      this.clearNavigationFallback(this.navigation);
    }
    this.navigation = null;
    this.unsubscribeNavigations?.();
    this.unsubscribeNavigations = null;
    this.unsubscribeDraw?.();
    this.unsubscribeDraw = null;
    this.unsubscribeRenewed?.();
    this.unsubscribeRenewed = null;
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

  /**
   * The Page domain for the dialog events, and its lifecycle events for the
   * first paint that settles a navigation.
   */
  private enablePageEvents(): void {
    const browserDebugger = this.attached;
    if (browserDebugger === null) return;
    void browserDebugger
      .sendCommand("Page.enable", {}, undefined)
      .catch(() => undefined);
    void browserDebugger
      .sendCommand(
        "Page.setLifecycleEventsEnabled",
        { enabled: true },
        undefined,
      )
      .catch(() => undefined);
  }

  /**
   * The old attachment took the screencast and the Page domain with it, and
   * every encode it still owed: the start on the fresh one sends the
   * current picture. With no fresh one, this capture can send nothing more.
   */
  private handleRenewed(attached: boolean): void {
    if (this.stopped || this.attached === null) return;
    if (!attached) {
      this.sink?.failed("capture_failed");
      return;
    }
    this.enablePageEvents();
    this.queryDocument();
    this.beginRecovery();
    this.restartScreencast();
  }

  /** A capture starting in the middle of a navigation takes it up. */
  private joinNavigation(): void {
    const { inFlight, committedAtMs } = this.deps.navigations.current();
    if (inFlight) {
      this.pendingNavigation();
      return;
    }
    if (committedAtMs === null) return;
    const sinceCommitMs = this.deps.monotonicMs() - committedAtMs;
    if (sinceCommitMs >= PAINT_HOLDING_LIMIT_MS) return;
    this.navigationCommitted(PAINT_HOLDING_LIMIT_MS - sinceCommitMs);
  }

  private handleNavigation(event: NativeCaptureNavigationEvent): void {
    if (this.stopped) return;
    if (event === "start") {
      // Whatever the previous navigation was waiting for is not this one's.
      if (this.navigation !== null) {
        this.clearNavigationFallback(this.navigation);
      }
      this.navigation = null;
      this.pendingNavigation();
      return;
    }
    if (event === "commit") {
      this.navigationCommitted(PAINT_HOLDING_LIMIT_MS);
      return;
    }
    if (this.navigation !== null && !this.navigation.committed) {
      this.endNavigation();
    }
  }

  private pendingNavigation(): PendingNavigation {
    this.navigation ??= {
      committed: false,
      document: null,
      painted: new Set(),
      settled: false,
      endAfterSeconds: null,
      fallback: null,
      query: -1,
    };
    return this.navigation;
  }

  private navigationCommitted(holdingMs: number): void {
    const navigation = this.pendingNavigation();
    this.clearNavigationFallback(navigation);
    navigation.committed = true;
    navigation.document = null;
    navigation.settled = false;
    navigation.endAfterSeconds = null;
    navigation.fallback = setTimeout(() => {
      navigation.fallback = null;
      this.settleNavigation(navigation);
    }, holdingMs);
    this.queryDocument();
  }

  /** Asks the guest which document its top frame committed. */
  private queryDocument(): void {
    const browserDebugger = this.attached;
    const navigation = this.navigation;
    if (
      browserDebugger === null ||
      navigation === null ||
      !navigation.committed ||
      navigation.settled
    ) {
      return;
    }
    this.documentQueries += 1;
    const query = this.documentQueries;
    navigation.query = query;
    void browserDebugger
      .sendCommand("Page.getFrameTree", {}, undefined)
      .then((result: unknown) => {
        if (this.navigation !== navigation || navigation.query !== query) {
          return;
        }
        const document = readTopDocument(result);
        if (document === null) return;
        navigation.document = document;
        if (navigation.painted.has(document)) {
          this.settleNavigation(navigation);
        }
      })
      .catch(() => undefined);
  }

  private handleLifecycleEvent(params: unknown): void {
    const navigation = this.navigation;
    if (navigation === null || !isRecord(params)) return;
    const { frameId, loaderId, name } = params;
    if (
      typeof frameId !== "string" ||
      typeof loaderId !== "string" ||
      (name !== "firstPaint" && name !== "firstContentfulPaint")
    ) {
      return;
    }
    const document = documentKey(frameId, loaderId);
    navigation.painted.add(document);
    if (navigation.document === document) {
      this.settleNavigation(navigation);
    }
  }

  private settleNavigation(navigation: PendingNavigation): void {
    if (this.stopped || this.navigation !== navigation || navigation.settled) {
      return;
    }
    navigation.settled = true;
    this.clearNavigationFallback(navigation);
    this.restartScreencast();
  }

  /** The frames from here on share one value, new to them. */
  private endNavigation(): void {
    const navigation = this.navigation;
    if (navigation === null) return;
    this.clearNavigationFallback(navigation);
    this.navigation = null;
    this.navigationGeneration += 1;
  }

  private clearNavigationFallback(navigation: PendingNavigation): void {
    if (navigation.fallback !== null) clearTimeout(navigation.fallback);
    navigation.fallback = null;
  }

  /** The value a frame stamped `stamp` goes out with. */
  private stampNavigation(stamp: number | null): number {
    const navigation = this.navigation;
    if (navigation === null) return this.navigationGeneration;
    if (
      stamp !== null &&
      navigation.endAfterSeconds !== null &&
      stamp > navigation.endAfterSeconds
    ) {
      this.endNavigation();
      return this.navigationGeneration;
    }
    this.navigationGeneration += 1;
    return this.navigationGeneration;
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
      this.raiseFloor(this.readWallSeconds());
      // A pre-step restart stays: the start on return sends a picture newer
      // than the block, not necessarily newer than the step.
      this.endRecovery();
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

  private readWallSeconds(): number {
    const wallMs = Date.now();
    const aheadMs = wallMs - this.deps.monotonicMs();
    this.wallAheadMs =
      this.wallAheadMs === null ? aheadMs : Math.max(this.wallAheadMs, aheadMs);
    return wallMs / 1_000;
  }

  /**
   * The wall clock went back behind `seenSeconds`: order from now, take the
   * picture from a fresh start, and restart again past the pre-step mark.
   */
  private clockSteppedBack(nowSeconds: number, seenSeconds: number): void {
    this.markPreStep(seenSeconds);
    this.floorSeconds = nowSeconds;
    this.beginRecovery();
    this.restartScreencast();
  }

  /** Restarts once the clock passes every stamp taken before now. */
  private markPreStep(seenSeconds: number): void {
    const clockBeforeStep =
      this.wallAheadMs === null
        ? seenSeconds
        : (this.wallAheadMs + this.deps.monotonicMs()) / 1_000;
    this.preStepSeconds = Math.max(
      this.preStepSeconds ?? seenSeconds,
      this.floorSeconds ?? seenSeconds,
      seenSeconds,
      clockBeforeStep,
    );
    this.schedulePreStepRestart();
  }

  private schedulePreStepRestart(): void {
    const preStep = this.preStepSeconds;
    if (preStep === null) return;
    if (this.preStepRestart !== null) clearTimeout(this.preStepRestart);
    const aheadMs = (preStep - Date.now() / 1_000) * 1_000;
    this.preStepRestart = setTimeout(
      () => {
        this.preStepRestart = null;
        // A timer runs on its own clock; the wall clock may not be there yet.
        if (Date.now() / 1_000 <= preStep) {
          this.schedulePreStepRestart();
          return;
        }
        this.raiseFloor(preStep);
        this.preStepSeconds = null;
        // Stamps from here on are on the stepped clock.
        this.wallAheadMs = null;
        this.readWallSeconds();
        this.restartScreencast();
      },
      Math.min(PRE_STEP_WAIT_MAX_MS, Math.max(0, Math.ceil(aheadMs)) + 1),
    );
  }

  private endPreStep(): void {
    if (this.preStepRestart !== null) clearTimeout(this.preStepRestart);
    this.preStepRestart = null;
    this.preStepSeconds = null;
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
    const navigation = this.navigation;
    if (navigation?.settled === true) {
      // The previous capturer stamped its last frame before this start, and
      // `Date.now()` drops the part of the millisecond already gone.
      navigation.endAfterSeconds = (Date.now() + 1) / 1_000;
    }
    const attachment = this.retiredAttachments;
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
        // A renewal's detach rejects the start it caught in flight; the
        // fresh attachment starts its own.
        if (this.stopped || attachment !== this.retiredAttachments) return;
        log.warn("[native-capture] screencast start failed", {
          error: describeLogError(error),
        });
        this.sink?.failed("capture_failed");
      });
  }

  private handleMessage(args: readonly unknown[]): void {
    // (event, method, params, sessionId): only the guest's own page, never
    // an out-of-process iframe's session. Electron hands the page's own
    // events an empty session id.
    const childSession = args[3];
    if (this.stopped || (childSession !== undefined && childSession !== "")) {
      return;
    }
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
    if (method === "Page.lifecycleEvent") {
      this.handleLifecycleEvent(args[2]);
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
    const nowSeconds = this.readWallSeconds();
    if (stamp === null) {
      if (this.recovery !== null) return;
    } else {
      const floor = this.floorSeconds;
      if (stamp > nowSeconds + STAMP_PRECISION_SECONDS) {
        this.clockSteppedBack(nowSeconds, stamp);
        return;
      }
      if (floor !== null && stamp < floor) {
        if (floor > nowSeconds + STAMP_PRECISION_SECONDS) {
          this.clockSteppedBack(nowSeconds, floor);
        } else if (floor > nowSeconds) {
          this.markPreStep(floor);
        }
        return;
      }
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
      if (this.preStepSeconds !== null && stamp > this.preStepSeconds) {
        this.endPreStep();
      }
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
      navigationGeneration: this.stampNavigation(stamp),
    });
  }
}

function documentKey(frameId: string, loaderId: string): string {
  return `${frameId} ${loaderId}`;
}

/** The top frame's document in a `Page.getFrameTree` result. */
function readTopDocument(result: unknown): string | null {
  if (!isRecord(result) || !isRecord(result.frameTree)) return null;
  const frame = result.frameTree.frame;
  if (!isRecord(frame)) return null;
  const { id, loaderId } = frame;
  return typeof id === "string" && typeof loaderId === "string"
    ? documentKey(id, loaderId)
    : null;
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
