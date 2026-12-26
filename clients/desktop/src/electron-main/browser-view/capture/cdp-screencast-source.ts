import {
  BROWSER_DOCUMENT_OBSERVER_SOURCE,
  BROWSER_DOCUMENT_OBSERVER_WORLD,
  BROWSER_DOCUMENT_SCOPE_BINDING,
  browserDocumentScopeSchema,
} from "@traycer/protocol/host/browser/document-observer";
import type { NativeCaptureFocusObservation } from "@traycer/protocol/host/browser/native-capture";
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
   * Where the guest stands as a capture starts: how many navigations have
   * started and neither committed nor stopped, and when (monotonic) the
   * latest document committed.
   */
  readonly current: () => {
    readonly outstanding: number;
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

/**
 * How long after a commit a paint report is waited for before the surface is
 * asked instead: an ordinary page reports within it, and a capture sooner can
 * cut Chromium's paint holding short with a blank picture.
 */
export const PAINT_REPORT_WAIT_MS = 500;
/** The least wait for a report once the document has drawn its frames. */
const PAINT_REPORT_WAIT_MIN_MS = 50;
/** Between two askings of a surface that could not answer. */
const SURFACE_RETRY_MS = 50;
const PAINT_PROOF_WORLD = "__traycer_paint_settle";

/** How long a return to drawing waits for a frame newer than the block. */
export const RECOVERY_FENCE_MS = 1_000;

// A frame pair normally takes 15–38 ms. Allow 500 ms for a busy guest before taking a fresh picture anyway.
const LAYOUT_PROBE_LIMIT_MS = 500;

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

/**
 * How long a session the capture is done with waits for its commands before
 * it is detached regardless. A renderer answers within seconds even while
 * busy; past this it is taken not to answer at all.
 */
export const RETIRE_WAIT_MAX_MS = 10_000;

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
  /** Forces one full repaint of the guest. */
  readonly invalidate: () => void;
  /**
   * The guest's page zoom. Chromium reports a frame's size in compositor
   * DIPs, which a page zoom scales away from the CSS viewport the page lays
   * out in, and the host matches the CSS viewport.
   */
  readonly pageZoom: () => number;
  /**
   * The page's size as the host was told it while another device holds the
   * tab, else null. The box is whole pixels of a window that can be zoomed, so
   * it can measure one off.
   */
  readonly landedSize: () => {
    readonly width: number;
    readonly height: number;
  } | null;
  /**
   * True while the guest's box and its page's metrics change one after the
   * other. A frame taken in between shows neither scale, so none is sent.
   */
  readonly isRescaling: () => boolean;
  /**
   * True when the guest's dialogs are NOT relayed to the host (the relay's
   * guard refused this Electron). A dialog open then is the desktop's alone,
   * and the capture reads `blocked` while it is up, or while it cannot yet
   * tell, so the host refuses remote input instead of typing into a page
   * frozen behind a box it cannot see.
   */
  readonly dialogsUnrelayed: () => boolean;
  /** Milliseconds on a clock that no wall-clock step moves. */
  readonly monotonicMs: () => number;
  readonly renewals: NativeCaptureDebuggerRenewals;
  readonly navigations: NativeCaptureNavigations;
  /**
   * Tells the guest's own debug session that a child session is the
   * capture's, so its detach is not taken for an out-of-process iframe's.
   */
  readonly claimSession: (sessionId: string) => void;
}

/** The latest committed document, until it is known to be on screen. */
interface DocumentFence {
  /** The document as `frameId loaderId`, once the guest names it. */
  document: string | null;
  /** On {@link CdpScreencastSourceDeps.monotonicMs}. */
  readonly committedAtMs: number;
  fallback: NodeJS.Timeout | null;
  /** The events session the surface proof runs on, once it has begun. */
  proving: string | null;
  /** The wait before the proof's next capture. */
  captureWait: NodeJS.Timeout | null;
  /** The proof's capture is due once the capture reads `drawing`. */
  captureOwed: boolean;
}

/**
 * Frames from `Page.startScreencast` on CDP sessions of the capture's own,
 * attached to the guest through its debugger (`Target.attachToTarget`,
 * flattened), so the guest's own debug session, which agents drive, is never
 * touched. One session carries the page's events (dialogs, lifecycle) and
 * lives as long as the capture; another carries only the screencast and is
 * replaced at each navigation (below). A frame or an event from any other
 * session is not the capture's. A session the capture is done with is
 * detached once nothing it sent is still waiting on the renderer: Chromium
 * answers no pending command of a session it detaches, and Electron keeps
 * each unanswered request until the guest's debugger itself detaches.
 *
 * Chromium sends a frame only when the guest paints, so an idle page sends
 * nothing (the producer's heartbeat says it is still drawing), and starting
 * the screencast always sends the current picture once - which is how a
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
 *   it is not sent, the floor moves to now and the screencast moves to a
 *   fresh session, as a settled fence's does (below), so no encode from
 *   before the step can follow, however its stamp reads once the clock
 *   passes it again.
 * - No frame stamped before a step is stamped later than the pre-step mark:
 *   the furthest the wall clock has read ahead of the monotonic clock, plus
 *   monotonic now. Once the clock passes the mark, the floor rises to it,
 *   the clock's lead is measured afresh and the screencast restarts. A frame
 *   sent that is stamped above the mark first makes that restart
 *   unnecessary. A frame under a floor less than the precision ahead of the
 *   clock is not a step, but may be the page's last paint, so it waits for
 *   the same restart.
 * - A scroll or pinch moves the page under the newest frame, so that
 *   frame's view no longer maps input until a frame stamped later than the
 *   gesture, by more than the precision, shows the page where it went. The
 *   gesture's end moves the screencast to a fresh session, whose frames all
 *   show where the page went, and whose start sends one even for a page
 *   that did not move.
 *
 * Every frame carries a navigation generation, and no two frames with the
 * same one show different top-level documents. Chromium's paint holding is
 * why the generation cannot just follow commits: after a commit, the
 * previous document's picture stays on screen until the new document's first
 * paint, for up to {@link PAINT_HOLDING_LIMIT_MS}. So from a commit until a
 * frame provably shows the latest committed document, every frame gets a
 * value of its own, and the first frame after gets one more that later
 * frames share:
 *
 * - Until its commit a navigation leaves the old document on screen and in
 *   use, so the frames keep their value. What asks the document a question
 *   has to know of it all the same, as the answer can wait for the commit.
 *   Started navigations are counted until each commits. One that is ready to
 *   commit has replaced every one before it, which leaves its own count. A
 *   commit says that some navigation committed, not which, so it settles one
 *   count and never all of them: another can have started since that one was
 *   ready. A `stop` means none is left, since the guest is not loading.
 * - Each commit raises a fence for its document, replacing any earlier one:
 *   the guest names the document (`Page.getFrameTree`), and the fence is
 *   settled when that document's first paint has been presented
 *   (`Page.lifecycleEvent` `firstPaint` or `firstContentfulPaint`, which
 *   Blink sends on presentation), or once the paint-holding limit has passed
 *   since the commit. Nothing older is on screen after either.
 * - A document Chromium reports no paint for is settled once its surface
 *   proves it shown (`proveSurface`), rather than only at the limit.
 * - Settling replaces the screencast's session, and the fence lifts at once.
 *   Chromium keeps a session's screencast encoder and the encodes it has
 *   queued in that session's own handler, and the capture takes frames from
 *   its current screencast session only, so no frame captured before the
 *   settle can follow it, whatever the clock does; and the fresh session
 *   captures only what is on screen from its start. The old session stops
 *   capturing on its own once two of its frames go unacknowledged.
 * - Frames go back to sharing one value once no fence stands. A `stop` with
 *   no frame sent since restarts the screencast: a page that does not repaint
 *   sends no frame to settle on. A `commit` with no `start` seen, and a
 *   capture starting in the middle of a navigation or within the
 *   paint-holding limit after a commit, take part all the same.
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
  /**
   * Whether a dialog is up, as the events session shows it. Each events
   * session starts not knowing: Chromium does not report a dialog opened
   * before the session enabled the Page domain. It knows once it reports a
   * close, or once it answers `Page.enable`, which the renderer does not
   * answer while a dialog is up.
   */
  private dialog: "unknown" | "open" | "closed" = "unknown";
  /** From sending `Page.startScreencast` until sending its stop. */
  private screencasting = false;
  /**
   * A start failed while a navigation was replacing the page, so nothing
   * captures until the next one.
   */
  private startOwed = false;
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
  /** The device size frames go out at, or the wait for a new one's layout. */
  private layout: FrameLayout | null = null;
  private layoutDeadline: NodeJS.Timeout | null = null;
  /** The newest frame's navigation generation. */
  private navigationGeneration = 0;
  /**
   * The newest frame's view and its generation; `null` before a frame. Not
   * `current` from a page zoom change, seen by a frame or by a send, or from
   * a resize, scroll or pinch, until a frame taken after it replaces it.
   */
  private view: {
    readonly key: FrameView;
    readonly generation: number;
    readonly current: boolean;
  } | null = null;
  /**
   * When (wall seconds) a scroll or pinch last moved the page, until a frame
   * shows it.
   */
  private movedAtSeconds: number | null = null;
  /** Each frame gets its own value: which document it shows is not settled. */
  private unstable = false;
  /** Navigations started and neither committed nor stopped. */
  private outstanding = 0;
  private fence: DocumentFence | null = null;
  /** Documents whose first paint has been presented, as `frameId loaderId`. */
  private readonly painted = new Set<string>();
  private unsubscribeNavigations: (() => void) | null = null;
  private sessions: CaptureSessions | null = null;
  /** The session for the page's dialog and lifecycle events, once attached. */
  private events: string | null = null;
  private textFocusReporter: {
    readonly observation: (
      observation: NativeCaptureFocusObservation | null,
    ) => void;
    readonly ready: (supported: boolean) => void;
  } | null = null;
  private textFocusContext: number | null = null;
  /** The observer's install failed: no observation until it installs again. */
  private textFocusFailed = false;
  private committedSinceFocusInstall = false;
  private textFocusScript: string | null = null;
  /** Readiness goes out before the first frame, once the install is sent. */
  private awaitingTextFocusReadiness = false;
  /** The session the screencast runs on, once attached. */
  private cast: string | null = null;
  /** Which attaches may become {@link events} and {@link cast}. */
  private eventsOpens = 0;
  private castOpens = 0;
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

  enableTextFocus(
    report: (observation: NativeCaptureFocusObservation | null) => void,
    ready: (supported: boolean) => void,
  ): void {
    this.textFocusReporter = { observation: report, ready };
    this.awaitingTextFocusReadiness = true;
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
        this.sessions = new CaptureSessions(
          browserDebugger,
          this.deps.claimSession,
        );
        this.openEvents();
        this.openCast();
      })
      .catch((error: unknown) => {
        if (this.stopped) return;
        log.warn("[native-capture] debugger lease failed", {
          error: describeLogError(error),
        });
        sink.failed("source_unavailable");
      });
  }

  settledNavigationGeneration(): number | null {
    return this.outstanding > 0 ? null : this.documentGeneration();
  }

  documentGeneration(): number | null {
    return this.stopped || this.unstable ? null : this.navigationGeneration;
  }

  newestViewGeneration(): number | null {
    if (this.stopped) return null;
    // A zoom change remaps input before any frame shows it, and the page
    // can move its content at a zoom it passes through, so one seen here
    // retires the view even if the zoom comes back before a frame.
    const zoom = this.currentZoom();
    if (this.lastZoom !== null && zoom !== this.lastZoom) {
      this.zoomChanged(zoom, this.readWallSeconds());
    }
    return this.view?.current === true ? this.view.generation : null;
  }

  configure(params: NativeCaptureParams): void {
    if (this.stopped) return;
    this.params = params;
    this.restartScreencast();
  }

  /** The guest received a scroll or pinch gesture event; `ended` for its last. */
  guestScrolled(ended: boolean): void {
    if (this.stopped) return;
    if (this.view !== null) this.view = { ...this.view, current: false };
    this.movedAtSeconds = this.readWallSeconds();
    if (ended) this.replaceCast();
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.cancelLayoutDeadline();
    this.endRecovery();
    this.endPreStep();
    this.liftFence();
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
    }
    const owned = [this.events, this.cast];
    this.events = null;
    this.cast = null;
    for (const sessionId of owned) {
      if (sessionId !== null) this.sessions?.retire(sessionId);
    }
    this.lease?.release();
    this.lease = null;
    this.drawn?.release();
    this.drawn = null;
    this.sink = null;
  }

  /**
   * Attaches the session for the page's events: the Page domain for the
   * dialog events, and its lifecycle events for the first paint that settles
   * a document fence.
   */
  private openEvents(): void {
    const sessions = this.sessions;
    this.events = null;
    this.textFocusScript = null;
    this.clearTextFocus();
    // The surface proof starts again on the fresh session.
    if (this.fence !== null) this.cancelCapture(this.fence);
    this.eventsOpens += 1;
    const open = this.eventsOpens;
    if (sessions === null) return;
    this.attachChild(
      sessions,
      () => this.eventsOpens === open,
      (sessionId) => {
        this.events = sessionId;
        this.installTextFocus(sessions, sessionId);
        // Only the current session's answer speaks for the page: an answer
        // can land after its session ended, or after the capture stopped.
        void sessions.send(sessionId, "Page.enable", {}).then(
          () => {
            if (this.events !== sessionId || this.dialog !== "unknown") return;
            this.dialog = "closed";
            this.handleDrawSignal();
          },
          (error: unknown) => {
            // Without its Page domain the session reports no dialog and no
            // first paint: with dialogs unrelayed the capture could never
            // leave blocked.
            if (this.events !== sessionId) return;
            log.warn("[native-capture] capture events failed", {
              error: describeLogError(error),
            });
            this.sink?.failed("capture_failed");
          },
        );
        void sessions
          .send(sessionId, "Page.setLifecycleEventsEnabled", { enabled: true })
          .catch(() => undefined);
        this.queryDocument();
      },
    );
  }

  /**
   * Sends the observer's install and reports readiness then, never on its
   * answer: a page sitting on a dialog answers nothing, not even the binding,
   * until the dialog closes, and the observer reports the document once the
   * page runs again. An install that answers with an error is the
   * observer's alone, never the capture's: it reports nothing until the next
   * document commits and it installs again (`handleNavigation`).
   */
  private installTextFocus(sessions: CaptureSessions, sessionId: string): void {
    const reporter = this.textFocusReporter;
    if (reporter === null) return;
    this.textFocusFailed = false;
    this.committedSinceFocusInstall = false;
    // Even if the binding fails first, learn which script the retry must replace.
    void Promise.allSettled([
      sessions.send(sessionId, "Runtime.addBinding", {
        name: BROWSER_DOCUMENT_SCOPE_BINDING,
        executionContextName: BROWSER_DOCUMENT_OBSERVER_WORLD,
      }),
      sessions.send(sessionId, "Runtime.enable", {}),
      this.installFocusScript(sessions, sessionId),
    ]).then((results) => {
      if (this.events !== sessionId || this.stopped) return;
      if (results.every((result) => result.status === "fulfilled")) return;
      this.textFocusFailed = true;
      this.clearTextFocus();
      // A commit can precede the script's reply. Retry once for the latest
      // document now that the old registration can be replaced.
      if (this.committedSinceFocusInstall && this.events === sessionId)
        this.installTextFocus(sessions, sessionId);
    });
    if (!this.awaitingTextFocusReadiness) return;
    this.awaitingTextFocusReadiness = false;
    reporter.ready(true);
    this.startScreencast();
  }

  private async installFocusScript(
    sessions: CaptureSessions,
    sessionId: string,
  ): Promise<void> {
    // Re-run in the current document once its binding works, without adding
    // a second copy to every future document on this events session.
    if (this.textFocusScript !== null) {
      await sessions.send(
        sessionId,
        "Page.removeScriptToEvaluateOnNewDocument",
        {
          identifier: this.textFocusScript,
        },
      );
      if (this.events !== sessionId || this.stopped) return;
      this.textFocusScript = null;
    }
    const script = await sessions.send(
      sessionId,
      "Page.addScriptToEvaluateOnNewDocument",
      {
        source: BROWSER_DOCUMENT_OBSERVER_SOURCE,
        worldName: BROWSER_DOCUMENT_OBSERVER_WORLD,
        runImmediately: true,
      },
    );
    if (this.events !== sessionId || this.stopped) return;
    if (isRecord(script) && typeof script.identifier === "string")
      this.textFocusScript = script.identifier;
  }

  private clearTextFocus(): void {
    if (this.textFocusContext === null) return;
    this.textFocusContext = null;
    this.textFocusReporter?.observation(null);
  }

  private handleTextFocusBinding(params: unknown): void {
    if (
      this.textFocusReporter === null ||
      this.textFocusFailed ||
      !isRecord(params) ||
      params.name !== BROWSER_DOCUMENT_SCOPE_BINDING ||
      typeof params.payload !== "string" ||
      params.payload.length > 2048 ||
      typeof params.executionContextId !== "number"
    )
      return;
    try {
      const scope = browserDocumentScopeSchema.safeParse(
        JSON.parse(params.payload),
      );
      if (!scope.success) return;
      const { documentToken, editable, revision, lastNonEditableRevision } =
        scope.data;
      this.textFocusContext = params.executionContextId;
      this.textFocusReporter?.observation({
        documentToken,
        revision,
        editable,
        lastNonEditableRevision,
        executionContextId: params.executionContextId,
      });
    } catch {
      // A malformed binding report cannot move the input target.
    }
  }

  /** Attaches a fresh session for the screencast, and starts it there. */
  private openCast(): void {
    const sessions = this.sessions;
    this.cast = null;
    this.screencasting = false;
    // A fresh session captures only from its start, after every move.
    this.movedAtSeconds = null;
    this.castOpens += 1;
    const open = this.castOpens;
    if (sessions === null) return;
    this.attachChild(
      sessions,
      () => this.castOpens === open,
      (sessionId) => {
        this.cast = sessionId;
        // A guest that has just laid out a new size can still have its old
        // area on the surface the capture copies.
        if (this.layout?.kind === "fresh") this.deps.invalidate();
        this.startScreencast();
      },
    );
  }

  /**
   * Attaches a session and hands it to `publish` in the same continuation
   * that checks it is still wanted, so nothing can stop the capture or
   * replace the request in between. One no longer wanted is retired at
   * once. One that could not be made fails the capture, unless a renewal's
   * detach caught the attach in flight: the fresh attachment opens its own.
   */
  private attachChild(
    sessions: CaptureSessions,
    stillWanted: () => boolean,
    publish: (sessionId: string) => void,
  ): void {
    const attachment = this.retiredAttachments;
    const current = (): boolean =>
      !this.stopped && this.sessions === sessions && stillWanted();
    void sessions.attach().then(
      (sessionId) => {
        if (current()) publish(sessionId);
        else sessions.retire(sessionId);
      },
      (error: unknown) => {
        if (!current() || attachment !== this.retiredAttachments) return;
        log.warn("[native-capture] capture session failed", {
          error: describeLogError(error),
        });
        this.sink?.failed("capture_failed");
      },
    );
  }

  /**
   * The old attachment took the capture's sessions with it, and every encode
   * they still owed: a start on a fresh one sends the current picture. With
   * no fresh attachment, this capture can send nothing more.
   */
  private handleRenewed(attached: boolean): void {
    if (this.stopped || this.attached === null) return;
    if (!attached) {
      this.sink?.failed("capture_failed");
      return;
    }
    this.sessions?.abandon();
    this.sessions = new CaptureSessions(this.attached, this.deps.claimSession);
    this.beginRecovery();
    this.dialog = "unknown";
    // The old sessions took the probe with them.
    this.endProbe();
    this.openEvents();
    this.openCast();
    this.handleDrawSignal();
  }

  /** A capture starting in the middle of a navigation takes it up. */
  private joinNavigation(): void {
    const { outstanding, committedAtMs } = this.deps.navigations.current();
    this.outstanding = outstanding;
    if (committedAtMs === null) return;
    const sinceCommitMs = this.deps.monotonicMs() - committedAtMs;
    if (sinceCommitMs >= PAINT_HOLDING_LIMIT_MS) return;
    this.raiseFence(PAINT_HOLDING_LIMIT_MS - sinceCommitMs, committedAtMs);
  }

  private handleNavigation(event: NativeCaptureNavigationEvent): void {
    if (this.stopped) return;
    if (event === "start") {
      this.outstanding += 1;
      return;
    }
    if (event === "ready") {
      this.outstanding = Math.min(this.outstanding, 1);
      return;
    }
    if (event === "commit") {
      this.outstanding = Math.max(0, this.outstanding - 1);
      this.raiseFence(PAINT_HOLDING_LIMIT_MS, this.deps.monotonicMs());
      this.committedSinceFocusInstall = true;
      if (
        this.textFocusFailed &&
        this.sessions !== null &&
        this.events !== null
      )
        this.installTextFocus(this.sessions, this.events);
      return;
    }
    this.outstanding = 0;
    // The document a held probe measured stays: it is measured again.
    const layout = this.layout;
    if (layout?.kind === "probing" && !this.navigationHolds(layout))
      this.probeLayout(layout.latest);
    if ((this.unstable || this.startOwed) && this.fence === null)
      this.restartScreencast();
  }

  private raiseFence(holdingMs: number, committedAtMs: number): void {
    this.liftFence();
    this.unstable = true;
    const fence: DocumentFence = {
      document: null,
      committedAtMs,
      fallback: null,
      proving: null,
      captureWait: null,
      captureOwed: false,
    };
    fence.fallback = setTimeout(() => {
      fence.fallback = null;
      this.settleFence(fence);
    }, holdingMs);
    this.fence = fence;
    this.queryDocument();
  }

  private liftFence(): void {
    const fence = this.fence;
    if (fence !== null) {
      if (fence.fallback !== null) clearTimeout(fence.fallback);
      this.cancelCapture(fence);
    }
    this.fence = null;
  }

  /** Asks the guest which document its top frame committed. */
  private queryDocument(): void {
    const sessions = this.sessions;
    const events = this.events;
    const fence = this.fence;
    if (sessions === null || events === null || fence === null) return;
    void sessions
      .send(events, "Page.getFrameTree", {})
      .then((result: unknown) => {
        if (!this.isStanding(fence, events)) return;
        const top = readTopDocument(result);
        if (top === null) return;
        fence.document = top.document;
        if (this.painted.has(top.document)) this.settleFence(fence);
        else if (top.frameId !== null) {
          this.proveSurface(sessions, events, fence, top.frameId);
        }
      })
      .catch(() => undefined);
  }

  private isStanding(fence: DocumentFence, events: string): boolean {
    return !this.stopped && this.fence === fence && this.events === events;
  }

  /**
   * Chromium reports no paint for a document that draws no text, image or
   * box of its own (only a gradient background, nothing, or only an embedded
   * page), so such a one is proved shown instead: it has parsed and drawn two
   * frames, the wait for a report has passed, and then a capture of the
   * surface answers, which it does from a picture presented after the ask.
   * Whatever fails here leaves the fence to its paint-holding limit.
   */
  private proveSurface(
    sessions: CaptureSessions,
    events: string,
    fence: DocumentFence,
    frameId: string,
  ): void {
    if (fence.proving === events) return;
    fence.proving = events;
    void sessions
      .send(events, "Page.createIsolatedWorld", {
        frameId,
        worldName: PAINT_PROOF_WORLD,
      })
      .then(async (world: unknown) => {
        if (!this.isStanding(fence, events)) return;
        if (!isRecord(world) || typeof world.executionContextId !== "number") {
          return;
        }
        const drawn: unknown = await sessions.send(events, "Runtime.evaluate", {
          contextId: world.executionContextId,
          expression: DOCUMENT_DRAWN_PROBE,
          awaitPromise: true,
          returnByValue: true,
        });
        if (!this.isStanding(fence, events) || !readEvaluatedTrue(drawn))
          return;
        const sinceCommitMs = this.deps.monotonicMs() - fence.committedAtMs;
        this.captureAfter(
          fence,
          Math.max(
            PAINT_REPORT_WAIT_MIN_MS,
            PAINT_REPORT_WAIT_MS - sinceCommitMs,
          ),
        );
      })
      .catch(() => undefined);
  }

  private captureAfter(fence: DocumentFence, waitMs: number): void {
    this.cancelCapture(fence);
    fence.captureWait = setTimeout(() => {
      fence.captureWait = null;
      this.captureSurface(fence);
    }, waitMs);
  }

  private cancelCapture(fence: DocumentFence): void {
    if (fence.captureWait !== null) clearTimeout(fence.captureWait);
    fence.captureWait = null;
    fence.captureOwed = false;
  }

  /**
   * No `clip`: Chromium takes a clipped capture through the session's own
   * emulation settings, which undoes the size a phone holds the tab at.
   */
  private captureSurface(fence: DocumentFence): void {
    const sessions = this.sessions;
    const events = this.events;
    if (sessions === null || events === null) return;
    if (!this.isStanding(fence, events)) return;
    if (this.drawState === "blocked") {
      fence.captureOwed = true;
      return;
    }
    const retry = (): void => {
      if (this.isStanding(fence, events)) {
        this.captureAfter(fence, SURFACE_RETRY_MS);
      }
    };
    void sessions
      .send(events, "Page.captureScreenshot", {
        format: "jpeg",
        quality: 1,
        optimizeForSpeed: true,
      })
      .then((shot: unknown) => {
        if (!this.isStanding(fence, events)) return;
        if (this.drawState === "blocked") {
          fence.captureOwed = true;
          return;
        }
        if (isRecord(shot) && typeof shot.data === "string" && shot.data) {
          this.settleFence(fence);
          return;
        }
        retry();
      }, retry);
  }

  private handleLifecycleEvent(params: unknown): void {
    // The paint can be told before the commit it follows.
    if ((!this.unstable && this.outstanding === 0) || !isRecord(params)) return;
    const { frameId, loaderId, name } = params;
    if (
      typeof frameId !== "string" ||
      typeof loaderId !== "string" ||
      (name !== "firstPaint" && name !== "firstContentfulPaint")
    ) {
      return;
    }
    const document = documentKey(frameId, loaderId);
    this.painted.add(document);
    const fence = this.fence;
    if (fence !== null && fence.document === document) {
      this.settleFence(fence);
    }
  }

  /** The fence's document is on screen: capture it on a fresh session. */
  private settleFence(fence: DocumentFence): void {
    if (this.stopped || this.fence !== fence) return;
    this.liftFence();
    // The document has painted at the guest's size, which lifts a hold the
    // navigation kept. One begun under this fence is its probe's.
    if (this.layout?.kind === "probing" && this.layout.priorFence !== fence)
      this.endProbe();
    this.replaceCast();
  }

  /** No frame the current cast session captured can be sent after this. */
  private replaceCast(): void {
    // Chromium reports a detach before it answers it: the session must no
    // longer be the capture's by then, or it reads as one Chromium ended.
    const replaced = this.cast;
    this.openCast();
    if (replaced !== null) this.sessions?.retire(replaced);
  }

  /** The value the next frame goes out with. */
  private stampNavigation(): number {
    if (!this.unstable) return this.navigationGeneration;
    this.navigationGeneration += 1;
    if (this.fence === null) {
      // This frame and the ones after it share the value.
      this.unstable = false;
      if (this.outstanding === 0) this.painted.clear();
    }
    return this.navigationGeneration;
  }

  private currentDrawState(): NativeCaptureDrawState {
    return this.deps.drawSignal.current() === "blocked" ||
      (this.deps.dialogsUnrelayed() && this.dialog !== "closed")
      ? "blocked"
      : "drawing";
  }

  private handleDrawSignal(): void {
    if (this.stopped) return;
    const next = this.currentDrawState();
    if (next === this.drawState) return;
    this.drawState = next;
    this.sink?.drawState(next);
    const fence = this.fence;
    if (next === "drawing" && fence?.captureOwed === true) {
      fence.captureOwed = false;
      this.captureSurface(fence);
    }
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
   * The wall clock went back behind `seenSeconds`: order from now, on a
   * fresh session that nothing captured before the step can come from, and
   * restart again past the pre-step mark.
   */
  private clockSteppedBack(nowSeconds: number, seenSeconds: number): void {
    this.markPreStep(seenSeconds);
    this.floorSeconds = nowSeconds;
    this.beginRecovery();
    this.replaceCast();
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
    const sessions = this.sessions;
    const cast = this.cast;
    this.screencasting = false;
    if (sessions === null || cast === null) return Promise.resolve();
    return sessions
      .send(cast, "Page.stopScreencast", {})
      .catch(() => undefined);
  }

  private startScreencast(): void {
    if (this.awaitingTextFocusReadiness) return;
    const sessions = this.sessions;
    const cast = this.cast;
    const params = this.params;
    if (
      sessions === null ||
      cast === null ||
      params === null ||
      this.stopped ||
      this.drawState === "blocked" ||
      this.screencasting
    ) {
      return;
    }
    this.screencasting = true;
    this.startOwed = false;
    // The zoom the first frame is checked against: one that changes before
    // that frame arrives is a layout change like any other.
    this.lastZoom ??= this.currentZoom();
    const attachment = this.retiredAttachments;
    void sessions
      .send(cast, "Page.startScreencast", {
        format: "jpeg",
        quality: params.quality,
        maxWidth: params.maxWidth,
        maxHeight: params.maxHeight,
        everyNthFrame: 1,
      })
      .catch((error: unknown) => {
        // A renewal's detach rejects the start it caught in flight, and so
        // does Chromium ending a session the capture has since replaced; the
        // fresh session starts its own.
        if (
          this.stopped ||
          attachment !== this.retiredAttachments ||
          cast !== this.cast
        ) {
          return;
        }
        // Chromium refuses a start on a page that is going away. The
        // navigation brings the capture back: its fence's settle, or its stop.
        if (this.outstanding > 0 || this.fence !== null) {
          this.screencasting = false;
          this.startOwed = true;
          return;
        }
        log.warn("[native-capture] screencast start failed", {
          error: describeLogError(error),
        });
        this.sink?.failed("capture_failed");
      });
  }

  /** Chromium ended one of the capture's sessions on its own. */
  private handleSessionEnded(sessionId: string): void {
    this.sessions?.forget(sessionId);
    if (sessionId === this.events) {
      // A dialog may open or close before the fresh session can report it.
      this.dialog = "unknown";
      this.openEvents();
      // Nothing the ended session was sent is answered, its probe included.
      if (this.endProbe()) this.replaceCast();
      this.handleDrawSignal();
    } else if (sessionId === this.cast) {
      this.beginRecovery();
      this.openCast();
    }
  }

  private handleMessage(args: readonly unknown[]): void {
    // (event, method, params, sessionId): only the capture's own sessions.
    const method = args[1];
    const from = args[3];
    if (this.stopped) return;
    if (method === "Target.detachedFromTarget") {
      const ended = args[2];
      if (isRecord(ended) && typeof ended.sessionId === "string") {
        this.handleSessionEnded(ended.sessionId);
      }
      return;
    }
    if (from === this.cast && this.cast !== null) {
      this.handleCastMessage(this.cast, method, args[2]);
      return;
    }
    if (from !== this.events || this.events === null) return;
    if (method === "Runtime.bindingCalled")
      this.handleTextFocusBinding(args[2]);
    if (
      method === "Runtime.executionContextsCleared" ||
      (method === "Runtime.executionContextDestroyed" &&
        isRecord(args[2]) &&
        args[2].executionContextId === this.textFocusContext)
    ) {
      this.clearTextFocus();
    }
    if (
      method === "Page.javascriptDialogOpening" ||
      method === "Page.javascriptDialogClosed"
    ) {
      this.dialog =
        method === "Page.javascriptDialogOpening" ? "open" : "closed";
      this.handleDrawSignal();
      return;
    }
    if (method === "Page.lifecycleEvent") this.handleLifecycleEvent(args[2]);
  }

  private handleCastMessage(
    cast: string,
    method: unknown,
    params: unknown,
  ): void {
    if (method !== "Page.screencastFrame" || !isRecord(params)) return;
    const { sessionId, data } = params;
    if (typeof sessionId !== "number" || typeof data !== "string") return;
    // Acked at once: the producer, not Chromium, decides which frames wait.
    void this.sessions
      ?.send(cast, "Page.screencastFrameAck", { sessionId })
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
    if (this.deps.isRescaling()) return;
    const scale = this.currentZoom();
    if (this.lastZoom !== null && scale !== this.lastZoom) {
      this.zoomChanged(scale, nowSeconds);
      return;
    }
    this.lastZoom = scale;
    const landed = this.deps.landedSize();
    const width = pagePixels(metadata.deviceWidth / scale, landed?.width);
    const height = pagePixels(metadata.deviceHeight / scale, landed?.height);
    if (width < 1 || height < 1) return;
    if (
      this.awaitsLayout({
        width: Math.round(metadata.deviceWidth),
        height: Math.round(metadata.deviceHeight),
      })
    )
      return;
    if (stamp !== null) {
      this.raiseFloor(stamp);
      this.endRecovery();
      if (this.preStepSeconds !== null && stamp > this.preStepSeconds) {
        this.endPreStep();
      }
    }
    const navigationGeneration = this.stampNavigation();
    const moved = this.movedAtSeconds;
    // An unstamped frame cannot show that it was taken after the move, nor
    // can a stamp within the precision of the move's whole millisecond.
    const showsMove =
      moved === null ||
      (stamp !== null && stamp > moved + STAMP_PRECISION_SECONDS);
    if (showsMove) this.movedAtSeconds = null;
    this.sink?.frame({
      jpeg: Buffer.from(data, "base64"),
      metadata,
      logicalViewport: {
        width,
        height,
        dpr: this.deps.devicePixelRatio(),
      },
      navigationGeneration,
      viewGeneration: this.stampView(
        {
          navigationGeneration,
          width,
          height,
          offsetTop: (metadata.offsetTop * height) / metadata.deviceHeight,
          pageScaleFactor: metadata.pageScaleFactor,
          scrollOffsetX: metadata.scrollOffsetX,
          scrollOffsetY: metadata.scrollOffsetY,
        },
        showsMove,
      ),
    });
  }

  /**
   * The guest is drawn at another scale with the page laid out as it was, so
   * the newest frame's view still maps input. An idle page sends no picture at
   * the new scale by itself.
   */
  rescaled(): void {
    if (this.stopped || this.lastZoom === null) return;
    this.lastZoom = this.currentZoom();
    this.raiseFloor(this.readWallSeconds());
    this.beginRecovery();
    this.restartScreencast();
  }

  /** The page may be laid out at another size, so the newest frame's view maps no input. */
  layoutLost(): void {
    if (this.stopped || this.lastZoom === null) return;
    this.zoomChanged(this.currentZoom(), this.readWallSeconds());
  }

  /**
   * The page zoom moved off the newest frame's: that frame's view no longer
   * maps input, and a fresh picture is taken from a restart, since an idle
   * page sends none on its own.
   */
  private zoomChanged(zoom: number, nowSeconds: number): void {
    this.lastZoom = zoom;
    if (this.view !== null) this.view = { ...this.view, current: false };
    this.raiseFloor(nowSeconds);
    this.beginRecovery();
    this.restartScreencast();
  }

  /**
   * Whether a frame waits for its layout. From the capture's first frame,
   * and from a frame of a new device size, until the guest has committed a
   * frame at that size, none goes out: until then a capture can show the
   * new layout cropped to the old area, or the old area painted and the
   * rest black. Then a fresh cast session takes the picture from a repaint.
   */
  private awaitsLayout(device: ViewportSize): boolean {
    const layout = this.layout;
    if (layout?.kind === "probing") {
      layout.latest = device;
      return true;
    }
    if (
      layout !== null &&
      (layout.kind === "fresh" || sameViewportSize(layout.size, device))
    ) {
      this.layout = { kind: "shown", size: device };
      return false;
    }
    // A press can still be queued against the old picture when the guest resizes.
    if (this.view !== null) this.view = { ...this.view, current: false };
    this.probeLayout(device);
    return true;
  }

  /**
   * Two animation frames in the guest: its layout is committed after them.
   * The hold is the probe's, and ends with it: on its answer or failure
   * here, or wherever it can no longer answer (see {@link endProbe}).
   */
  private probeLayout(size: ViewportSize): void {
    const held = this.layout;
    const probe: LayoutProbe = {
      kind: "probing",
      size,
      latest: size,
      // A repeat probe continues the hold, and the fence it began under.
      priorFence: held?.kind === "probing" ? held.priorFence : this.fence,
    };
    this.layout = probe;
    // A newer size can repeat the probe, but cannot extend the hold.
    this.layoutDeadline ??= setTimeout(() => {
      if (this.endProbe()) this.replaceCast();
    }, LAYOUT_PROBE_LIMIT_MS);
    const sessions = this.sessions;
    const events = this.events;
    const unanswered = (): void => {
      this.layoutCommitted(probe, false);
    };
    // No events session to ask: the probe ends unanswered.
    if (sessions === null || events === null) {
      unanswered();
      return;
    }
    const context = this.textFocusContext;
    void sessions
      .send(events, "Runtime.evaluate", {
        expression: LAYOUT_COMMIT_PROBE,
        awaitPromise: true,
        returnByValue: true,
        ...(context === null ? {} : { contextId: context }),
      })
      .then((result) => {
        this.layoutCommitted(probe, readEvaluatedTrue(result));
      }, unanswered);
  }

  /**
   * The probe answered, `painted` when the document had shown its first
   * paint, or failed; one already ended is ignored.
   */
  private layoutCommitted(probe: LayoutProbe, painted: boolean): void {
    if (this.layout !== probe || this.layoutDeadline === null) return;
    // The viewport moved again while the guest drew: wait for that layout.
    if (!sameViewportSize(probe.latest, probe.size)) {
      this.probeLayout(probe.latest);
      return;
    }
    // A fence the hold began under (a capture joining a recent commit) waits
    // for a first paint the guest can have shown before the capture could
    // hear of it: the probe has seen it.
    if (painted && this.fence !== null && this.fence === probe.priorFence)
      this.liftFence();
    if (this.endProbe()) this.replaceCast();
  }

  private cancelLayoutDeadline(): void {
    if (this.layoutDeadline !== null) clearTimeout(this.layoutDeadline);
    this.layoutDeadline = null;
  }

  /**
   * Lifts the outstanding probe's hold, if there is one: the next cast
   * session starts from a repaint, and its first frame is a new view. The
   * probe's answer, should one still come, finds another layout.
   *
   * While a navigation holds it (see {@link navigationHolds}), the hold is
   * the navigation's: until then a frame can show the old document, or
   * both. Its fence's settle lifts it, and a stop without a commit measures
   * the old document again.
   */
  private endProbe(): boolean {
    this.cancelLayoutDeadline();
    const layout = this.layout;
    if (layout?.kind !== "probing" || this.navigationHolds(layout))
      return false;
    this.layout = { kind: "fresh" };
    return true;
  }

  /**
   * Whether a navigation holds the probe's frames: one in flight, or one
   * committed during the hold whose document has not painted. A fence
   * already up when the hold began (a capture joining a recent commit) does
   * not: its document has painted or will, and the probe measures it.
   */
  private navigationHolds(probe: LayoutProbe): boolean {
    return (
      this.outstanding > 0 ||
      (this.fence !== null && this.fence !== probe.priorFence)
    );
  }

  /**
   * The value the next frame, showing `key`, goes out with; `current` when
   * the frame was taken after every move of the page.
   */
  private stampView(key: FrameView, current: boolean): number {
    const previous = this.view;
    if (
      current &&
      previous !== null &&
      previous.current &&
      sameFrameView(previous.key, key)
    ) {
      return previous.generation;
    }
    const generation = previous === null ? 0 : previous.generation + 1;
    this.view = { key, generation, current };
    return generation;
  }
}

interface ViewportSize {
  readonly width: number;
  readonly height: number;
}

interface LayoutProbe {
  readonly kind: "probing";
  readonly size: ViewportSize;
  latest: ViewportSize;
  /** The document fence already up when the hold began. */
  readonly priorFence: DocumentFence | null;
}

type FrameLayout =
  | { readonly kind: "shown"; readonly size: ViewportSize }
  | LayoutProbe
  | { readonly kind: "fresh" };

/** A hidden guest can stop receiving animation frames even while its debugger answers. */
const LAYOUT_COMMIT_PROBE = `new Promise((resolve) => {
  const done = () => resolve(performance.getEntriesByType("paint").length > 0);
  if (document.hidden) done();
  else requestAnimationFrame(() => requestAnimationFrame(done));
})`;

/**
 * Answers once the document has parsed and drawn two frames. A render- or
 * parser-blocking asset holds both back, an `async` one holds neither.
 */
const DOCUMENT_DRAWN_PROBE = `new Promise((resolve) => {
  const drawn = () => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)));
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", drawn, { once: true });
  else drawn();
})`;

/** Whether a `Runtime.evaluate` answer's value is `true`. */
function readEvaluatedTrue(answer: unknown): boolean {
  return (
    isRecord(answer) && isRecord(answer.result) && answer.result.value === true
  );
}

function sameViewportSize(left: ViewportSize, right: ViewportSize): boolean {
  return left.width === right.width && left.height === right.height;
}

/**
 * What input dispatch maps a frame through, as the host reads a frame's
 * header: its document, CSS viewport size, `offsetTop` scaled to that size,
 * pinch zoom and scroll. The timestamp is not one of them.
 */
interface FrameView {
  readonly navigationGeneration: number;
  readonly width: number;
  readonly height: number;
  readonly offsetTop: number;
  readonly pageScaleFactor: number;
  readonly scrollOffsetX: number;
  readonly scrollOffsetY: number;
}

function sameFrameView(left: FrameView, right: FrameView): boolean {
  return (
    left.navigationGeneration === right.navigationGeneration &&
    left.width === right.width &&
    left.height === right.height &&
    left.offsetTop === right.offsetTop &&
    left.pageScaleFactor === right.pageScaleFactor &&
    left.scrollOffsetX === right.scrollOffsetX &&
    left.scrollOffsetY === right.scrollOffsetY
  );
}

/**
 * The capture's child sessions on one attachment of the guest's debugger,
 * with the commands each has waiting. A retired session is detached once
 * none is, since Chromium answers no pending command of a session it
 * detaches and Electron keeps such a request until the debugger itself
 * detaches. Past {@link RETIRE_WAIT_MAX_MS} (a renderer that never answers)
 * it is detached anyway, and that is logged as a forced retirement.
 */
class CaptureSessions {
  private readonly browserDebugger: BrowserViewDebugger;
  private readonly claim: (sessionId: string) => void;
  /** Each open session's commands not yet answered. */
  private readonly pending = new Map<string, number>();
  /** Retired sessions still waiting on a command, with their limit. */
  private readonly retiring = new Map<string, NodeJS.Timeout>();

  constructor(
    browserDebugger: BrowserViewDebugger,
    claim: (sessionId: string) => void,
  ) {
    this.browserDebugger = browserDebugger;
    this.claim = claim;
  }

  async attach(): Promise<string> {
    const target = await this.browserDebugger.sendCommand(
      "Target.getTargetInfo",
      {},
      undefined,
    );
    const targetId = readTargetId(target);
    if (targetId === null) throw new Error("the guest named no target");
    const attached = await this.browserDebugger.sendCommand(
      "Target.attachToTarget",
      { targetId, flatten: true },
      undefined,
    );
    const sessionId = readSessionId(attached);
    if (sessionId === null) throw new Error("the attach named no session");
    this.claim(sessionId);
    this.pending.set(sessionId, 0);
    return sessionId;
  }

  send(
    sessionId: string,
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    const count = this.pending.get(sessionId);
    if (count === undefined) {
      return Promise.reject(new Error("the capture session is closed"));
    }
    this.pending.set(sessionId, count + 1);
    return this.browserDebugger
      .sendCommand(method, params, sessionId)
      .finally(() => {
        this.settle(sessionId);
      });
  }

  /** The capture is done with the session: detach it once it owes nothing. */
  retire(sessionId: string): void {
    const count = this.pending.get(sessionId);
    if (count === undefined || this.retiring.has(sessionId)) return;
    if (count === 0) {
      this.detach(sessionId);
      return;
    }
    this.retiring.set(
      sessionId,
      setTimeout(() => {
        log.warn("[native-capture] session detached with commands pending", {
          pending: this.pending.get(sessionId) ?? 0,
        });
        this.detach(sessionId);
      }, RETIRE_WAIT_MAX_MS),
    );
  }

  /** Chromium ended the session; nothing it was sent will be answered. */
  forget(sessionId: string): void {
    this.drop(sessionId);
  }

  /** The attachment went with a renewal, and every session with it. */
  abandon(): void {
    for (const limit of this.retiring.values()) clearTimeout(limit);
    this.retiring.clear();
    this.pending.clear();
  }

  private settle(sessionId: string): void {
    const count = this.pending.get(sessionId);
    if (count === undefined) return;
    this.pending.set(sessionId, count - 1);
    if (count === 1 && this.retiring.has(sessionId)) this.detach(sessionId);
  }

  private detach(sessionId: string): void {
    this.drop(sessionId);
    if (!this.browserDebugger.isAttached()) return;
    void this.browserDebugger
      .sendCommand("Target.detachFromTarget", { sessionId }, undefined)
      .catch(() => undefined);
  }

  private drop(sessionId: string): void {
    const limit = this.retiring.get(sessionId);
    if (limit !== undefined) clearTimeout(limit);
    this.retiring.delete(sessionId);
    this.pending.delete(sessionId);
  }
}

function readTargetId(result: unknown): string | null {
  if (!isRecord(result) || !isRecord(result.targetInfo)) return null;
  const { targetId } = result.targetInfo;
  return typeof targetId === "string" ? targetId : null;
}

function readSessionId(result: unknown): string | null {
  if (!isRecord(result)) return null;
  const { sessionId } = result;
  return typeof sessionId === "string" ? sessionId : null;
}

function documentKey(frameId: string, loaderId: string): string {
  return `${frameId} ${loaderId}`;
}

/**
 * The top frame's document in a `Page.getFrameTree` result, and its frame
 * where the document is a page of its own, not a blank one.
 */
function readTopDocument(
  result: unknown,
): { readonly document: string; readonly frameId: string | null } | null {
  if (!isRecord(result) || !isRecord(result.frameTree)) return null;
  const frame = result.frameTree.frame;
  if (!isRecord(frame)) return null;
  const { id, loaderId, url } = frame;
  if (typeof id !== "string" || typeof loaderId !== "string") return null;
  const page =
    typeof url === "string" && url !== "" && !url.startsWith("about:blank");
  return { document: documentKey(id, loaderId), frameId: page ? id : null };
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

/** `measured` as whole page pixels: `landed` when it is that but for rounding. */
function pagePixels(measured: number, landed: number | undefined): number {
  return landed !== undefined && Math.abs(measured - landed) <= 1
    ? landed
    : Math.round(measured);
}
