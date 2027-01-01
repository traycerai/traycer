import { recordFrameTap } from "../manager/browser-view-popup-gesture";
import { guestCdpResult } from "@traycer/protocol/host/browser/connector-guest-policy";
import type { MouseInputEvent, Point, WebFrameMain } from "electron";
import { config } from "../../../config";
import type {
  GuestEmbedAgain,
  GuestEmbedAnswer,
} from "../../../ipc-contracts/guest-embed-channel";
import type {
  BrowserCdpCommand,
  BrowserCdpError,
  BrowserCdpResult,
  BrowserCdpTarget,
} from "@traycer/protocol/host/browser/contracts";
import {
  NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE,
  type BrowserCdpTextEditOperation,
} from "@traycer/protocol/host/browser/cdp-contracts";
import {
  browserFieldReaderSampleSchema,
  type BrowserFieldReaderSample,
} from "@traycer/protocol/host/browser/field-reader";
import type {
  BrowserViewDebugger,
  BrowserViewWebContents,
} from "../browser-view-port";
import { describeLogError, log } from "../../app/logger";
import { dispatchCuratedCdp } from "@traycer/protocol/host/browser/cdp-dispatch";
import { untilAborted } from "@traycer-clients/shared/auth/request-abort";
import { z } from "zod";
import {
  BrowserFrameRoutes,
  type ResolvedTargetRoute,
} from "./browser-frame-routes";
import {
  BrowserPointerFrames,
  sessionPoint,
  type PointerFrameInput,
  type PointerFramePlan,
  type PointerFrameSend,
  type PointerFrameSession,
} from "./browser-pointer-frames";
import {
  DesktopTouchFrames,
  mapTouchPointsForDispatch,
  wheelScaleOf,
  type DesktopTouchEmbed,
  type DesktopTouchInput,
  type DesktopTouchPlan,
  type DesktopTouchPoint,
} from "./desktop-touch-frames";
import { UNUSED_TOUCH_ID } from "./touch-fingers";
import {
  DesktopTouchZoom,
  type DesktopTouchDispatchOutcome,
  type DesktopTouchZoomObserverSink,
} from "./desktop-touch-zoom";
import {
  DesktopTouchGestures,
  type DesktopTouchGesturesObserverSink,
} from "./desktop-touch-gestures";
import { DesktopZoomedDrag } from "./desktop-zoomed-drag";
import { registerClosedFrames } from "./browser-closed-frames";
import {
  askGuestForEmbed,
  embedTargetId,
  embeddedFrameIds,
  hasForeignFrame,
} from "./guest-embed-question";
import { FieldReports } from "./field-reports";
import {
  TEXT_NOT_TYPED_MESSAGE,
  TypedWord,
  type TypedKey,
  caretAfterKeys,
} from "./typed-word";
import { isViewerWheel } from "./viewer-wheel";
import { RefusedTap, type RefusedTapClick } from "./refused-tap";
import { windowTouchOf } from "./window-touch";
import { UnansweredInput } from "./unanswered-input";
import { FileChooserInterception } from "./file-chooser-interception";
import { isRecord, recordValue, stringValue } from "../guards";
import { isNear } from "../manager/browser-view-mouse-aim";
import {
  type BrowserInputDispatch,
  inheritInputDeadline,
  remainingInputTime,
} from "../manager/browser-input-turn";

const INPUT_RESET_MESSAGE = "The tab's input was reset before this was sent.";
const FRESH_VISIT_WORLD = "traycerFreshVisit";
const BACKSPACE_KEY_CODE = 8;
/** The scale a page's viewport tag asks for, or null when it names none. */
const READ_INITIAL_SCALE = `(() => {
  const tag = [...document.querySelectorAll('meta[name="viewport" i]')].at(-1);
  const named = /initial-scale\\s*=\\s*([\\d.]+)/i.exec(tag?.content ?? "");
  return named === null ? null : Number(named[1]);
})()`;
const SET_DEVICE_METRICS = "Emulation.setDeviceMetricsOverride";
const CLEAR_DEVICE_METRICS = "Emulation.clearDeviceMetricsOverride";

interface BrowserDebugSessionOptions {
  readonly webContents: BrowserDebugWebContents;
  readonly onDetached: (reason: string) => void;
  /**
   * Whether a click on a file input should open NO OS picker right now. True
   * while nobody can see the tab: the picker is window-modal over the app and
   * only a person can close it. False while the
   * tab is on screen, where the person at the tile still gets the picker.
   */
  readonly interceptFileChooser: () => boolean;
  /** Whether a navigation of the tab to another document has yet to end. */
  readonly isPageChanging: () => boolean;
}

interface CdpEvent {
  readonly method: string;
  readonly params: Record<string, unknown>;
  readonly sessionId: string | undefined;
}

export interface BrowserFieldEditResult {
  readonly outcome: "applied" | "target-changed";
  readonly sample: BrowserFieldReaderSample | null;
  readonly compositionNotSent?: true;
}

type BrowserFieldEditHandler = (
  operation: BrowserCdpTextEditOperation,
  ensureAllowed: () => void,
  withFocus: BrowserInputDispatch,
) => Promise<BrowserFieldEditResult>;

export interface BrowserViewportDensityOverride {
  readonly width: number;
  readonly height: number;
  readonly deviceScaleFactor: number;
  readonly scale: number;
  /** How much the window enlarges the page's box, its own zoom left out. */
  readonly boxScale: number;
}

/** One consumer's claim on the guest's attached debugger. */
export interface BrowserDebugLease {
  /** Attaches, and for a full lease enables the CDP domains; resolves once live. */
  ready(): Promise<void>;
  /** Idempotent. The last release detaches the debugger. */
  release(): void;
}

/** `sessionId` is an embedded page's, or undefined for the tab's own. */
type BindingCalledListener = (
  params: Record<string, unknown>,
  sessionId: string | undefined,
) => void;

/** `refusal` is read as the press is sent: a reason it gives drops the click. */
type LongPressContextMenuDispatcher = (
  clientX: number,
  clientY: number,
  issuedAt: number,
  refusal: () => string | null,
) => Promise<void>;

/**
 * How long a finger waits for one on another tab of its window: through an
 * ordinary swipe there on a busy page, and no longer than a tap still makes
 * sense. A page that hangs keeps the window's touch for as long as it does.
 */
const OTHER_TAB_WAIT_MS = 1_500;

/**
 * How long a page that answers may take to hear a touch end, the time to draw a
 * tab that nobody sees included. After that the next one to want the window's
 * touch asks again.
 */
const SETTLE_TOUCH_MS = 2_000;

/**
 * Chromium tells that a session has ended while it still takes it apart, and
 * promises settle before that call returns. A command for the session, or a
 * detach, crashes the app from there.
 */
const untilChromiumReturns = (): Promise<void> =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

type DispatchTouchCommand = Extract<
  BrowserCdpCommand,
  { readonly kind: "cdpDispatchTouchEvent" }
>;

export class BrowserDebugSession {
  private readonly webContents: BrowserDebugWebContents;
  private readonly onDetached: (reason: string) => void;
  private readonly interceptFileChooser: () => boolean;
  /**
   * While true Chromium holds back every command the tab's page answers, until
   * its next document is there. Input is not held. Read it right before each
   * question: one sent earlier still gets its answer.
   */
  readonly isPageChanging: () => boolean;
  readonly typedWord = new TypedWord();
  readonly fieldReports = new FieldReports();
  private readonly fileChooser: FileChooserInterception;
  private readonly frameRoutes: BrowserFrameRoutes;
  private readonly pointerFrames: BrowserPointerFrames;
  /** Looks up a viewer's wheel turn: its questions end with their page. */
  private readonly wheelFrames: BrowserPointerFrames;
  /** The person's own, apart from the pages an agent presses in. */
  private readonly personFrames: BrowserPointerFrames;
  private readonly touchFrames: DesktopTouchFrames;
  private readonly refusedTap = new RefusedTap();
  private readonly touchZoom: DesktopTouchZoom;
  private readonly touchGestures: DesktopTouchGestures;
  private readonly zoomedDrag: DesktopZoomedDrag;
  private readonly unansweredInput: UnansweredInput;
  private contextMenuDispatcher: LongPressContextMenuDispatcher | null = null;
  private readonly bindingCalledListeners = new Set<BindingCalledListener>();
  private readonly physicalRetireListeners = new Set<() => void>();
  private readonly mutationRetireListeners = new Set<() => void>();
  private readonly messageListener = (...args: unknown[]) => {
    this.handleDebuggerMessage(args);
  };
  private readonly detachListener = (...args: unknown[]) => {
    this.handleDebuggerDetach(args);
  };
  private enabled = false;
  private leases = 0;
  /** Leases on the attachment alone: they keep it, and enable nothing. */
  private bareLeases = 0;
  /** Child sessions a remote capture attached for itself, until each detaches. */
  private readonly claimedSessionIds = new Set<string>();
  private enablePromise: Promise<void> | null = null;
  private attachedBySession = false;
  private listening = false;
  private listeningDebugger: BrowserViewDebugger | null = null;
  private disposed = false;
  private attachmentGeneration = 0;
  private attachmentEnd = new AbortController();
  /** Aborted as the document a session shows goes; the tab's is undefined. */
  private readonly documentEnds = new Map<
    string | undefined,
    AbortController
  >();
  private readonly sessionEnd = new AbortController();
  /** True only inside a renewal's own detach. */
  private renewing = false;
  /** Renewals so far: an input issued before the latest one is never sent. */
  private inputResets = 0;
  /** A renewal that waits for the page to let go of a finger. */
  private renewalWait: Promise<void> | null = null;
  /**
   * The page's device-metrics override as a curated command last set it,
   * until it is cleared or the last lease goes. A detach takes the override
   * off the page; the next enable puts it back.
   */
  private deviceMetricsOverride: Record<string, unknown> | null = null;
  private viewportDensityOverride: BrowserViewportDensityOverride | null = null;
  /**
   * The density this attachment is known to have, and the one on its way. A set
   * is told by its object, so a new value is never taken for the confirmed one.
   */
  private viewportDensityApplied: BrowserViewportDensityOverride | null = null;
  private viewportDensityPending: {
    readonly override: BrowserViewportDensityOverride;
    readonly promise: Promise<void>;
  } | null = null;
  private touchStartHold: Promise<void> | null = null;
  /**
   * The last key sent went down, and its letter may follow. If the page refused
   * the key, Blink drops the next character that comes, whichever it is.
   */
  private isLetterDue = false;
  /**
   * A clear of the phone density failed on a live attachment, so the page may
   * still carry it. The next clear, a disposal or the last lease's release
   * sends it again.
   */
  private viewportDensityClearOwed = false;
  private touchEmulation = false;
  private touchRevision = 0;
  private touchApplied: boolean | null = null;
  private touchPending: { enabled: boolean; promise: Promise<void> } | null =
    null;
  private fieldEditHandler: BrowserFieldEditHandler | null = null;
  private holdDrawn: (() => { release(): void }) | null = null;
  private isSettlingTouch = false;
  /** Sets of the override issued so far, numbered from 1 in issue order. */
  private deviceMetricsSetsIssued = 0;
  /**
   * A set that succeeds is recorded only if it was issued after this one:
   * the newest recorded, or the newest issued when the override was last
   * forgotten. Chromium applies one client's commands in issue order, and a
   * set it refused changed nothing.
   */
  private deviceMetricsRecordAfter = 0;
  private readonly renewedListeners = new Set<(attached: boolean) => void>();
  private readonly documentsGoneListeners = new Set<
    (sessionId: string | undefined, contextId: number | null) => void
  >();

  constructor(options: BrowserDebugSessionOptions) {
    this.webContents = options.webContents;
    this.onDetached = options.onDetached;
    this.interceptFileChooser = options.interceptFileChooser;
    this.isPageChanging = options.isPageChanging;
    this.unansweredInput = new UnansweredInput(options.webContents);
    this.fileChooser = new FileChooserInterception({
      live: () => this.isAttached(),
      desired: () => this.interceptsFileChooser(),
      send: (enabled) =>
        this.webContents.debugger.sendCommand(
          "Page.setInterceptFileChooserDialog",
          { enabled },
          undefined,
        ),
    });
    this.frameRoutes = new BrowserFrameRoutes({
      browserDebugger: () => this.webContents.debugger,
      isAttached: () => this.isAttached(),
      isReady: () => this.isReady(),
      generation: () => this.attachmentGeneration,
      send: (method, params, sessionId) =>
        this.sendCommand(method, params, sessionId),
      raceWithSessionEnd: <T>(work: Promise<T>, message: string) =>
        this.raceWithDebugSessionEnd(work, message),
      attachmentEnd: () => this.attachmentEnd.signal,
      interceptFileChooser: () => this.interceptsFileChooser(),
    });
    const framePort = {
      send: (
        method: string,
        params: Record<string, unknown>,
        sessionId: string | undefined,
      ) => this.sendToDocument(method, params, sessionId),
      frameSession: (
        frameId: string,
        parentFrameId: string,
        withinSessionId: string | undefined,
      ) =>
        this.outOfProcessFrameSession(frameId, parentFrameId, withinSessionId),
      embedZoom: () => this.embedZoom(),
    };
    this.pointerFrames = new BrowserPointerFrames(framePort);
    this.personFrames = new BrowserPointerFrames(framePort);
    const documentPort: typeof framePort = {
      ...framePort,
      send: (method, params, sessionId) =>
        this.askDocument(method, params, sessionId),
    };
    this.wheelFrames = new BrowserPointerFrames(documentPort);
    this.touchFrames = new DesktopTouchFrames({
      ...documentPort,
      isPageChanging: this.isPageChanging,
      embedAt: (point) => this.embedAt(point),
      windowTouch: () => windowTouchOf(this.webContents),
      settleTouch: () => {
        void this.settleTouch();
      },
      enterEmbed: (sessionId) => {
        this.touchGestures.installInEmbed(sessionId);
      },
    });
    this.touchZoom = new DesktopTouchZoom({
      isReady: () => this.isReady(),
      isTouchApplied: () => this.isTouchApplied(),
      sendCommand: (method, params, sessionId) =>
        this.askDocument(method, params, sessionId),
      readViewportMetrics: () =>
        this.touchFrames.readViewportMetrics(undefined),
      onBindingCalled: (listener) => this.onBindingCalled(listener),
      cancelTouch: (sessionId) => this.touchFrames.sendCancel(sessionId),
      isEmbedPinchFree: () => this.touchFrames.isEmbedPinchFree(),
      hasEmbedKept: () => this.touchFrames.hasEmbedKept(),
      hasTabScrolled: () => this.touchFrames.hasTabScrolled(),
      onRenewed: (listener) => this.onRenewed(listener),
      now: () => Date.now(),
    });
    this.touchGestures = new DesktopTouchGestures({
      isReady: () => this.isReady(),
      isTouchApplied: () => this.isTouchApplied(),
      sendCommand: (method, params, sessionId) =>
        this.refusalWhileChanging(method, sessionId) ??
        (method === "Input.dispatchTouchEvent"
          ? this.touchFrames.sendTapStep(
              params,
              sessionId,
              this.frameRoutes.pageOf(sessionId),
            )
          : this.sendCommand(method, params, sessionId)),
      readPageScale: () => this.readPageScale(),
      readDensityScale: () => this.currentViewportDensityScale(),
      pictureWidth: () => this.viewportDensityOverride?.width ?? 0,
      embedZoom: () => this.embedZoom(),
      triggerContextMenuClick: async (clientX, clientY, issuedAt, refusal) => {
        if (this.contextMenuDispatcher !== null) {
          await this.contextMenuDispatcher(clientX, clientY, issuedAt, refusal);
          return;
        }
        if (issuedAt !== this.inputResets || refusal() !== null) return;
        await this.sendCommand(
          "Input.dispatchMouseEvent",
          {
            type: "mousePressed",
            x: clientX,
            y: clientY,
            button: "right",
            buttons: 2,
            clickCount: 1,
          },
          undefined,
        );
        await this.sendCommand(
          "Input.dispatchMouseEvent",
          {
            type: "mouseReleased",
            x: clientX,
            y: clientY,
            button: "right",
            buttons: 0,
            clickCount: 1,
          },
          undefined,
        );
      },
      onBindingCalled: (listener) => this.onBindingCalled(listener),
      onDocumentsGone: (listener) => {
        this.documentsGoneListeners.add(listener);
        return () => {
          this.documentsGoneListeners.delete(listener);
        };
      },
      onRenewed: (listener) => this.onRenewed(listener),
      now: () => Date.now(),
    });
    this.zoomedDrag = new DesktopZoomedDrag({
      isTouchApplied: () => this.isTouchApplied(),
      sendCommand: (method, params, sessionId) =>
        this.askDocument(method, params, sessionId),
      readViewportMetrics: (sessionId) =>
        this.touchFrames.readViewportMetrics(sessionId),
      cancelTouch: (sessionId) => this.touchFrames.sendCancel(sessionId),
      liftTouch: (sessionId, seconds) =>
        this.touchFrames.sendLift(sessionId, seconds),
      scrollsEmbed: () => this.touchFrames.scrollsEmbed(),
      handToPinch: () => {
        this.touchZoom.takeGesture();
      },
      reportGlide: (active) => {
        this.touchGestures.setGliding(active);
      },
      onRenewed: (listener) => this.onRenewed(listener),
      now: () => Date.now(),
    });
  }

  setLongPressContextMenuDispatcher(
    dispatcher: LongPressContextMenuDispatcher | null,
  ): void {
    this.contextMenuDispatcher = dispatcher;
  }

  subscribeTouchZoom(sink: DesktopTouchZoomObserverSink): () => void {
    return this.touchZoom.subscribe(sink);
  }

  subscribeTouchGestures(sink: DesktopTouchGesturesObserverSink): () => void {
    return this.touchGestures.subscribe(sink);
  }

  notifyTouchScrollStarted(): void {
    this.touchFrames.noteScroll();
  }

  /** As `notifyTouchScrollStarted`, but only where no style refuses it. */
  notifyTouchScrollStepped(): void {
    this.touchFrames.noteScrollStep();
  }

  notifyTouchNavigationStarted(): void {
    this.touchZoom.navigationStarted();
    this.touchGestures.navigationStarted();
    this.zoomedDrag.navigationStarted();
    this.touchFrames.navigationStarted();
  }

  /** `hold` keeps the tab drawn, seen or not, until it is released. */
  setDrawnHold(hold: () => { release(): void }): void {
    this.holdDrawn = hold;
  }

  /** The tab shows another document, and none of its embedded pages is left. */
  notifyDocumentCommitted(): void {
    this.typedWord.pageGone();
    this.touchGestures.documentCommitted();
    this.refusedTap.forget();
    for (const sessionId of Array.from(this.documentEnds.keys()))
      this.endDocument(sessionId);
    void this.touchFrames.cancelActiveTouch();
    this.touchFrames.forgetCount();
  }

  private endDocument(sessionId: string | undefined): void {
    this.documentEnds.get(sessionId)?.abort();
    this.documentEnds.delete(sessionId);
  }

  private documentEnd(sessionId: string | undefined): AbortSignal {
    const end = this.documentEnds.get(sessionId) ?? new AbortController();
    this.documentEnds.set(sessionId, end);
    return end.signal;
  }

  /**
   * Waits for an answer until the document it is asked of is gone: Chromium
   * then never answers a touch, nor a wheel turn.
   */
  private untilDocumentEnds<T>(
    answer: Promise<T>,
    sessionId: string | undefined,
  ): Promise<T> {
    return untilEnded(
      answer,
      this.documentEnd(sessionId),
      NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE,
    );
  }

  /**
   * Gets the tab's fingers that are up counted off in Chromium where nothing
   * else does: their debugger left before the page had answered, or nobody
   * draws the tab, and Chromium keeps every touch step until it is drawn.
   */
  private async settleTouch(): Promise<void> {
    if (this.isSettlingTouch || this.disposed || !this.touchFrames.owesTouch())
      return;
    this.isSettlingTouch = true;
    const lease =
      this.leases + this.bareLeases === 0 ? this.acquireBare() : null;
    let attachment: number | null = null;
    try {
      await this.attachWhileLeased();
      attachment = this.attachmentGeneration;
      await this.settleTouchOnPage();
    } catch (error) {
      if (isDocumentChanged(error)) this.touchFrames.forgetCount();
      else
        log.debug("[browser-view] touch not settled", {
          error: describeLogError(error),
        });
    }
    await untilChromiumReturns();
    const hasDebuggerLeft =
      attachment !== null && attachment !== this.attachmentGeneration;
    lease?.release();
    this.isSettlingTouch = false;
    if (hasDebuggerLeft) void this.settleTouch();
  }

  private async settleTouchOnPage(): Promise<void> {
    const frameId = this.touchFrames.countedPage();
    // Its own session: none of the tab's others has to be there.
    const sessionId =
      frameId === undefined ? undefined : await this.attachToFrame(frameId);
    const ask = (
      method: string,
      params: Record<string, unknown>,
    ): Promise<unknown> =>
      this.raceWithDebugSessionEnd(
        this.untilDocumentEnds(
          this.webContents.debugger.sendCommand(method, params, sessionId),
          sessionId,
        ),
        "Browser debugger detached during command",
      );
    let drawn: { release(): void } | null = null;
    let isOver = false;
    const over = Promise.withResolvers<void>();
    let timer: NodeJS.Timeout | undefined;
    try {
      // Chromium answers all touch in the window in its order. A step that a
      // page keeps while it hangs would hold up every other tab's.
      await ask("Page.getLayoutMetrics", {});
      drawn = this.holdDrawn?.() ?? null;
      timer = setTimeout(over.resolve, SETTLE_TOUCH_MS);
      await Promise.race([
        this.touchFrames.settle(async (step) => {
          // The next attempt may be under way.
          if (isOver) throw new Error("The touch is settled anew.");
          await ask("Input.dispatchTouchEvent", { ...step });
        }),
        over.promise,
      ]);
    } finally {
      isOver = true;
      clearTimeout(timer);
      await untilChromiumReturns();
      drawn?.release();
      if (
        sessionId !== undefined &&
        this.claimedSessionIds.has(sessionId) &&
        this.isAttached()
      )
        void this.webContents.debugger
          .sendCommand("Target.detachFromTarget", { sessionId }, undefined)
          .catch(() => undefined);
    }
  }

  /** Fails as a changed document does when the frame is gone. */
  private async attachToFrame(frameId: string): Promise<string> {
    const attachment = this.attachmentGeneration;
    const reply = await this.raceWithDebugSessionEnd(
      this.webContents.debugger.sendCommand(
        "Target.attachToTarget",
        { targetId: frameId, flatten: true },
        undefined,
      ),
      "Browser debugger detached during command",
    ).catch((error: unknown) => {
      if (attachment !== this.attachmentGeneration) throw error;
      return null;
    });
    const sessionId = stringValue(recordValue(reply)?.sessionId);
    if (sessionId === null)
      throw new Error(NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE);
    this.claimSession(sessionId);
    return sessionId;
  }

  /** Fails at once what the page could answer only when it is gone. */
  private refusalWhileChanging(
    method: string,
    sessionId: string | undefined,
  ): Promise<never> | null {
    return sessionId === undefined &&
      !method.startsWith("Input.") &&
      this.isPageChanging()
      ? Promise.reject(new Error("The page is changing."))
      : null;
  }

  private askDocument(
    method: string,
    params: Record<string, unknown>,
    sessionId: string | undefined,
  ): Promise<unknown> {
    return (
      this.refusalWhileChanging(method, sessionId) ??
      this.sendToDocument(method, params, sessionId)
    );
  }

  /** An unanswered question ends with the page it is about, or the session. */
  private askForEmbed(
    page: WebFrameMain,
    point: Point,
    again: GuestEmbedAgain | null,
  ): Promise<GuestEmbedAnswer> {
    const { answer, stop } = askGuestForEmbed(
      this.webContents,
      page,
      point,
      again,
    );
    return this.raceWithDebugSessionEnd(
      this.untilDocumentEnds(answer, undefined),
      "Browser debugger detached during command",
    ).finally(stop);
  }

  /** Whether a page of another process is at `point`, asked past the debugger. */
  private async isEmbedAt(point: Point): Promise<boolean> {
    const { mainFrame } = this.webContents;
    if (mainFrame === undefined || mainFrame === null) return true;
    if (!hasForeignFrame(mainFrame)) return false;
    return (await this.askForEmbed(mainFrame, point, null)).isEmbed;
  }

  /**
   * The page of another process at `point`, found while the tab's own page
   * answers the debugger nothing: its preload and the browser itself still do.
   */
  private async embedAt(
    point: Point,
  ): Promise<DesktopTouchEmbed | "unknown" | null> {
    const { mainFrame } = this.webContents;
    if (mainFrame === undefined || mainFrame === null) return "unknown";
    if (!hasForeignFrame(mainFrame)) return null;
    const before = embeddedFrameIds(mainFrame);
    const { id, isEmbed, place } = await this.askForEmbed(
      mainFrame,
      point,
      null,
    );
    if (!isEmbed) return null;
    if (place === null) return "unknown";
    // Once the page is gone, its frames can't be read any more.
    const [own, all] = await this.untilDocumentEnds(
      Promise.all([
        this.sendCommand("Target.getTargetInfo", {}, undefined),
        this.sendCommand("Target.getTargets", {}, undefined),
      ]),
      undefined,
    );
    const pageId = stringValue(
      recordValue(recordValue(own)?.targetInfo)?.targetId,
    );
    if (pageId === null || !this.frameRoutes.recordRootFrame(pageId))
      return "unknown";
    const frameId = embedTargetId(
      mainFrame,
      before,
      place,
      pageId,
      recordValue(all)?.targetInfos,
    );
    if (frameId === null) return "unknown";
    const session = await this.outOfProcessFrameSession(
      frameId,
      pageId,
      undefined,
    );
    if (session === null) return "unknown";
    return {
      frameId,
      session,
      place,
      placeNow: async (mayHaveScrolled) => {
        const again = { id, mayHaveScrolled };
        try {
          return (await this.askForEmbed(mainFrame, point, again)).place;
        } catch {
          return null;
        }
      },
    };
  }

  private sendToDocument(
    method: string,
    params: Record<string, unknown>,
    sessionId: string | undefined,
  ): Promise<unknown> {
    const answer =
      method === "Input.dispatchTouchEvent"
        ? this.sendTouchStep(method, params, sessionId)
        : this.sendCommand(method, params, sessionId);
    // An embedded page can take its session with it, and every answer.
    return sessionId !== undefined || method.startsWith("Input.")
      ? this.untilDocumentEnds(answer, sessionId)
      : answer;
  }

  /** A renewal waits for the page's answer, so it does not end one. */
  private async sendTouchStep(
    method: string,
    params: Record<string, unknown>,
    sessionId: string | undefined,
  ): Promise<unknown> {
    if (!this.isReady()) throw new Error("Browser debugger is not ready.");
    return this.sendToTab(method, params, sessionId);
  }

  notifyTouchNavigationSettled(): void {
    this.touchZoom.navigationSettled();
    this.touchGestures.navigationSettled();
  }

  /**
   * Only while someone drives the tab through this session: with no lease
   * left the setting comes off, which is what hands a debugger another
   * consumer attached back the way it was found.
   */
  private interceptsFileChooser(): boolean {
    return this.leases > 0 && this.interceptFileChooser();
  }

  isAttached(): boolean {
    if (this.disposed) return false;
    const browserDebugger = this.liveDebugger();
    return browserDebugger !== null && browserDebugger.isAttached();
  }

  isReady(): boolean {
    return this.enabled && this.renewalWait === null && this.isAttached();
  }

  /** Which attachment this is; a re-attach starts a new one. */
  attachment(): number {
    return this.attachmentGeneration;
  }

  /**
   * Whether the debugger's `detach` event now is a renewal's own, which a
   * consumer listening on the debugger directly reads as no detach at all.
   */
  isRenewing(): boolean {
    return this.renewing;
  }

  /**
   * Read when a command arrives, before anything it waits on, and handed to
   * `dispatchAround`: one issued before a renewal is refused, however long
   * its preparation took.
   */
  inputResetCount(): number {
    return this.inputResets;
  }

  /**
   * After each renewal that detached: `attached` says whether the fresh
   * attachment came up. Without it, whatever lived on the old one is gone
   * for good.
   */
  onRenewed(listener: (attached: boolean) => void): () => void {
    this.renewedListeners.add(listener);
    return () => {
      this.renewedListeners.delete(listener);
    };
  }

  /**
   * Drops this session's attachment and takes a fresh one, keeping every
   * lease. Input Chromium still holds for the old client - a hit test it is
   * resolving, a wheel waiting on its visual-state callback - is bound to
   * that client and goes with it, so none of it lands after input sent from
   * here on. Commands in flight fail as detached; a full lease's `ready`
   * waits for the domains to come back, which is what orders later commands
   * after the renewal. What lives on the attachment and not on a lease goes
   * as a detach takes it: the session reports one.
   *
   * With a touch step the page has not answered, the fresh attachment waits
   * for it, and every lease's `ready` with it. Nothing else in flight does.
   */
  renewAttachment(): void {
    if (this.disposed) return;
    // Counted even with nothing to detach: an input still being prepared was
    // issued before the fault, and must not be sent after it.
    this.inputResets += 1;
    this.typedWord.touched();
    if (!this.attachedBySession || !this.isAttached()) return;
    if (this.renewalWait !== null) return;
    // What the tab's touch and layout were last asked for is put back later.
    this.touchRevision += 1;
    this.failCommandsInFlight();
    // While the page can still be told.
    this.touchGestures.dropHandleDrag();
    const letGo = this.touchFrames.letGo();
    if (letGo === null) {
      this.replaceAttachment();
      return;
    }
    this.touchZoom.resetAttachment();
    this.touchGestures.resetAttachment();
    this.zoomedDrag.resetAttachment();
    const renew = (): void => {
      if (this.renewalWait !== wait) return;
      this.renewalWait = null;
      // Whatever else ended the attachment has done the renewal's work.
      if (this.isAttached()) this.replaceAttachment();
    };
    const wait = this.raceWithAttachmentEnd(
      letGo,
      "Browser debugger detached before its renewal",
    ).then(renew, renew);
    this.renewalWait = wait;
  }

  private replaceAttachment(): void {
    const browserDebugger = this.webContents.debugger;
    this.stopListening();
    this.resetDetachedState();
    this.fileChooser.reset();
    this.renewing = true;
    try {
      this.detachOwnedDebugger(browserDebugger);
    } catch (err) {
      log.warn("[browser-view] debugger detach for renewal failed", {
        error: describeLogError(err),
      });
    } finally {
      this.renewing = false;
    }
    this.onDetached("Debugger renewed after an input fault");
    const attached =
      this.leases > 0 ? this.enableWhileLeased() : this.attachWhileLeased();
    // A failure is logged where it happens; the next lease tries again.
    attached.catch(() => undefined);
    const renewed = this.isAttached();
    for (const listener of Array.from(this.renewedListeners)) listener(renewed);
  }

  /** Retire a stalled attachment only when this observer is its sole user. */
  renewIfSoleLease(): void {
    try {
      if (
        this.disposed ||
        this.leases !== 1 ||
        this.bareLeases !== 0 ||
        !this.attachedBySession ||
        !this.isAttached()
      )
        return;
      this.renewAttachment();
    } catch (error) {
      log.warn("[browser-view] stalled field reader could not renew", {
        error: describeLogError(error),
      });
    }
  }

  /**
   * A reader STOP is safe to forget only when it succeeds or its actual
   * debugger attachment ends. A logical lease release can leave an external
   * debugger attached, so it must not settle this fence.
   */
  stopFieldReader(contextId: number, expression: string): Promise<void> {
    return new Promise<void>((resolve) => {
      let settled = false;
      let attachedDebugger: BrowserViewDebugger | null = null;
      const attachmentGone = (): boolean => {
        try {
          return (
            this.webContents.isDestroyed() ||
            (attachedDebugger !== null && !attachedDebugger.isAttached())
          );
        } catch {
          return false;
        }
      };
      const finish = (): void => {
        if (settled) return;
        settled = true;
        this.physicalRetireListeners.delete(finish);
        try {
          attachedDebugger?.off("detach", finish);
        } catch {
          // The guest may already have destroyed its debugger.
        }
        resolve();
      };
      this.physicalRetireListeners.add(finish);
      try {
        attachedDebugger = this.listeningDebugger ?? this.liveDebugger();
        if (attachedDebugger !== null) attachedDebugger.on("detach", finish);
        if (attachedDebugger === null || !attachedDebugger.isAttached()) {
          finish();
          return;
        }
      } catch {
        if (attachmentGone()) finish();
        return;
      }
      if (attachmentGone()) {
        finish();
        return;
      }
      try {
        if (!this.isReady()) return;
        const debuggerForStop = attachedDebugger;
        if (debuggerForStop === null) return;
        void debuggerForStop
          .sendCommand("Runtime.evaluate", { contextId, expression }, undefined)
          .then(
            (response) => {
              if (
                isRecord(response) &&
                response.exceptionDetails === undefined &&
                isRecord(response.result)
              )
                finish();
            },
            () => {
              if (attachmentGone()) finish();
            },
          );
      } catch {
        if (attachmentGone()) finish();
      }
    });
  }

  private notePhysicalAttachmentRetired(): void {
    for (const listener of Array.from(this.physicalRetireListeners)) listener();
  }

  private retireMutations(listeners: readonly (() => void)[]): void {
    for (const listener of listeners) listener();
  }

  private detachOwnedDebugger(browserDebugger: BrowserViewDebugger): void {
    const pending = Array.from(this.mutationRetireListeners);
    browserDebugger.detach();
    this.retireMutations(pending);
    this.notePhysicalAttachmentRetired();
  }

  /** Chromium never answers some input whose document goes; this does. */
  private sendToTab(
    method: string,
    params: Record<string, unknown>,
    sessionId: string | undefined,
  ): Promise<unknown> {
    const send = (): Promise<unknown> =>
      this.webContents.debugger.sendCommand(method, params, sessionId);
    return method.startsWith("Input.")
      ? this.unansweredInput.settled(send)
      : send();
  }

  /** Internal desktop consumers share this attachment owner. */
  async sendCommand(
    method: string,
    params: Record<string, unknown>,
    sessionId: string | undefined,
  ): Promise<unknown> {
    if (!this.isReady()) {
      throw new Error("Browser debugger is not ready.");
    }
    try {
      return await this.raceWithAttachmentEnd(
        this.sendToTab(method, params, sessionId),
        "Browser debugger detached during command",
      );
    } finally {
      this.stopListeningIfIdle();
    }
  }

  /** Sends every key before it returns: a busy page then takes them together. */
  async pressKeys(
    keys: readonly TypedKey[],
    sessionId: string | undefined,
  ): Promise<void> {
    if (!this.isReady()) throw new Error("Browser debugger is not ready.");
    const browserDebugger = this.webContents.debugger;
    const answers = keys.map((key) =>
      browserDebugger.sendCommand("Input.dispatchKeyEvent", key, sessionId),
    );
    await this.untilDocumentEnds(
      this.raceWithAttachmentEnd(
        Promise.all(answers),
        "Browser debugger detached during command",
      ),
      sessionId,
    );
  }

  /** A mutator remains live until its raw answer or physical attachment end. */
  async sendMutatingCommand(
    method: string,
    params: Record<string, unknown>,
    sessionId: string | undefined,
  ): Promise<unknown> {
    if (!this.isReady()) throw new Error("Browser debugger is not ready.");
    const browserDebugger = this.webContents.debugger;
    try {
      return await new Promise((resolve, reject) => {
        let settled = false;
        const finish = (complete: () => void): void => {
          if (settled) return;
          settled = true;
          this.mutationRetireListeners.delete(retired);
          try {
            browserDebugger.off("detach", onDetach);
          } catch {
            // A destroyed guest has already removed its listeners.
          }
          complete();
        };
        const retired = (): void =>
          finish(() =>
            reject(new Error("Browser debugger detached during command")),
          );
        const onDetach = (): void => {
          try {
            if (!browserDebugger.isAttached()) retired();
          } catch {
            // An unverified detach is not proof that this command is gone.
          }
        };
        this.mutationRetireListeners.add(retired);
        try {
          browserDebugger.on("detach", onDetach);
          void this.sendToTab(method, params, sessionId).then(
            (value) => finish(() => resolve(value)),
            (error: unknown) => finish(() => reject(error)),
          );
        } catch (error) {
          finish(() => reject(error));
        }
      });
    } finally {
      this.stopListeningIfIdle();
    }
  }

  /**
   * Brings the attached debugger's chooser interception in line with
   * `interceptFileChooser`. Called on every edge of the tab's on-screen
   * reading; a no-op while nothing is attached, because the enable batch
   * applies the current reading whenever the debugger comes up, and a tab with
   * no debugger has nobody who could click a file input off screen. The root
   * follows on any live attachment: one a bare lease kept after a failed
   * enable may hold what that batch set.
   */
  syncFileChooserInterception(): void {
    if (!this.isAttached()) return;
    void this.fileChooser.sync();
    // Per target: an out-of-process iframe's session needs its own, and
    // exists only once the domains are up.
    if (this.isReady()) this.frameRoutes.syncFileChooserInterception();
  }

  onBindingCalled(listener: BindingCalledListener): () => void {
    if (this.disposed) return () => undefined;
    this.bindingCalledListeners.add(listener);
    if (this.isAttached()) this.startListening();
    return () => {
      this.bindingCalledListeners.delete(listener);
      this.stopListeningIfIdle();
    };
  }

  /** Whether a finger is on the page, or its tap may still be on the way. */
  isTouchBusy(): boolean {
    return this.touchFrames.isBusy();
  }

  /** The old finger's next step would use a different compositor transform. */
  cancelTouchForFitChange(): Promise<void> {
    return this.raceWithDebugSessionEnd(
      this.touchFrames.cancelBeforeFitShrink(),
      "Browser debugger detached during Fit change",
    ).catch(() => undefined);
  }

  /**
   * Keeps a first finger off the page until `done`: while the page changes
   * scale, a point meant for one scale would land at the other.
   */
  holdTouchStart(done: Promise<void>): void {
    this.touchStartHold = done;
  }

  whenTouchSettled(): Promise<void> {
    return this.touchFrames.whenReleased();
  }

  isPhoneLayoutHeld(): boolean {
    return this.viewportDensityOverride !== null;
  }

  /**
   * What a point of the page is multiplied by for the debugger, 1 without a
   * density. The page takes no zoom while it has one, but Chromium still
   * multiplies each point by the tab's zoom, the app window's included.
   */
  currentViewportDensityScale(): number {
    if (this.viewportDensityOverride === null) return 1;
    return (
      this.viewportDensityOverride.scale / this.webContents.getZoomFactor()
    );
  }

  /**
   * The size of an embedded page's pixel in those of the tab's own page: the
   * phone's layout leaves the tab's own page unzoomed, and no other.
   */
  private embedZoom(): number {
    return this.viewportDensityOverride === null
      ? 1
      : this.webContents.getZoomFactor();
  }

  /**
   * What scroll travel is multiplied by where the window reports no scale of
   * its own: Chromium divides it by the box's.
   */
  currentGuestScale(): number {
    return 1 / (this.viewportDensityOverride?.boxScale ?? 1);
  }

  dispatch(
    target: BrowserCdpTarget,
    command: BrowserCdpCommand,
  ): Promise<BrowserCdpResult> {
    return this.dispatchAround(
      target,
      command,
      this.inputResets,
      (send) => send(this.currentGuestScale()),
      () => null,
    );
  }

  /**
   * A touch step for the main page has reached this computer. Called with the
   * same `command` its dispatch gets, before anything waits on the page: a
   * finger whose start was not noted here never becomes a long press.
   */
  touchArrived(command: DispatchTouchCommand, sendsFingerPairs: boolean): void {
    this.touchFrames.noteHost(command, sendsFingerPairs);
    this.touchGestures.touchArrived(command, command.timestamp);
  }

  setFieldEditHandler(handler: BrowserFieldEditHandler): void {
    this.fieldEditHandler = handler;
  }

  /**
   * `dispatch`, with `around` making the input operation through `send` after
   * frame routing. A field edit can make several ordered calls inside that
   * operation. A throw from `around` fails the command.
   * `issuedAt` is {@link inputResetCount} when the command arrived; after a
   * later renewal the command is not sent. `refusal` is read in the same step
   * that sends the command: a reason it gives fails the command unsent.
   */
  async dispatchAround(
    target: BrowserCdpTarget,
    command: BrowserCdpCommand,
    issuedAt: number,
    around: <T>(send: (guestScale: number) => Promise<T>) => Promise<T>,
    refusal: () => string | null,
  ): Promise<BrowserCdpResult> {
    if (issuedAt !== this.inputResets) {
      return cdpFailure(command, "not_attached", INPUT_RESET_MESSAGE, null);
    }
    if (endsGlide(command)) this.zoomedDrag.endGlide();
    if (!this.isReady()) {
      return cdpFailure(
        command,
        "not_attached",
        "Browser debugger is not ready.",
        null,
      );
    }
    try {
      const route = await this.frameRoutes.resolveTarget(target);
      this.frameRoutes.requireCurrentTargetRoute(route, false);
      if (
        command.kind === "cdpTouchSelectionHandle" ||
        command.kind === "cdpDropTouchSelectionHandle" ||
        command.kind === "cdpRefreshTouchSelection" ||
        command.kind === "cdpTouchMenuAction"
      ) {
        return await this.dispatchTouchGestureCommand(
          route,
          command,
          issuedAt,
          around,
          refusal,
        );
      }
      if (command.kind === "cdpApplyTextEdit") {
        const ensureAllowed = (): void => {
          this.frameRoutes.requireCurrentTargetRoute(route, false);
          if (issuedAt !== this.inputResets)
            throw new Error(INPUT_RESET_MESSAGE);
          if (remainingInputTime(ensureAllowed) <= 0)
            throw new Error("The input expired before it was sent.");
          const reason = refusal();
          if (reason !== null) throw new Error(reason);
        };
        inheritInputDeadline(refusal, ensureAllowed);
        ensureAllowed();
        if (route.sessionId !== null || this.fieldEditHandler === null)
          return {
            kind: command.kind,
            ok: true,
            outcome: "target-changed",
            sample: null,
          };
        const outcome = await this.fieldEditHandler(
          command.operation,
          ensureAllowed,
          (send) =>
            around(() => {
              ensureAllowed();
              return send();
            }),
        );
        const sample =
          outcome.sample === null
            ? null
            : browserFieldReaderSampleSchema.parse(outcome.sample);
        const result: BrowserCdpResult = {
          kind: command.kind,
          ok: true as const,
          outcome: outcome.outcome,
          sample,
          ...(outcome.outcome === "target-changed" &&
          outcome.compositionNotSent === true &&
          command.operation.kind === "edit"
            ? { compositionNotSent: true as const }
            : {}),
        };
        return result;
      }
      if (target.kind === "root" && command.kind === "cdpDispatchTouchEvent") {
        let outcome: DesktopTouchDispatchOutcome = {};
        await dispatchCuratedCdp(async (method, params) => {
          const held = this.refusedTap.take(command, command.timestamp);
          if (held === "refused") {
            this.touchFrames.noteRefused(command.touchPoints);
            throw new Error(NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE);
          }
          if (held === "kept") return {};
          const start = await this.awaitTouchStart(command, issuedAt, refusal);
          if (start === "held") return {};
          try {
            outcome = await this.touchFrames.inTurn(
              command.type,
              command.timestamp,
              () =>
                this.dispatchAimedTouch(
                  route,
                  command,
                  method,
                  params,
                  issuedAt,
                  around,
                  refusal,
                ),
              {},
            );
          } catch (error) {
            this.touchGestures.touchFailed(command);
            throw error;
          } finally {
            if (start === "first") this.touchFrames.setStarting(false);
          }
          return {};
        }, command);
        return {
          kind: "cdpDispatchTouchEvent",
          ok: true,
          ...(outcome.pageScaleFactor !== undefined
            ? { pageScaleFactor: outcome.pageScaleFactor }
            : {}),
          ...(outcome.tapDelayed === true ? { tapDelayed: true } : {}),
        };
      }
      let reply: unknown = null;
      const result = await dispatchCuratedCdp((method, params) => {
        const aimed =
          target.kind === "root" ? aimedPointerInput(command) : null;
        if (aimed !== null) {
          return this.dispatchAimedPointer(
            route,
            command,
            aimed,
            method,
            params,
            issuedAt,
            around,
            refusal,
          );
        }
        return around(async (guestScale) => {
          // `around` may wait first, and the route can change meanwhile.
          this.frameRoutes.requireCurrentTargetRoute(route, false);
          if (issuedAt !== this.inputResets) {
            throw new Error(INPUT_RESET_MESSAGE);
          }
          const refused = refusal();
          if (refused !== null) throw new Error(refused);
          if (command.kind === "cdpInsertNativeText") {
            // Read in the step that sends: once a load runs, only keys may go.
            const loading = this.isPageChanging();
            const place = this.typedWord.placeForPlainText();
            const keys = this.typedWord.replace(
              command.text,
              place,
              false,
              loading,
            );
            if (keys === null) throw new Error(TEXT_NOT_TYPED_MESSAGE);
            if (keys === "command" || keys.length > 0)
              this.fieldReports.typing(command.text, (field) => {
                if (keys !== "command") return caretAfterKeys(keys, field);
                return place === "caret"
                  ? field.selectionStart + command.text.length
                  : null;
              });
            if (keys !== "command") {
              await this.pressKeys(keys, route.sessionId ?? undefined);
              return {};
            }
          }
          if (mayEndWord(command)) this.typedWord.touched();
          const typed = typedText(command);
          if (typed !== null)
            this.fieldReports.typing(typed.text, ({ selectionStart }) =>
              typed.text === null ? null : selectionStart + typed.text.length,
            );
          // Never `Page.reload`: Chromium reloads the outermost page around
          // the target, which for a `<webview>` guest is the app window. The
          // guest's own contents reload it, from whichever frame route the
          // command took.
          if (command.kind === "cdpReload") {
            await this.reloadGuest(command.ignoreCache);
            return {};
          }
          const issued =
            method === SET_DEVICE_METRICS && route.sessionId === null
              ? (this.deviceMetricsSetsIssued += 1)
              : null;
          if (issued !== null) this.forgetViewportDensityApplied();
          // Chromium divides scroll travel by the webview's display scale.
          // Agent and remote wheels are already in the guest's coordinates.
          const isWheel =
            (command.kind === "cdpDispatchPointerEvent" ||
              command.kind === "cdpDispatchMouseEvent") &&
            command.type === "mouseWheel";
          const wheelScaledParams = isWheel
            ? scaleWheelParams(command, params, guestScale)
            : params;
          const dispatchParams =
            route.sessionId === null && method === "Input.dispatchMouseEvent"
              ? scaleRootMouseParams(
                  wheelScaledParams,
                  this.currentViewportDensityScale(),
                )
              : wheelScaledParams;
          const sessionId = route.sessionId ?? undefined;
          if (method === "Input.dispatchKeyEvent")
            this.isLetterDue = dispatchParams["type"] === "rawKeyDown";
          const answer = this.sendToTab(method, dispatchParams, sessionId);
          const sent = await (isWheel
            ? this.untilDocumentEnds(answer, sessionId)
            : answer);
          if (issued !== null && issued > this.deviceMetricsRecordAfter) {
            this.deviceMetricsOverride = dispatchParams;
            this.deviceMetricsRecordAfter = issued;
          }
          reply = sent;
          return sent;
        });
      }, command);
      if (result.ok && result.kind === "cdpGetFrameTree") {
        const isRootTree = route.sessionId === null;
        this.frameRoutes.requireCurrentTargetRoute(route, !isRootTree);
        // Only promise steps lie between the reply and here, so no frame event
        // can come after a reply and be lost when its tree is recorded.
        if (isRootTree && this.frameRoutes.isReplacedDocument(route, reply)) {
          return await this.dispatchAround(
            target,
            command,
            issuedAt,
            around,
            refusal,
          );
        }
        this.frameRoutes.recordFrameTreeRoute(route, result.frames);
      }
      return guestCdpResult(result, config);
    } catch (error) {
      if (command.kind === "cdpApplyTextEdit") {
        return cdpFailure(
          command,
          this.isAttached() ? "cdp_error" : "not_attached",
          "The field edit could not be applied.",
          null,
        );
      }
      return this.commandFailure(command, error);
    }
  }

  /** A tap that {@link awaitTouchStart} held and has since lifted, to click. */
  takeRefusedTap(): RefusedTapClick | null {
    return this.refusedTap.takeClick();
  }

  /**
   * Waits until a first finger may go to the page: "other" for any other step.
   * One that another tab keeps out for too long is "held" when it is alone, for
   * {@link RefusedTap}. Any other is refused as if its page had gone: the host
   * then drops the whole press, and nothing else.
   */
  private async awaitTouchStart(
    command: DispatchTouchCommand,
    issuedAt: number,
    refusal: () => string | null,
  ): Promise<"first" | "held" | "other"> {
    if (command.type !== "touchStart" || this.touchFrames.hasFinger())
      return "other";
    if (this.touchFrames.isRefusedAddition(command.touchPoints)) {
      this.touchFrames.noteRefused(command.touchPoints);
      throw new Error(NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE);
    }
    this.touchFrames.clearRefused();
    await this.touchStartHeld();
    const end = performance.now() + OTHER_TAB_WAIT_MS;
    while (!this.touchFrames.takeWindow()) {
      const remaining = end - performance.now();
      if (remaining <= 0)
        return this.holdRefusedStart(command, issuedAt, refusal);
      const stop = AbortSignal.any([
        this.attachmentEnd.signal,
        this.sessionEnd.signal,
      ]);
      const hasLeft = await this.raceWithDebugSessionEnd(
        windowTouchOf(this.webContents).whenLeft(remaining, stop),
        "Browser debugger detached during command",
      );
      if (!hasLeft) return this.holdRefusedStart(command, issuedAt, refusal);
      await this.touchStartHeld();
    }
    if (this.touchFrames.hasLeft()) void this.settleTouch();
    this.touchFrames.setStarting(true);
    return "first";
  }

  private holdRefusedStart(
    command: DispatchTouchCommand,
    issuedAt: number,
    refusal: () => string | null,
  ): "held" {
    const refused = refusal();
    if (refused !== null) throw new Error(refused);
    if (this.refusedTap.hold(command, command.timestamp, issuedAt, refusal))
      return "held";
    this.touchFrames.noteRefused(command.touchPoints);
    throw new Error(NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE);
  }

  private async touchStartHeld(): Promise<void> {
    let hold = this.touchStartHold;
    while (hold !== null) {
      await hold;
      if (this.touchStartHold === hold) this.touchStartHold = null;
      hold = this.touchStartHold;
    }
  }

  /**
   * Resolves a root-targeted pointer input's frame target and hover moves
   * BEFORE entering `around`, then re-checks sendability and child session
   * liveness synchronously inside `around` before issuing the CDP command.
   *
   * Keeping all awaited frame lookups and hover moves outside `around` ensures
   * the focus guard's synchronous `marker -> send() -> hand-back` queue runs
   * in one turn without hand-back overtaking an awaited press.
   *
   * If the resolved child session detaches while hover moves, `around`, or the
   * CDP send are in flight, invalidates that session's cached pointer state and
   * retries once.
   */
  private async dispatchAimedTouch(
    route: ResolvedTargetRoute,
    command: DispatchTouchCommand,
    method: string,
    params: Record<string, unknown>,
    issuedAt: number,
    around: <T>(send: (guestScale: number) => Promise<T>) => Promise<T>,
    refusal: () => string | null,
  ): Promise<DesktopTouchDispatchOutcome> {
    const ensureSendable = (): void => {
      this.frameRoutes.requireCurrentTargetRoute(route, false);
      if (issuedAt !== this.inputResets) {
        throw new Error(INPUT_RESET_MESSAGE);
      }
      const refused = refusal();
      if (refused !== null) throw new Error(refused);
    };
    // The command itself: a long press knows its finger's start by it.
    const rawTouchInput: DesktopTouchInput = command;
    // Asked without a pause before the next step is held, so none gets past it.
    let heldWent = this.touchFrames.whenHeldWent(rawTouchInput);
    while (heldWent !== null) {
      await heldWent;
      heldWent = this.touchFrames.whenHeldWent(rawTouchInput);
    }
    const ahead = this.touchFrames.stepAhead(
      rawTouchInput,
      command.timestamp,
      !this.zoomedDrag.hasFinger(),
    );
    if (ahead !== null) {
      const aheadCommand = {
        ...command,
        touchPoints: [ahead.point],
        timestamp: ahead.seconds,
      };
      // Not waited for: a busy page takes its time to answer the step itself.
      let isAheadAnswered = false;
      const aheadAnswer = this.dispatchAimedTouch(
        route,
        aheadCommand,
        method,
        params,
        issuedAt,
        around,
        refusal,
      ).finally(() => {
        isAheadAnswered = true;
        this.touchFrames.noteWent(aheadCommand);
      });
      void aheadAnswer.catch(() => undefined);
      const goesOn = await this.touchFrames.whenEmbedAnswered();
      const sendHeld = async (): Promise<DesktopTouchDispatchOutcome> => {
        try {
          ensureSendable();
          if (!goesOn) throw new Error(NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE);
          return await this.dispatchAimedTouch(
            route,
            command,
            method,
            params,
            issuedAt,
            around,
            refusal,
          );
        } finally {
          this.touchFrames.noteWent(rawTouchInput);
        }
      };
      if (isAheadAnswered) return sendHeld();
      // The host sends what waits behind this step once it is answered. After
      // the second answer a page around can scroll already, and of steps that
      // come then all but the last are left out: a flick would not glide on.
      const heldWent = this.touchFrames.whenHeldStepWent();
      const heldAnswer = sendHeld();
      return Promise.race([
        heldAnswer,
        Promise.all([aheadAnswer, heldWent]).then(
          ([outcome]) => {
            this.touchFrames.noteUnanswered(heldAnswer);
            return outcome;
          },
          () => heldAnswer,
        ),
      ]);
    }
    // Not before `stepAhead`: it has to hear of this finger's lift too.
    if (this.touchGestures.hasTakenFinger(command)) {
      this.touchGestures.takenFingerMoved(command);
      return {};
    }
    const caughtUp = await this.touchZoom.catchUpBefore(
      rawTouchInput.type,
      ensureSendable,
    );
    const owedPlace = await this.zoomedDrag.placeOwedBefore(rawTouchInput);
    // Without it the step itself still goes: a lift left out keeps the finger.
    if (owedPlace !== null && this.touchFrames.hasActiveContacts())
      await this.dispatchAimedTouch(
        route,
        { ...command, type: "touchMove", touchPoints: [owedPlace] },
        method,
        params,
        issuedAt,
        around,
        refusal,
      ).catch(() => {
        this.touchGestures.touchFailed(command);
      });
    const initialPlan = await this.touchFrames.plan(rawTouchInput);
    const gesturePre = await this.touchGestures.beforeTouchDispatch(
      rawTouchInput,
      initialPlan,
      command.timestamp,
    );
    const dragStep = await this.zoomedDrag.beforeTouchDispatch(
      gesturePre.effectiveInput,
      initialPlan,
      command.timestamp,
    );
    const touchInput = dragStep.input;
    const plan =
      touchInput === rawTouchInput
        ? initialPlan
        : await this.touchFrames.plan(touchInput);
    const zoomPre = await this.touchZoom.beforeTouchDispatch(touchInput, plan);
    ensureSendable();
    let appliedGuestScale = 1;
    let appliedDensityScale = 1;
    await around((guestScale) => {
      try {
        ensureSendable();
        if (mayEndWord(command)) this.typedWord.touched();
        if (
          plan.recipient.kind === "oopif" &&
          !plan.recipient.session.isLive()
        ) {
          void this.touchFrames.cancelActiveTouch();
          if (plan.nextContactCount === 0) return Promise.resolve({});
          throw new Error(NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE);
        }
        appliedGuestScale = guestScale;
        appliedDensityScale = this.currentViewportDensityScale();
        if (
          zoomPre.suppressRawTouch ||
          dragStep.suppressRawTouch ||
          // Chromium refuses a lift or a cancel with no finger down.
          (plan.previousContactCount === 0 && plan.nextContactCount === 0)
        ) {
          plan.commit();
          return Promise.resolve({});
        }
        const mappedPoints = mapTouchPointsForDispatch(
          touchInput.touchPoints,
          plan.localPoints,
          plan.pageScale,
          appliedDensityScale,
        );
        plan.commit();
        if (plan.previousContactCount === 0)
          this.touchFrames.noteShownScale(
            // As for the zoomed drag, the density scale is divided by the zoom.
            guestScale *
              appliedDensityScale *
              this.embedZoom() *
              plan.pageScale,
          );
        return this.touchFrames
          .whileUnanswered(plan.sessionId, () => {
            const steps = this.touchFrames.takeStep(
              touchInput.type,
              mappedPoints,
              plan.numbers,
              command.timestamp,
              this.viewportDensityOverride?.scale ?? 1,
              // An embedded page's places are its own, before the density
              // and the page's scale.
              plan.sessionId === undefined
                ? guestScale
                : guestScale *
                    (this.viewportDensityOverride?.scale ?? 1) *
                    plan.pageScale,
              this.touchZoom.tabPinch(
                touchInput,
                plan,
                guestScale * appliedDensityScale,
              ),
              plan.isPaired,
            );
            const sent = Promise.all(
              steps.map((step) => {
                // The frame can open its window before the lift answers.
                const live =
                  step.type === touchInput.type
                    ? this.touchGestures.takeFrameTap(touchInput, plan)
                    : undefined;
                const end = this.documentEnd(plan.sessionId);
                const revoke =
                  live === undefined
                    ? undefined
                    : recordFrameTap(
                        this.webContents,
                        () => !end.aborted && live(),
                      );
                const answer = this.sendToTab(
                  method,
                  { ...params, ...step },
                  plan.sessionId,
                );
                if (revoke !== undefined) void answer.catch(revoke);
                return answer;
              }),
            );
            this.touchFrames.noteWent(rawTouchInput);
            this.balanceFingerCount(plan, steps, mappedPoints[0]);
            return this.untilDocumentEnds(sent, plan.sessionId);
          })
          .then((answers) => {
            if (plan.nextContactCount === 0)
              this.endRefusedGlide(plan.sessionId);
            return answers;
          })
          .catch((error: unknown) => {
            const isChanged = isDocumentChanged(error);
            // Chromium took the step: with no finger left it is done.
            if (isChanged && plan.nextContactCount === 0) return {};
            // Any finger Chromium may still count has to go.
            if (isChanged || plan.previousContactCount === 0)
              void this.touchFrames.cancelActiveTouch();
            else plan.rollback();
            throw error;
          });
      } catch (error) {
        return Promise.reject(error);
      }
    });
    this.touchGestures.afterTouchDispatched(touchInput, plan, issuedAt);
    await this.zoomedDrag.afterTouchDispatched(
      rawTouchInput,
      plan,
      command.timestamp,
      appliedGuestScale,
      appliedDensityScale,
      this.embedZoom(),
    );
    if (gesturePre.consumedByLongPress || dragStep.stoppedGlide) {
      return caughtUp;
    }
    const outcome = await this.touchZoom.afterTouchDispatched(
      touchInput,
      plan,
      command.timestamp,
      appliedGuestScale,
      appliedDensityScale,
      this.isPhoneLayoutHeld(),
    );
    return { ...caughtUp, ...outcome };
  }

  /**
   * Chromium glides from the last lift also where the page's style refuses the
   * scroll. Nothing shows it, but the next tap would only stop it. A key ends
   * a glide too, and no page hears this one: Blink drops a Backspace that comes
   * as a character.
   */
  private endRefusedGlide(sessionId: string | undefined): void {
    if (!this.touchFrames.isScrollRefused() || this.isLetterDue) return;
    if (sessionId !== undefined) {
      void this.webContents.debugger
        .sendCommand(
          "Input.dispatchKeyEvent",
          { type: "char", windowsVirtualKeyCode: BACKSPACE_KEY_CODE },
          sessionId,
        )
        .catch(() => undefined);
      return;
    }
    // From the debugger it would go to an embedded page that has the keyboard.
    if (!this.webContents.isDestroyed())
      this.webContents.sendInputEvent({ type: "char", keyCode: "Backspace" });
  }

  /**
   * Chromium counts each finger after the first twice when the debugger sends
   * it, and once when it lifts. It would take a finger to be down from then on
   * and look up each gesture by its point in the window, which finds the app's
   * page for a tab that is hidden or cut off there. The lift of a finger that
   * never was down sets the count right, and no page hears of it.
   */
  private balanceFingerCount(
    plan: DesktopTouchPlan,
    steps: readonly DesktopTouchInput[],
    at: DesktopTouchPoint | undefined,
  ): void {
    if (at === undefined) return;
    // Fingers that land anew after a cancel come one after the other.
    const isAnew = steps.some(({ type }) => type === "touchCancel");
    const countedTwice =
      plan.nextContactCount -
      (isAnew ? 1 : Math.max(1, plan.previousContactCount));
    for (let i = 0; i < countedTwice; i += 1) {
      void this.webContents.debugger
        .sendCommand(
          "Input.dispatchTouchEvent",
          { type: "touchEnd", touchPoints: [{ ...at, id: UNUSED_TOUCH_ID }] },
          plan.sessionId,
        )
        .catch(() => undefined);
    }
  }

  /**
   * While the page changes, what is under the wheel cannot be looked up. A turn
   * over an embedded page of another process is dropped then, as it would
   * scroll the page around it; the next one elsewhere is sent.
   */
  private async planViewerWheel(
    aimed: PointerFrameInput,
  ): Promise<PointerFramePlan> {
    const plan = await this.wheelFrames.plan(aimed);
    // Read last: a change that began meanwhile left the look unfinished.
    if (!this.isPageChanging()) return plan;
    if (plan.inputSession !== null || (await this.isEmbedAt(aimed)))
      throw new Error(NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE);
    return plan;
  }

  private async dispatchAimedPointer(
    route: ResolvedTargetRoute,
    command: BrowserCdpCommand,
    aimed: PointerFrameInput,
    method: string,
    params: Record<string, unknown>,
    issuedAt: number,
    around: <T>(send: (guestScale: number) => Promise<T>) => Promise<T>,
    refusal: () => string | null,
  ): Promise<unknown> {
    const ensureSendable = (): void => {
      this.frameRoutes.requireCurrentTargetRoute(route, false);
      if (issuedAt !== this.inputResets) {
        throw new Error(INPUT_RESET_MESSAGE);
      }
      const refused = refusal();
      if (refused !== null) throw new Error(refused);
    };

    const isWheel = aimed.type === "mouseWheel";
    for (let attempt = 0; ; attempt += 1) {
      const plan = isViewerWheel(command)
        ? await this.planViewerWheel(aimed)
        : await this.pointerFrames.plan(aimed);
      ensureSendable();
      if (plan.inputSession !== null && !plan.inputSession.isLive()) {
        if (attempt > 0) {
          throw new Error("Target frame session detached before dispatch.");
        }
        this.pointerFrames.invalidateSession(plan.inputSession.sessionId);
        continue;
      }
      if (plan.hoverMoves.length > 0) {
        let staleDuringHover = false;
        for (const move of plan.hoverMoves) {
          ensureSendable();
          if (plan.inputSession !== null && !plan.inputSession.isLive()) {
            staleDuringHover = true;
            break;
          }
          if (move.session !== null && !move.session.isLive()) {
            continue;
          }
          const hoverPoint =
            move.sessionId === undefined &&
            method === "Input.dispatchMouseEvent"
              ? scaleRootMouseCoords(
                  move.x,
                  move.y,
                  this.currentViewportDensityScale(),
                )
              : sessionPoint(move);
          // Hover only: a frame that went away in between has no hover to end.
          await this.sendToTab(
            method,
            { ...params, x: hoverPoint.x, y: hoverPoint.y },
            move.sessionId,
          ).catch(() => undefined);
        }
        ensureSendable();
        if (
          staleDuringHover ||
          (plan.inputSession !== null && !plan.inputSession.isLive())
        ) {
          if (attempt > 0) {
            throw new Error("Target frame session detached before dispatch.");
          }
          if (plan.inputSession !== null) {
            this.pointerFrames.invalidateSession(plan.inputSession.sessionId);
          }
          continue;
        }
      }
      try {
        return await around((guestScale) => {
          try {
            ensureSendable();
            if (plan.inputSession !== null && !plan.inputSession.isLive()) {
              throw new StalePointerSessionError();
            }
            if (mayEndWord(command)) this.typedWord.touched();
            const dispatchParams =
              (command.kind === "cdpDispatchPointerEvent" ||
                command.kind === "cdpDispatchMouseEvent") &&
              command.type === "mouseWheel"
                ? scaleWheelParams(command, params, guestScale)
                : params;
            const targetPoint = plan.input;
            plan.commit();
            const sent =
              targetPoint.sessionId === undefined
                ? this.sendToTab(
                    method,
                    method === "Input.dispatchMouseEvent"
                      ? scaleRootMouseParams(
                          dispatchParams,
                          this.currentViewportDensityScale(),
                        )
                      : dispatchParams,
                    undefined,
                  )
                : this.sendToTab(
                    method,
                    { ...dispatchParams, ...sessionPoint(targetPoint) },
                    targetPoint.sessionId,
                  );
            const answered = isWheel
              ? this.untilDocumentEnds(sent, targetPoint.sessionId)
              : sent;
            return answered.catch((error: unknown) => {
              if (aimed.type === "mousePressed") {
                this.pointerFrames.rollbackPress(aimed.button);
              }
              throw error;
            });
          } catch (error) {
            return Promise.reject(error);
          }
        });
      } catch (error) {
        if (
          attempt === 0 &&
          // It went out and its page is gone: sent again, a wheel turn would
          // scroll the page that came after.
          !isDocumentChanged(error) &&
          (error instanceof StalePointerSessionError ||
            plan.inputSession?.isLive() === false)
        ) {
          if (plan.inputSession !== null) {
            this.pointerFrames.invalidateSession(plan.inputSession.sessionId);
          }
          continue;
        }
        throw error;
      }
    }
  }

  private async readPageScale(): Promise<number> {
    return (await this.touchFrames.readViewportMetrics(undefined))?.scale ?? 1;
  }

  isPersonPressing(): boolean {
    return this.personFrames.isPressed();
  }

  /**
   * Sends the person's press or release to the embedded page that has the
   * press. `point` is in the page's own pixels, a pinch zoom still in them.
   * "outer" when none in a process of its own has the press, and "late" when it
   * is not due any more.
   */
  async sendPersonMouse(
    mouse: MouseInputEvent,
    point: Point,
    pressed: { readonly point: Point; readonly isInFrame: boolean },
    isDue: () => boolean,
    onSend: () => void,
  ): Promise<"sent" | "late" | "outer"> {
    const button = mouse.button ?? "left";
    const isRelease = mouse.type === "mouseUp";
    const viewport = await this.touchFrames.readViewportMetrics(undefined);
    if (viewport === null) throw new Error("Could not read the page's zoom.");
    const inView = (at: Point): Point => ({
      x: at.x / viewport.scale,
      y: at.y / viewport.scale,
    });
    const pressedAt = inView(pressed.point);
    if (isRelease && !this.personFrames.isPressed()) {
      // The page got the press another way, or on an earlier attachment.
      const press = await this.personFrames.plan({
        type: "mousePressed",
        ...pressedAt,
        button,
      });
      // Not known to be in one, it can only be in one that starts where the tab
      // does. Any other has moved to the point since.
      const zoom = this.embedZoom();
      const inTab = { x: press.input.x * zoom, y: press.input.y * zoom };
      if (
        press.inputSession === null ||
        (!pressed.isInFrame && !isNear(inTab, pressedAt))
      )
        return "outer";
      if (!isDue()) return "late";
      press.commit();
    }
    const type = isRelease ? "mouseReleased" : "mousePressed";
    const plan = await this.personFrames.plan({
      type,
      ...inView(point),
      button,
    });
    if (!isDue()) return "late";
    if (isRelease || plan.inputSession !== null) plan.commit();
    if (plan.inputSession === null) return "outer";
    onSend();
    try {
      await this.dispatchPersonMouse(mouse, plan.input);
    } catch (error) {
      if (!isRelease) this.personFrames.rollbackPress(button);
      throw error;
    }
    return "sent";
  }

  /**
   * Ends the person's press in the embedded page that has it, off that page and
   * without asking any page for a point. False when none is known to have it.
   */
  async endPersonPress(
    mouse: MouseInputEvent,
    onSend: () => void,
  ): Promise<boolean> {
    if (!this.personFrames.isPressed()) return false;
    const plan = await this.personFrames.plan({
      type: "mouseReleased",
      x: -1,
      y: -1,
      button: mouse.button ?? "left",
    });
    plan.commit();
    if (plan.inputSession === null) return false;
    onSend();
    await this.dispatchPersonMouse(mouse, plan.input);
    return true;
  }

  private async dispatchPersonMouse(
    mouse: MouseInputEvent,
    target: PointerFrameSend,
  ): Promise<void> {
    await this.sendCommand(
      "Input.dispatchMouseEvent",
      {
        type: mouse.type === "mouseUp" ? "mouseReleased" : "mousePressed",
        ...sessionPoint(target),
        button: mouse.button ?? "left",
        clickCount: mouse.clickCount ?? 1,
        ...heldInput(mouse),
      },
      target.sessionId,
    );
  }

  /**
   * The session of an out-of-process frame a pointer input is aimed into, a
   * child of `parentFrameId` that `withinSessionId`'s document holds. A frame
   * attached before this attachment enabled the Page domain raised no event,
   * and a root frame tree read leaves out frames in other processes, so a
   * frame the routes do not hold yet is recorded from the element that owns
   * it, the root's own tree read first when `parentFrameId` is not recorded.
   */
  private async outOfProcessFrameSession(
    frameId: string,
    parentFrameId: string,
    withinSessionId: string | undefined,
  ): Promise<PointerFrameSession | null> {
    const target: BrowserCdpTarget = { kind: "frame", frameId, parentFrameId };
    let route: ResolvedTargetRoute;
    try {
      route = await this.frameRoutes.resolveTarget(target);
    } catch {
      if (
        withinSessionId === undefined &&
        !this.frameRoutes.hasFrame(parentFrameId)
      ) {
        const tree = await this.dispatch(
          { kind: "root" },
          { kind: "cdpGetFrameTree" },
        );
        if (!tree.ok) return null;
      }
      if (
        !this.frameRoutes.recordFrameOwner(
          frameId,
          parentFrameId,
          withinSessionId,
        )
      ) {
        return null;
      }
      try {
        route = await this.frameRoutes.resolveTarget(target);
      } catch {
        return null;
      }
    }
    const sessionId = route.sessionId;
    if (sessionId === null || sessionId === withinSessionId) return null;
    return {
      sessionId,
      isLive: () => {
        try {
          this.frameRoutes.requireCurrentTargetRoute(route, false);
          return true;
        } catch {
          return false;
        }
      },
    };
  }

  private commandFailure(
    command: BrowserCdpCommand,
    error: unknown,
  ): BrowserCdpResult {
    const message = error instanceof Error ? error.message : String(error);
    const code =
      isRecord(error) && typeof error.code === "number" ? error.code : null;
    return cdpFailure(
      command,
      this.isAttached() ? "cdp_error" : "not_attached",
      message,
      code,
    );
  }

  /**
   * Clears the page's device-metrics override, and forgets it so no later
   * enable puts it back. Sent on the attachment as it is, whether or not its
   * domains are up: a replay is sent first in any enable batch, and Chromium
   * applies one client's commands in order, so this lands after it. Resolves
   * true once the clear has been applied; false when nothing this session
   * holds could carry an override.
   */
  async clearDeviceMetricsOverride(): Promise<boolean> {
    this.forgetDeviceMetricsOverride();
    if (this.viewportDensityOverride !== null) {
      return false;
    }
    if (!this.isAttached() || !(this.enabled || this.attachedBySession)) {
      return false;
    }
    await this.raceWithAttachmentEnd(
      this.webContents.debugger.sendCommand(
        CLEAR_DEVICE_METRICS,
        {},
        undefined,
      ),
      "Browser debugger detached during command",
    );
    return true;
  }

  /**
   * Applies or clears the guest-local phone density surface override
   * (`Emulation.setDeviceMetricsOverride` with `mobile: true, scale: k`).
   * Kept on this guest's debugger attachment only so sibling tabs sharing a
   * partition and the person's saved site zoom never move.
   */
  async setViewportDensityOverride(
    override: BrowserViewportDensityOverride | null,
  ): Promise<void> {
    this.zoomedDrag.endGlide();
    if (override !== null) {
      const isTakenOver = this.viewportDensityOverride === null;
      this.viewportDensityOverride = override;
      this.viewportDensityClearOwed = false;
      this.forgetDeviceMetricsOverride();
      if (!this.isAttached()) return;
      await Promise.all([
        this.sendViewportDensity(override),
        isTakenOver ? this.undoFit() : null,
      ]);
      return;
    }
    const owed =
      this.viewportDensityOverride !== null || this.viewportDensityClearOwed;
    this.viewportDensityOverride = null;
    this.viewportDensityClearOwed = false;
    // Sent on any attachment, as the set was: one another client attached
    // carries the override too. One that waits to be renewed takes it along.
    if (!owed || this.renewalWait !== null || !this.isAttached()) return;
    const restored = this.deviceMetricsOverride;
    try {
      await this.raceWithAttachmentEnd(
        restored !== null
          ? this.webContents.debugger.sendCommand(
              SET_DEVICE_METRICS,
              restored,
              undefined,
            )
          : this.webContents.debugger.sendCommand(
              CLEAR_DEVICE_METRICS,
              {},
              undefined,
            ),
        "Browser debugger detached during command",
      );
    } catch (error) {
      // A detach takes the override with it; a set made meanwhile owns it.
      this.viewportDensityClearOwed =
        this.viewportDensityOverride === null && this.isAttached();
      throw error;
    }
  }

  private async dispatchTouchGestureCommand(
    route: ResolvedTargetRoute,
    command: Extract<
      BrowserCdpCommand,
      {
        kind:
          | "cdpTouchSelectionHandle"
          | "cdpDropTouchSelectionHandle"
          | "cdpRefreshTouchSelection"
          | "cdpTouchMenuAction";
      }
    >,
    issuedAt: number,
    around: <T>(send: (guestScale: number) => Promise<T>) => Promise<T>,
    refusal: () => string | null,
  ): Promise<BrowserCdpResult> {
    const canExecute = (): boolean => {
      try {
        this.frameRoutes.requireCurrentTargetRoute(route, false);
        if (issuedAt !== this.inputResets) return false;
        return refusal() === null;
      } catch {
        return false;
      }
    };
    const ensureAllowed = (): void => {
      this.frameRoutes.requireCurrentTargetRoute(route, false);
      if (issuedAt !== this.inputResets) {
        throw new Error(INPUT_RESET_MESSAGE);
      }
      const reason = refusal();
      if (reason !== null) throw new Error(reason);
    };
    ensureAllowed();
    if (route.sessionId !== null || !this.isTouchApplied()) {
      return command.kind === "cdpTouchMenuAction"
        ? { kind: command.kind, ok: true, outcome: null }
        : { kind: command.kind, ok: true };
    }
    switch (command.kind) {
      case "cdpTouchSelectionHandle":
        this.typedWord.touched();
        await this.touchGestures.moveHandle(
          command.which,
          command.phase,
          command.x,
          command.y,
          {
            armEpoch: command.armEpoch,
            viewportEpoch: command.viewportEpoch,
          },
        );
        return { kind: command.kind, ok: true };
      case "cdpDropTouchSelectionHandle":
        this.touchGestures.dropHandleDrag();
        return { kind: command.kind, ok: true };
      case "cdpRefreshTouchSelection":
        await this.touchGestures.refreshSelection();
        return { kind: command.kind, ok: true };
      case "cdpTouchMenuAction": {
        const outcome = await around(() => {
          ensureAllowed();
          this.typedWord.touched();
          return this.touchGestures.menuAction(
            command.action,
            command.text,
            canExecute,
          );
        });
        return { kind: command.kind, ok: true, outcome };
      }
    }
  }

  isTouchApplied(): boolean {
    return (
      this.touchEmulation && this.touchApplied === true && this.isAttached()
    );
  }

  /**
   * Cancels any held touch contacts, restores visual page scale 1, and turns
   * touch emulation off when handing a tab back from a remote touch viewer.
   */
  async resetTouchViewport(): Promise<void> {
    if (this.renewalWait !== null) await this.renewalWait;
    this.touchZoom.reset();
    this.touchGestures.reset();
    this.zoomedDrag.reset();
    if (this.isReady()) {
      await this.touchFrames.cancelActiveTouch();
      // One that began meanwhile would take the page's scale below with it.
      if (this.renewalWait !== null) await this.renewalWait;
      this.touchFrames.disableFrameTouchEmulation();
    } else {
      this.touchFrames.reset();
    }
    await this.resetPageScale();
    await this.setTouchEmulation(false);
  }

  /** Takes off the zoom that the fingers left on the page. */
  async resetPageScale(): Promise<void> {
    if (this.renewalWait !== null) await this.renewalWait;
    if (!this.isAttached()) return;
    await this.raceWithAttachmentEnd(
      this.webContents.debugger.sendCommand(
        "Emulation.setPageScaleFactor",
        { pageScaleFactor: 1 },
        undefined,
      ),
      "Browser debugger detached during command",
    ).catch(() => undefined);
  }

  /** Touch belongs to an existing lease; it never attaches a debugger. */
  async setTouchEmulation(enabled: boolean): Promise<void> {
    if (this.leases === 0 && this.bareLeases === 0) return;
    if (this.touchEmulation === enabled) {
      if (enabled && this.isAttached()) await this.replayTouch();
      return;
    }
    const previous = this.touchEmulation;
    this.touchEmulation = enabled;
    const revision = ++this.touchRevision;
    if (!this.isAttached()) return;
    // An attachment that waits to be renewed takes touch along.
    if (!enabled && this.renewalWait !== null) return;
    const generation = this.attachmentGeneration;
    try {
      await this.sendTouch(enabled);
    } catch (error) {
      if (
        (this.leases > 0 || this.bareLeases > 0) &&
        this.attachmentGeneration === generation &&
        this.touchRevision === revision &&
        this.touchEmulation === enabled
      )
        this.touchEmulation = previous;
      throw error;
    }
  }

  async installScriptBeforeNavigation(source: string): Promise<string> {
    const result = await this.ensureAttached().sendCommand(
      "Page.addScriptToEvaluateOnNewDocument",
      { source },
      undefined,
    );
    if (
      result === null ||
      typeof result !== "object" ||
      !("identifier" in result) ||
      typeof result.identifier !== "string"
    ) {
      throw new Error(
        "Browser seed script registration returned no identifier",
      );
    }
    return result.identifier;
  }

  removeScriptBeforeNavigation(identifier: string): Promise<unknown> {
    return this.sendCommand(
      "Page.removeScriptToEvaluateOnNewDocument",
      { identifier },
      undefined,
    );
  }

  /**
   * The guest's reload, for every trigger that reloads it. A page reached by a
   * form opens fresh instead, as a plain visit to its address without the
   * fragment: Electron cancels a reload that would send the form again, so
   * that reload does nothing. The visit replaces the current entry, so the
   * back stack does not grow, and the page opens at its top; a hard reload
   * there does not bypass the cache. When the attachment cannot be had, or
   * the read or the visit fails, it reloads as it would without them. Settles
   * once the visit or the reload has started.
   */
  async reloadGuest(ignoreCache: boolean): Promise<void> {
    if (await this.visitFormPageFresh()) return;
    if (ignoreCache) this.webContents.reloadIgnoringCache();
    else this.webContents.reload();
  }

  /** For a command that no domain gates, on the attachment as it is. */
  private readonly sendBare = (
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> =>
    this.raceWithAttachmentEnd(
      this.webContents.debugger.sendCommand(method, params, undefined),
      "Browser debugger detached during command",
    );

  /** Has the pages embedded in closed shadow roots answer `question`. */
  registerClosedFrames(question: string): Promise<void> {
    return registerClosedFrames(this.sendBare, question);
  }

  /**
   * The fresh visit, under a bare lease, when a form reached the page:
   * `location.replace` from an isolated world of the main frame, over CDP,
   * which does not wait for a page still loading. A navigate to the same
   * address would be a fragment navigation when it has one, and a navigate to
   * another adds an entry. True once the visit has started.
   */
  private async visitFormPageFresh(): Promise<boolean> {
    let lease: BrowserDebugLease | null = null;
    try {
      lease = this.acquireBare();
      await lease.ready();
      const send = this.sendBare;
      const url = formPageAddress(await send("Page.getNavigationHistory", {}));
      if (url === null) return false;
      const frameId = recordValue(
        recordValue(
          recordValue(await send("Page.getFrameTree", {}))?.["frameTree"],
        )?.["frame"],
      )?.["id"];
      if (typeof frameId !== "string") return false;
      const contextId = recordValue(
        await send("Page.createIsolatedWorld", {
          frameId,
          worldName: FRESH_VISIT_WORLD,
          grantUniversalAccess: false,
        }),
      )?.["executionContextId"];
      if (typeof contextId !== "number") return false;
      const evaluated = recordValue(
        await send("Runtime.evaluate", {
          contextId,
          expression: `location.replace(${JSON.stringify(url)})`,
        }),
      );
      return evaluated !== null && evaluated["exceptionDetails"] === undefined;
    } catch (err) {
      log.warn("[browser-view] reload could not open the page fresh", {
        error: describeLogError(err),
      });
      return false;
    } finally {
      lease?.release();
    }
  }

  /**
   * A consumer that needs CDP takes a lease. The first one attaches the
   * debugger and enables the domains; the last release detaches again, so a
   * tab nobody is driving stays a plain Chromium tab rather than one running
   * with `Runtime.enable` side effects for the page to read.
   */
  acquire(): BrowserDebugLease {
    if (this.disposed) throw new Error("Browser debug session is disposed");
    this.leases += 1;
    let released = false;
    return {
      ready: () => this.enableWhileLeased(),
      release: () => {
        if (released) return;
        released = true;
        this.leases -= 1;
        this.detachIfUnleased();
      },
    };
  }

  /**
   * A lease on the attachment alone, for commands no domain gates (focus
   * emulation, an injected press). It enables nothing, so a tab held only this
   * way gets no `Runtime.enable` or network capture for its page to notice.
   */
  acquireBare(): BrowserDebugLease {
    if (this.disposed) throw new Error("Browser debug session is disposed");
    this.bareLeases += 1;
    let released = false;
    return {
      ready: () => this.attachWhileLeased(),
      release: () => {
        if (released) return;
        released = true;
        this.bareLeases -= 1;
        this.detachIfUnleased();
      },
    };
  }

  /**
   * A child session a remote capture attached to the guest for its own
   * screencast. Its detach is not an out-of-process iframe's, so it changes
   * no frame route and fails no command in flight. Its frame events already
   * route nowhere: no frame is reached through it.
   */
  claimSession(sessionId: string): void {
    this.claimedSessionIds.add(sessionId);
  }

  private attachWhileLeased(): Promise<void> {
    if (this.disposed) {
      return Promise.reject(new Error("Browser debug session is disposed"));
    }
    if (this.leases === 0 && this.bareLeases === 0) return Promise.resolve();
    if (this.renewalWait !== null)
      return this.renewalWait.then(() => this.attachWhileLeased());
    try {
      this.ensureAttached();
      // A detach nobody asked for is heard, as it is for a full lease.
      this.startListening();
    } catch (err) {
      log.warn("[browser-view] debugger attach failed", {
        error: describeLogError(err),
      });
      return Promise.reject(err);
    }
    return this.replayHeld();
  }

  /**
   * Puts back what a lease holds on the attachment. With no phone density
   * held this is the touch replay alone, and settles when it does: a reader
   * waiting on `ready` is ordered against other readers by that turn.
   */
  private replayHeld(): Promise<void> {
    if (this.viewportDensityOverride === null) {
      this.sendOwedDensityClear();
      return this.replayTouch();
    }
    return Promise.all([this.replayViewportDensity(), this.replayTouch()]).then(
      () => undefined,
    );
  }

  /** Not awaited: a lease's `ready` keeps its turn among other readers. */
  private sendOwedDensityClear(): void {
    if (this.viewportDensityOverride !== null || !this.viewportDensityClearOwed)
      return;
    void this.setViewportDensityOverride(null).catch(() => undefined);
  }

  private async replayDeviceMetrics(): Promise<void> {
    if (this.deviceMetricsOverride === null) return;
    await this.webContents.debugger.sendCommand(
      SET_DEVICE_METRICS,
      this.deviceMetricsOverride,
      undefined,
    );
  }

  private replayViewportDensity(): Promise<void> {
    const override = this.viewportDensityOverride;
    if (override === null || !this.isAttached()) return Promise.resolve();
    if (this.viewportDensityPending?.override === override)
      return this.viewportDensityPending.promise;
    if (this.viewportDensityApplied === override) return Promise.resolve();
    return Promise.all([
      this.sendViewportDensity(override),
      this.undoFit(),
    ]).then(() => undefined);
  }

  private sendViewportDensity(
    override: BrowserViewportDensityOverride,
  ): Promise<void> {
    this.viewportDensityApplied = null;
    const settle = (applied: BrowserViewportDensityOverride | null): void => {
      if (this.viewportDensityPending !== pending) return;
      this.viewportDensityApplied = applied;
      this.viewportDensityPending = null;
    };
    const pending = {
      override,
      promise: this.raceWithAttachmentEnd(
        this.webContents.debugger.sendCommand(
          SET_DEVICE_METRICS,
          toViewportDensityMetrics(override),
          undefined,
        ),
        "Browser debugger detached during command",
      ).then(
        () => settle(override),
        (error: unknown) => {
          settle(null);
          throw error;
        },
      ),
    };
    this.viewportDensityPending = pending;
    return pending.promise;
  }

  /**
   * Chromium fits a page that was open at the desktop's size into the phone's,
   * so one wider than the phone comes up zoomed out. This gives it the scale its
   * viewport tag asks for, as when it loads on the phone. A page whose tag names
   * none loads fitted, and one the person zoomed in is above it: both stay.
   */
  private async undoFit(): Promise<void> {
    const ask = (
      method: string,
      params: Record<string, unknown>,
    ): Promise<Record<string, unknown> | null> =>
      this.untilDocumentEnds(this.sendBare(method, params), undefined).then(
        recordValue,
        () => null,
      );
    const [metrics, tag] = await Promise.all([
      ask("Page.getLayoutMetrics", {}),
      ask("Runtime.evaluate", {
        expression: READ_INITIAL_SCALE,
        returnByValue: true,
      }),
    ]);
    const scale = recordValue(metrics?.["cssVisualViewport"])?.["scale"];
    const ownScale = recordValue(tag?.["result"])?.["value"];
    if (
      typeof scale !== "number" ||
      !Number.isFinite(scale) ||
      typeof ownScale !== "number" ||
      !Number.isFinite(ownScale)
    )
      return;
    if (scale > ownScale - 0.01) return;
    // The phone can have left while a busy page still owed its answers.
    if (this.viewportDensityOverride === null) return;
    await ask("Emulation.setPageScaleFactor", { pageScaleFactor: ownScale });
  }

  private forgetViewportDensityApplied(): void {
    this.viewportDensityApplied = null;
    this.viewportDensityPending = null;
  }

  private replayTouch(): Promise<void> {
    if (!this.touchEmulation) return Promise.resolve();
    if (this.touchPending?.enabled === true) return this.touchPending.promise;
    if (this.touchApplied === true && this.touchPending === null)
      return Promise.resolve();
    return this.sendTouch(true);
  }

  private sendTouch(enabled: boolean): Promise<void> {
    const generation = this.attachmentGeneration;
    let pending!: { enabled: boolean; promise: Promise<void> };
    const promise = this.raceWithAttachmentEnd(
      this.webContents.debugger.sendCommand(
        "Emulation.setTouchEmulationEnabled",
        enabled ? { enabled: true, maxTouchPoints: 5 } : { enabled: false },
        undefined,
      ),
      "Browser debugger detached during command",
    ).then(
      () => {
        if (
          this.attachmentGeneration === generation &&
          this.touchPending === pending
        ) {
          this.touchApplied = enabled;
          this.touchPending = null;
        }
      },
      (error: unknown) => {
        if (
          this.attachmentGeneration === generation &&
          this.touchPending === pending
        ) {
          this.touchApplied = null;
          this.touchPending = null;
        }
        throw error;
      },
    );
    pending = { enabled, promise };
    this.touchPending = pending;
    return promise;
  }

  /**
   * Brings the domains back up after a navigation or a renderer reload, for a
   * tab a lease holder is still driving. Recovery only: a tab nobody has
   * leased must not gain a debugger here.
   */
  enableWhileLeased(): Promise<void> {
    if (this.disposed) {
      return Promise.reject(new Error("Browser debug session is disposed"));
    }
    if (this.leases === 0) return Promise.resolve();
    if (this.renewalWait !== null)
      return this.renewalWait.then(() => this.enableWhileLeased());
    if (this.isAttached()) {
      if (this.enabled) return this.replayHeld();
      if (this.enablePromise !== null)
        return this.enablePromise.then(() => this.replayHeld());
    }
    try {
      this.ensureAttached();
      this.startListening();
    } catch (err) {
      log.warn("[browser-view] debugger attach failed", {
        error: describeLogError(err),
      });
      return Promise.reject(err);
    }

    let enablePromise!: Promise<void>;
    const browserDebugger = this.webContents.debugger;
    this.sendOwedDensityClear();
    const metricsReplay =
      this.viewportDensityOverride !== null
        ? this.replayViewportDensity()
        : this.replayDeviceMetrics();
    enablePromise = this.raceWithDebugSessionEnd(
      Promise.all([
        // First: a clear sent from here on is applied after it. A refused
        // replay of an agent's override leaves the page at its own metrics,
        // not the tab undriven. A refused phone density fails the enable:
        // input is scaled by that density, so it must be on the page.
        metricsReplay.catch((error: unknown) => {
          log.warn("[browser-view] device metrics replay failed", {
            error: describeLogError(error),
          });
          if (this.viewportDensityOverride !== null) throw error;
        }),
        this.replayTouch(),
        browserDebugger.sendCommand("Page.enable", {}, undefined),
        browserDebugger.sendCommand("Runtime.enable", {}, undefined),
        browserDebugger.sendCommand("Network.enable", {}, undefined),
        // DOM.describeNode requires its domain to be enabled first.
        browserDebugger.sendCommand("DOM.enable", {}, undefined),
        this.fileChooser.sync(),
      ]).then(() => undefined),
      "Browser debugger detached while enabling",
    )
      .then(() => {
        if (
          this.disposed ||
          this.enablePromise !== enablePromise ||
          !browserDebugger.isAttached()
        ) {
          throw new Error("Browser debug session ended while enabling");
        }
        this.enabled = true;
        // The on-screen reading may have moved while the batch was in flight.
        this.syncFileChooserInterception();
      })
      .catch((err: unknown) => {
        if (this.enablePromise !== enablePromise) throw err;
        this.enablePromise = null;
        this.enabled = false;
        this.frameRoutes.clear();
        log.warn("[browser-view] debugger domain enable failed", {
          error: describeLogError(err),
        });
        // A bare lease keeps the attachment and its detach listener; the next
        // full lease's `ready` enables again.
        if (
          this.bareLeases > 0 &&
          !this.disposed &&
          browserDebugger.isAttached()
        ) {
          throw err;
        }
        // Listeners off first, the order `detachIfUnleased` and `dispose` use:
        // the detach below is ours, and the detach listener exists to report
        // the ones we did not ask for.
        this.stopListening();
        if (this.attachedBySession && browserDebugger.isAttached()) {
          try {
            this.detachOwnedDebugger(browserDebugger);
          } catch (detachErr) {
            log.warn("[browser-view] debugger detach after enable failed", {
              error: describeLogError(detachErr),
            });
          }
        }
        this.attachedBySession = false;
        throw err;
      });
    this.enablePromise = enablePromise;
    return enablePromise;
  }

  dispose(): void {
    if (this.disposed) return;
    this.touchZoom.dispose();
    this.touchGestures.dispose();
    this.zoomedDrag.dispose();
    this.contextMenuDispatcher = null;
    this.disposed = true;
    this.unansweredInput.dispose();
    this.enablePromise = null;
    const browserDebugger = this.liveDebugger();
    if (browserDebugger === null || !browserDebugger.isAttached()) {
      this.retireMutations(Array.from(this.mutationRetireListeners));
      this.notePhysicalAttachmentRetired();
    }
    // Issue cleanup now, after any pending command and before another lease
    // can request touch. Waiting for the pending reply could race that lease.
    if (
      (this.touchEmulation ||
        this.touchApplied === true ||
        this.touchPending !== null) &&
      !this.attachedBySession &&
      browserDebugger !== null &&
      browserDebugger.isAttached()
    ) {
      this.queueTouchDisable(browserDebugger);
    }
    if (
      (this.viewportDensityOverride !== null ||
        this.viewportDensityClearOwed) &&
      !this.attachedBySession &&
      browserDebugger !== null &&
      browserDebugger.isAttached()
    ) {
      void browserDebugger
        .sendCommand(CLEAR_DEVICE_METRICS, {}, undefined)
        .catch(() => undefined);
    }
    this.viewportDensityOverride = null;
    this.viewportDensityClearOwed = false;
    this.touchEmulation = false;
    this.touchApplied = null;
    this.touchPending = null;
    this.stopListening();
    this.sessionEnd.abort();
    this.touchFrames.dropWindow();
    this.frameRoutes.rejectPending("Browser debug session was disposed");
    this.frameRoutes.clear();
    if (
      this.attachedBySession ||
      browserDebugger === null ||
      !browserDebugger.isAttached()
    ) {
      this.attachmentEnd.abort();
    }
    if (
      this.attachedBySession &&
      browserDebugger !== null &&
      browserDebugger.isAttached()
    ) {
      try {
        this.detachOwnedDebugger(browserDebugger);
      } catch (err) {
        log.warn("[browser-view] debugger detach failed", {
          error: describeLogError(err),
        });
      }
    }
    this.bindingCalledListeners.clear();
    this.documentsGoneListeners.clear();
    this.renewedListeners.clear();
  }

  private handleDebuggerMessage(args: readonly unknown[]): void {
    const event = readCdpEvent(args);
    if (event === null) return;
    if (event.method === "Target.detachedFromTarget") {
      const detached = event.params.sessionId;
      if (
        typeof detached === "string" &&
        this.claimedSessionIds.delete(detached)
      ) {
        this.endDocument(detached);
        return;
      }
      if (typeof detached === "string") {
        this.noteDocumentsGone(detached, null);
        this.touchFrames.invalidateSession(detached);
        this.endDocument(detached);
      }
      this.frameRoutes.handleTargetDetached(event.params);
      return;
    }
    if (event.method === "Page.frameAttached") {
      this.frameRoutes.handleFrameAttached(event.params, event.sessionId);
    } else if (event.method === "Page.frameNavigated") {
      if (
        event.sessionId !== undefined &&
        this.frameRoutes.isSessionPage(event.params, event.sessionId)
      )
        this.endDocument(event.sessionId);
      this.frameRoutes.handleFrameNavigated(event.params, event.sessionId);
    } else if (event.method === "Page.frameDetached") {
      this.frameRoutes.handleFrameDetached(event.params, event.sessionId);
    }
    if (event.sessionId !== undefined)
      this.touchFrames.noteWorld(event.method, event.sessionId, event.params);
    if (event.method === "Runtime.executionContextsCleared")
      this.noteDocumentsGone(event.sessionId, null);
    if (event.method === "Runtime.executionContextDestroyed") {
      const contextId = event.params["executionContextId"];
      if (typeof contextId === "number")
        this.noteDocumentsGone(event.sessionId, contextId);
    }
    if (event.method === "Runtime.bindingCalled") {
      if (event.sessionId !== undefined)
        this.touchFrames.noteBindingCalled(event.sessionId, event.params);
      for (const listener of this.bindingCalledListeners) {
        listener(event.params, event.sessionId);
      }
    }
  }

  private noteDocumentsGone(
    sessionId: string | undefined,
    contextId: number | null,
  ): void {
    for (const listener of this.documentsGoneListeners)
      listener(sessionId, contextId);
  }

  private handleDebuggerDetach(args: readonly unknown[]): void {
    const reason = args
      .map((value) => (typeof value === "string" ? value : null))
      .find((value) => value !== null);
    this.notePhysicalAttachmentRetired();
    this.stopListening();
    this.resetDetachedState();
    // The detached debugger took its interception with it.
    this.fileChooser.reset();
    this.onDetached(reason ?? "Debugger detached");
  }

  private ensureAttached(): BrowserViewDebugger {
    if (this.disposed) throw new Error("Browser debug session is disposed");
    const browserDebugger = this.webContents.debugger;
    if (!browserDebugger.isAttached()) {
      this.retireMutations(Array.from(this.mutationRetireListeners));
      this.notePhysicalAttachmentRetired();
      this.resetDetachedState();
      // A fresh attachment intercepts nothing, whatever the last one held.
      this.fileChooser.reset();
      browserDebugger.attach("1.3");
      this.attachedBySession = true;
    }
    return browserDebugger;
  }

  private detachIfUnleased(): void {
    if (this.leases > 0 || this.disposed) return;
    // A pending disable can fail after this release; queue a final disable
    // now so a later lease's request follows it on the attachment.
    if (
      this.bareLeases === 0 &&
      (this.touchEmulation ||
        this.touchApplied === true ||
        this.touchPending !== null) &&
      this.isAttached()
    ) {
      this.queueTouchDisable(this.webContents.debugger);
    }
    if (this.bareLeases === 0) {
      this.touchEmulation = false;
      this.touchApplied = null;
      this.touchPending = null;
    }
    // Nobody who set the override is left to want it back.
    this.forgetDeviceMetricsOverride();
    if (this.bareLeases === 0) {
      if (
        (this.viewportDensityOverride !== null ||
          this.viewportDensityClearOwed) &&
        !this.attachedBySession &&
        this.isAttached()
      ) {
        void this.webContents.debugger
          .sendCommand(CLEAR_DEVICE_METRICS, {}, undefined)
          .catch(() => {
            // Another client's attachment outlives this release.
            this.viewportDensityClearOwed =
              this.viewportDensityOverride === null && this.isAttached();
            // A lease taken meanwhile is already ready and sends none itself.
            if (this.leases > 0 || this.bareLeases > 0)
              this.sendOwedDensityClear();
          });
      }
      this.viewportDensityOverride = null;
      this.viewportDensityClearOwed = false;
    }
    if (this.bareLeases > 0) {
      // A bare lease keeps the attachment. The interception the last full
      // lease put on it comes off now; its domains stay up until the detach.
      this.syncFileChooserInterception();
      return;
    }
    const browserDebugger = this.liveDebugger();
    const attachedBySession = this.attachedBySession;
    const attached = browserDebugger !== null && browserDebugger.isAttached();
    // Someone else attached this debugger and keeps it. The interception this
    // session put on it comes off with the last lease; left on, it would
    // outlive every record of it and swallow the person's picker. The iframe
    // sessions go first: the reset below forgets them.
    if (attached && !attachedBySession) {
      this.frameRoutes.syncFileChooserInterception();
    }
    // Listeners off first: this detach is deliberate, and the detach listener
    // exists to report the ones we did not ask for.
    this.stopListening();
    this.resetDetachedState();
    if (browserDebugger === null || !attached) {
      this.retireMutations(Array.from(this.mutationRetireListeners));
      this.notePhysicalAttachmentRetired();
      return;
    }
    if (!attachedBySession) {
      void this.fileChooser.sync();
      return;
    }
    try {
      this.detachOwnedDebugger(browserDebugger);
    } catch (err) {
      log.warn("[browser-view] debugger detach failed", {
        error: describeLogError(err),
      });
    }
  }

  /** No set issued before this is recorded when it is answered. */
  private forgetDeviceMetricsOverride(): void {
    this.deviceMetricsOverride = null;
    this.deviceMetricsRecordAfter = this.deviceMetricsSetsIssued;
  }

  private failCommandsInFlight(): void {
    this.frameRoutes.rejectPending("Browser debugger detached while enabling");
    this.attachmentEnd.abort();
    this.attachmentEnd = new AbortController();
  }

  private resetDetachedState(): void {
    this.failCommandsInFlight();
    this.renewalWait = null;
    this.enabled = false;
    this.enablePromise = null;
    this.attachedBySession = false;
    this.attachmentGeneration += 1;
    this.isLetterDue = false;
    this.unansweredInput.reset();
    this.forgetViewportDensityApplied();
    this.touchApplied = null;
    this.touchPending = null;
    this.frameRoutes.resetForNewAttachment();
    this.pointerFrames.reset();
    this.personFrames.reset();
    this.touchFrames.reset();
    this.touchZoom.resetAttachment();
    this.touchGestures.resetAttachment();
    this.zoomedDrag.resetAttachment();
    // The attachment took every child session with it.
    this.claimedSessionIds.clear();
    // Only once the debugger has left, or is back.
    if (this.touchFrames.hasLeft() && !this.isSettlingTouch)
      void untilChromiumReturns().then(() => this.settleTouch());
  }

  private queueTouchDisable(browserDebugger: BrowserViewDebugger): void {
    try {
      void browserDebugger
        .sendCommand(
          "Emulation.setTouchEmulationEnabled",
          { enabled: false },
          undefined,
        )
        .catch(() => undefined);
    } catch {
      // The attachment can disappear between the check and the send.
    }
  }

  private raceWithDebugSessionEnd<T>(
    work: Promise<T>,
    message: string,
  ): Promise<T> {
    return untilEnded(
      this.raceWithAttachmentEnd(work, message),
      this.sessionEnd.signal,
      message,
    );
  }

  private raceWithAttachmentEnd<T>(
    work: Promise<T>,
    message: string,
  ): Promise<T> {
    return untilEnded(work, this.attachmentEnd.signal, message);
  }

  private startListening(): void {
    if (this.listening) return;
    const browserDebugger = this.webContents.debugger;
    browserDebugger.on("message", this.messageListener);
    browserDebugger.on("detach", this.detachListener);
    this.listeningDebugger = browserDebugger;
    this.listening = true;
  }

  private stopListeningIfIdle(): void {
    if (
      this.enabled ||
      this.enablePromise !== null ||
      this.bindingCalledListeners.size > 0 ||
      this.bareLeases > 0
    ) {
      return;
    }
    this.stopListening();
  }

  private stopListening(): void {
    if (!this.listening) return;
    this.listening = false;
    this.listeningDebugger = null;
    // A destroyed WebContents took its debugger, and our listeners on it,
    // down with it; there is nothing left to unsubscribe from.
    const browserDebugger = this.liveDebugger();
    if (browserDebugger === null) return;
    browserDebugger.off("message", this.messageListener);
    browserDebugger.off("detach", this.detachListener);
  }

  /**
   * Electron's `webContents.debugger` is a native getter that THROWS "Object
   * has been destroyed" once the WebContents is gone - it does not hand back
   * an inert debugger. Every path that can run AFTER the guest died (dispose
   * from the `destroyed` handler, the detach event that death emits, a lease
   * released late) reads the debugger through here so teardown unwinds
   * instead of throwing out of a lifecycle handler. Paths that need a live
   * debugger to do their work (`ensureAttached`, `startListening`) keep the
   * direct read: a throw there is a failed operation, reported to its caller.
   */
  private liveDebugger(): BrowserViewDebugger | null {
    if (this.webContents.isDestroyed()) return null;
    return this.webContents.debugger;
  }
}

type BrowserDebugWebContents = Pick<
  BrowserViewWebContents,
  | "id"
  | "hostWebContents"
  | "debugger"
  | "mainFrame"
  | "on"
  | "off"
  | "isDestroyed"
  | "reload"
  | "reloadIgnoringCache"
  | "getZoomFactor"
  | "sendInputEvent"
>;

/** `Page.getNavigationHistory`, read for how its entries were made. */
const navigationHistorySchema = z.object({
  currentIndex: z.number().int(),
  entries: z.array(z.object({ url: z.string(), transitionType: z.string() })),
});

/**
 * The current entry's address without its fragment when a form reached its
 * page: the entry, or the run of in-page anchor moves just before it, reads
 * `form_submit`. An anchor move leaves a `#` in the newer entry's address; an
 * entry at the same address without one is a document of its own and ends the
 * run. Null otherwise.
 *
 * Mirrors `formPageAddress` in the host's hidden-page reload; keep the two
 * identical.
 */
function formPageAddress(history: unknown): string | null {
  const parsed = navigationHistorySchema.safeParse(history);
  if (!parsed.success) return null;
  const { entries, currentIndex } = parsed.data;
  const current = entries[currentIndex];
  const page = current === undefined ? null : withoutFragment(current.url);
  if (page === null) return null;
  for (let at = currentIndex; at >= 0; at -= 1) {
    const entry = entries[at];
    if (entry === undefined || withoutFragment(entry.url) !== page) return null;
    if (entry.transitionType === "form_submit") return page;
    if (!entry.url.includes("#")) return null;
  }
  return null;
}

/** An address without its fragment; null when it does not parse. */
function withoutFragment(url: string): string | null {
  if (!URL.canParse(url)) return null;
  const parsed = new URL(url);
  parsed.hash = "";
  return parsed.href;
}

/** Signals a child frame session died while `around` waited to dispatch. */
class StalePointerSessionError extends Error {
  constructor() {
    super("Target frame session detached before dispatch.");
  }
}

/** Scales wheel deltas for a page drawn at `guestScale` without mutating `params`. */
function scaleWheelParams(
  command: Extract<
    BrowserCdpCommand,
    { kind: "cdpDispatchPointerEvent" | "cdpDispatchMouseEvent" }
  >,
  params: Record<string, unknown>,
  guestScale: number,
): Record<string, unknown> {
  const scale = wheelScaleOf(guestScale);
  const scaled = { ...params };
  if (command.deltaX !== null) scaled.deltaX = command.deltaX * scale;
  if (command.deltaY !== null) scaled.deltaY = command.deltaY * scale;
  return scaled;
}

/** Another click, wheel turn or page size: a glide under way is over. */
function endsGlide(command: BrowserCdpCommand): boolean {
  return (
    command.kind === "cdpSetDeviceMetricsOverride" ||
    ((command.kind === "cdpDispatchPointerEvent" ||
      command.kind === "cdpDispatchMouseEvent") &&
      command.type !== "mouseMoved")
  );
}

/** A pointer input that names a point, as the frame lookup reads it. */
function aimedPointerInput(
  command: BrowserCdpCommand,
): PointerFrameInput | null {
  if (
    command.kind !== "cdpDispatchPointerEvent" &&
    command.kind !== "cdpDispatchMouseEvent"
  )
    return null;
  return {
    type: command.type,
    x: command.x,
    y: command.y,
    button: command.button,
  };
}

function cdpFailure(
  command: BrowserCdpCommand,
  kind: BrowserCdpError["kind"],
  message: string,
  code: number | null,
): BrowserCdpResult {
  return { kind: command.kind, ok: false, error: { kind, message, code } };
}

function readCdpEvent(args: readonly unknown[]): CdpEvent | null {
  const method = args[1];
  if (typeof method !== "string") return null;
  const params = recordValue(args[2]) ?? {};
  // Electron hands the page's own events an empty session id.
  const sessionId =
    typeof args[3] === "string" && args[3] !== "" ? args[3] : undefined;
  return { method, params, sessionId };
}

function isDocumentChanged(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message === NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE
  );
}

/** What this input types at the page's caret, `text` as `FieldReports.typing`. */
function typedText(
  command: BrowserCdpCommand,
): { readonly text: string | null } | null {
  switch (command.kind) {
    case "cdpDispatchKeyEvent":
    case "cdpDispatchNativeKeyEvent":
      if (command.type === "char") return { text: command.text };
      return command.type === "keyUp" || onlyAnnouncesLetter(command)
        ? null
        : { text: null };
    case "cdpInsertText":
      return { text: command.text };
    default:
      return null;
  }
}

/** Whether this is the key down of a letter that its `char` types after it. */
function onlyAnnouncesLetter({
  key,
  text,
  modifiers,
  commands,
}: Extract<
  BrowserCdpCommand,
  { readonly kind: "cdpDispatchKeyEvent" | "cdpDispatchNativeKeyEvent" }
>): boolean {
  return (
    key !== null &&
    [...key].length === 1 &&
    !text &&
    // Shift alone makes no shortcut.
    ((modifiers ?? 0) & ~8) === 0 &&
    (commands ?? []).length === 0
  );
}

/** Whether this input may end a word half typed on the page. */
function mayEndWord(command: BrowserCdpCommand): boolean {
  switch (command.kind) {
    case "cdpDispatchKeyEvent":
    case "cdpDispatchNativeKeyEvent":
      return command.type !== "keyUp";
    case "cdpDispatchMouseEvent":
    case "cdpDispatchPointerEvent":
      return command.type === "mousePressed";
    case "cdpDispatchTouchEvent":
      return command.type === "touchStart";
    case "cdpInsertText":
      return true;
    default:
      return false;
  }
}

/**
 * `work`, or an error saying `message` once `ended` aborts first. `ended`
 * outlives many commands, and keeps nothing for one once it settles.
 */
function untilEnded<T>(
  work: Promise<T>,
  ended: AbortSignal,
  message: string,
): Promise<T> {
  return untilAborted(work, ended).catch((error: unknown) => {
    if (ended.aborted && error === ended.reason) throw new Error(message);
    throw error;
  });
}

function toViewportDensityMetrics(
  override: BrowserViewportDensityOverride,
): Record<string, unknown> {
  return {
    width: override.width,
    height: override.height,
    deviceScaleFactor: override.deviceScaleFactor,
    mobile: true,
    scale: override.scale,
  };
}

function scaleRootMouseCoords(
  x: number,
  y: number,
  densityScale: number,
): { readonly x: number; readonly y: number } {
  if (densityScale === 1 || (x < 0 && y < 0)) return { x, y };
  return { x: x * densityScale, y: y * densityScale };
}

const MOUSE_BUTTON_BITS = { left: 1, right: 2, middle: 4 } as const;

/** The buttons down after `mouse` and the keys with it, as the debugger has them. */
function heldInput(mouse: MouseInputEvent): {
  readonly buttons: number;
  readonly modifiers: number;
} {
  const held = new Set(mouse.modifiers);
  const own = mouse.button ?? "left";
  const bit = (isOn: boolean, value: number): number => (isOn ? value : 0);
  const isDown = (button: keyof typeof MOUSE_BUTTON_BITS): boolean =>
    button === own
      ? mouse.type === "mouseDown"
      : held.has(`${button}buttondown`);
  return {
    buttons:
      bit(isDown("left"), MOUSE_BUTTON_BITS.left) |
      bit(isDown("right"), MOUSE_BUTTON_BITS.right) |
      bit(isDown("middle"), MOUSE_BUTTON_BITS.middle),
    modifiers:
      bit(held.has("alt"), 1) |
      bit(held.has("control") || held.has("ctrl"), 2) |
      bit(held.has("meta") || held.has("command") || held.has("cmd"), 4) |
      bit(held.has("shift"), 8),
  };
}

function scaleRootMouseParams(
  params: Record<string, unknown>,
  densityScale: number,
): Record<string, unknown> {
  if (
    densityScale === 1 ||
    typeof params["x"] !== "number" ||
    typeof params["y"] !== "number" ||
    (params["x"] < 0 && params["y"] < 0)
  ) {
    return params;
  }
  return {
    ...params,
    x: params["x"] * densityScale,
    y: params["y"] * densityScale,
  };
}
