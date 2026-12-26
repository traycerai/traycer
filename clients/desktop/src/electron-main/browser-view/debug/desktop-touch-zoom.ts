import { z } from "zod";
import { recordValue } from "../guards";
import {
  type DesktopTabPinch,
  wheelScaleOf,
  type DesktopTouchInput,
  type DesktopTouchPlan,
  type DesktopTouchViewportMetrics,
} from "./desktop-touch-frames";
import { isZoomed } from "./desktop-zoomed-drag";
import { FingerPair } from "./finger-pair";

const TOUCH_ZOOM_WORLD = "traycerDesktopTouchZoom";
const TOUCH_ZOOM_BINDING = "traycerDesktopTouchZoomReport";

const MIN_PINCH_SPAN_DIP = 12;
const MIN_FOCAL_MOVE_DIP = 0.5;
/** Two fingers that scroll together drift apart by less. */
const LATE_PINCH_SPAN_DIP = 16;
/** An embedded page leaves a pinch this soon after it answered the first move. */
const EMBED_LEAVES_WITHIN_MS = 50;
/** A busy one does so before its next answer, or this soon after it. */
const EMBED_LEAVES_AFTER_ANSWER_MS = 16;
/** The longest a lift waits for that answer: the next tap waits behind it. */
const EMBED_ANSWER_LIMIT_MS = 500;
const TAP_SLOP_DIP = 12;
const DOUBLE_TAP_SLOP_DIP = 36;
const MAX_SINGLE_TAP_DURATION_MS = 280;
const DOUBLE_TAP_WINDOW_MS = 300;
const TAP_SETTLED_FALLBACK_MS = 80;
const DEFAULT_MIN_SCALE = 0.25;
const DEFAULT_MAX_SCALE = 5;

export interface DesktopTouchDispatchOutcome {
  readonly pageScaleFactor?: number;
  readonly tapDelayed?: boolean;
}

export interface DesktopTouchZoomObserverSink {
  readonly pageScale: (pageScaleFactor: number, ended: boolean) => void;
  readonly tapSettled: () => void;
}

export interface DesktopTouchZoomPort {
  readonly isReady: () => boolean;
  readonly isTouchApplied: () => boolean;
  readonly sendCommand: (
    method: string,
    params: Record<string, unknown>,
    sessionId: string | undefined,
  ) => Promise<unknown>;
  readonly readViewportMetrics: () => Promise<DesktopTouchViewportMetrics | null>;
  readonly onBindingCalled: (
    listener: (params: Record<string, unknown>) => void,
  ) => () => void;
  /** Cancels the touch for the page of `sessionId`, or the tab's own. */
  readonly cancelTouch: (sessionId: string | undefined) => Promise<void>;
  /** Whether the embedded page under both fingers leaves a pinch to the tab. */
  readonly isEmbedPinchFree: () => boolean;
  /** Whether that page handles the fingers itself. */
  readonly hasEmbedKept: () => boolean;
  /** Whether the tab's own page has scrolled with the fingers. */
  readonly hasTabScrolled: () => boolean;
  readonly onRenewed: (listener: (attached: boolean) => void) => () => void;
  readonly now: () => number;
}

interface FocalScrollState {
  readonly guestWidth: number;
  readonly guestHeight: number;
  readonly layoutWidth: number;
  readonly layoutHeight: number;
  readonly contentWidth: number;
  readonly contentHeight: number;
  visualX: number;
  visualY: number;
  wantVisualX: number;
  wantVisualY: number;
  wheelRemX: number;
  wheelRemY: number;
  currentScale: number;
}

interface PinchPolicy {
  readonly allowed: boolean;
  /** Whether the page has all moves of two fingers, by its style or by refusing them. */
  readonly isKept: boolean;
  readonly minScale: number;
  readonly maxScale: number;
}

interface PinchAnchor {
  /** Until the fingers pinch, where the host tells what both of them do. */
  readonly pair: FingerPair | null;
  /**
   * What the page said to a pinch where a `pair` landed. By the time it pinches,
   * the fingers or the page may have moved on, and something else lies there.
   */
  readonly landing: Promise<PinchPolicy | null> | null;
  isLandingAnswered: boolean;
  readonly spanDip: number;
  readonly focalDocX: number;
  readonly focalDocY: number;
  readonly anchorScale: number;
  readonly scroll: FocalScrollState;
  /** Where on the tile the page last followed the fingers to. */
  focalTileX: number;
  focalTileY: number;
  minScale: number;
  maxScale: number;
  /** When the embedded page answered the first move. */
  embedAnsweredAt: number | null;
  disallowed: boolean;
  isKept: boolean;
  /** Whether the page was asked after its first move. */
  isMoveAsked: boolean;
  zoomed: boolean;
}

/** The last step of a pinch that the embedded page has not left to the tab. */
interface UndoneStep {
  readonly leftBy: number;
  readonly isPinch: boolean;
  readonly sessionId: string | undefined;
  readonly told: PromiseWithResolvers<void>;
  readonly run: () => Promise<DesktopTouchDispatchOutcome>;
}

interface SingleTouchTrack {
  readonly startMs: number;
  readonly startTileX: number;
  readonly startTileY: number;
  lastTileX: number;
  lastTileY: number;
  maxTravelDip: number;
  sawMultiTouch: boolean;
}

interface CompletedTap {
  readonly atMs: number;
  readonly tileX: number;
  readonly tileY: number;
}

function desktopTouchZoomSource(): string {
  return String.raw`(() => {
  if (window !== window.top || globalThis.traycerDesktopTouchZoom) return;
  const report = globalThis.${TOUCH_ZOOM_BINDING};
  if (typeof report !== "function") return;
  const post = (msg) => { try { report(JSON.stringify(msg)); } catch {} };

  let singlePrevented = false;
  let multiPrevented = false;

  addEventListener("touchstart", (e) => {
    if (!e.isTrusted) return;
    if (e.touches.length <= 1) {
      singlePrevented = false;
      multiPrevented = false;
    }
    const count = e.touches.length;
    setTimeout(() => {
      if (!e.defaultPrevented) return;
      if (count >= 2) multiPrevented = true;
      else singlePrevented = true;
    }, 0);
  }, true);

  addEventListener("touchmove", (e) => {
    if (!e.isTrusted) return;
    const count = e.touches.length;
    setTimeout(() => {
      if (!e.defaultPrevented) return;
      if (count >= 2) multiPrevented = true;
      else singlePrevented = true;
    }, 0);
  }, true);

  const view = () => {
    const vv = window.visualViewport;
    return vv
      ? { scale: vv.scale || 1, x: vv.offsetLeft, y: vv.offsetTop, pageX: vv.pageLeft, pageY: vv.pageTop, width: vv.width, height: vv.height }
      : { scale: 1, x: 0, y: 0, pageX: window.scrollX, pageY: window.scrollY, width: innerWidth, height: innerHeight };
  };

  const fromTile = (tx, ty) => {
    const v = view();
    return { x: tx / v.scale + v.x, y: ty / v.scale + v.y };
  };

  const deepElementFromPoint = (x, y) => {
    let root = document;
    let hit = root.elementFromPoint(x, y);
    while (hit && hit.shadowRoot && hit.shadowRoot !== root) {
      root = hit.shadowRoot;
      const inner = root.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    return hit;
  };

  const computeFitScale = (v, canFit) => {
    const dipWidth = v.width * v.scale;
    if (!canFit || !(dipWidth > 0) || !Number.isFinite(dipWidth)) return 1;
    const root = document.documentElement;
    const body = document.body;
    const contentW = Math.max(
      dipWidth,
      root ? root.scrollWidth : 0,
      root ? root.clientWidth : 0,
      body ? body.scrollWidth : 0,
      body ? body.clientWidth : 0,
    );
    return contentW > 0 ? Math.max(${DEFAULT_MIN_SCALE}, Math.min(1, dipWidth / contentW)) : 1;
  };

  const hasDeviceWidthTag = () => {
    for (const tag of document.querySelectorAll('meta[name="viewport" i]')) {
      const content = tag.getAttribute("content") || "";
      if (content.split(/[,;]/).some((part) => /^\s*width\s*=\s*device-width\s*$/i.test(part))) return true;
    }
    return false;
  };

  // The scale a page sits at before any zoom: 1 with a device-width tag,
  // otherwise the scale that fits its content.
  const restingScale = (fitScale) => (hasDeviceWidthTag() ? 1 : fitScale);

  // Chrome's limits: a page zooms out until its content fits unless its tag
  // stops it sooner, and a maximum below the minimum gives way to it.
  const parseViewportPolicy = (fitScale) => {
    let userScalable = true;
    let minScale = ${DEFAULT_MIN_SCALE};
    let maxScale = ${DEFAULT_MAX_SCALE};
    for (const tag of document.querySelectorAll('meta[name="viewport" i]')) {
      const content = tag.getAttribute("content") || "";
      for (const rawPart of content.split(/[,;]/)) {
        const eq = rawPart.indexOf("=");
        if (eq === -1) continue;
        const key = rawPart.slice(0, eq).trim().toLowerCase();
        const val = rawPart.slice(eq + 1).trim().toLowerCase();
        if (key === "user-scalable") {
          if (val === "no" || val === "0" || val === "false") userScalable = false;
        } else if (key === "minimum-scale") {
          const n = Number.parseFloat(val);
          if (Number.isFinite(n) && n > 0) minScale = Math.max(0.25, Math.min(5, n));
        } else if (key === "maximum-scale") {
          const n = Number.parseFloat(val);
          if (Number.isFinite(n) && n > 0) maxScale = Math.max(${DEFAULT_MIN_SCALE}, Math.min(5, n));
        }
      }
    }
    maxScale = Math.max(minScale, maxScale);
    minScale = Math.min(maxScale, Math.max(minScale, fitScale));
    return { userScalable, minScale, maxScale };
  };

  const isDeviceWidth = (dipWidth) => {
    const tags = document.querySelectorAll('meta[name="viewport" i]');
    if (tags.length !== 1 || !Number.isFinite(dipWidth) || dipWidth <= 0) return false;
    const content = tags[0].getAttribute("content") || "";
    if (content.includes(";") || (content.match(/\bwidth\s*=/gi) || []).length !== 1) return false;
    const widths = content.split(",").filter((part) => /^\s*width\b/i.test(part));
    if (widths.length !== 1 || !/^\s*width\s*=\s*device-width\s*$/i.test(widths[0])) return false;
    const root = document.documentElement;
    const body = document.body;
    const vv = window.visualViewport;
    if (!root || !body || !vv || Math.abs(vv.scale - 1) > 0.02) return false;
    return root.clientWidth > 0 && Math.abs(root.clientWidth - dipWidth) <= 1 &&
      vv.width > 0 && Math.abs(vv.width - dipWidth) <= 1 &&
      Math.max(root.scrollWidth, body.scrollWidth) <= dipWidth + 1;
  };

  const checkTouchAction = (clientX, clientY, mode) => {
    let el = deepElementFromPoint(clientX, clientY) || document.documentElement;
    for (let cur = el; cur; cur = cur.assignedSlot || cur.parentElement || (cur.getRootNode && cur.getRootNode().host) || null) {
      if (cur.nodeType !== 1) continue;
      const ta = (getComputedStyle(cur).touchAction || "auto").trim().toLowerCase();
      if (mode === "pinch") {
        if (ta !== "auto" && ta !== "manipulation" && !ta.includes("pinch-zoom")) return false;
      } else {
        if (ta !== "auto") return false;
      }
    }
    return true;
  };

  const isInteractiveTarget = (el) => {
    for (let cur = el; cur; cur = cur.parentElement || (cur.getRootNode && cur.getRootNode().host) || null) {
      if (cur.nodeType !== 1) continue;
      const tag = cur.localName;
      if (tag === "input" || tag === "textarea" || tag === "select" || tag === "button" || tag === "label" || tag === "summary") return true;
      if ((tag === "a" || tag === "area") && cur.hasAttribute("href")) return true;
      if (cur.isContentEditable) return true;
      const role = (cur.getAttribute("role") || "").toLowerCase();
      if (role === "button" || role === "link" || role === "textbox" || role === "checkbox" || role === "switch" || role === "menuitem") return true;
    }
    return false;
  };

  globalThis.traycerDesktopTouchZoom = {
    pinchPolicy: (x0, y0, x1, y1, canFit, isEmbedded, hasLanded) =>
      new Promise((resolve) =>
        setTimeout(() => {
          const v = view();
          const vp = parseViewportPolicy(computeFitScale(v, canFit));
          const minScale = Math.max(${DEFAULT_MIN_SCALE}, Math.min(vp.minScale, v.scale));
          const p0 = fromTile(x0, y0);
          const p1 = fromTile(x1, y1);
          // Where the fingers landed was asked about at their landing.
          const isKept =
            // This page hears no finger on an embedded one.
            (!isEmbedded && multiPrevented) ||
            (!hasLanded &&
              !(checkTouchAction(p0.x, p0.y, "pinch") &&
                checkTouchAction(p1.x, p1.y, "pinch")));
          const allowed =
            vp.userScalable &&
            vp.maxScale - minScale >= 0.005 &&
            !isKept;
          resolve({
            allowed,
            isKept,
            minScale,
            maxScale: vp.maxScale,
          });
        }, 0),
      ),
    doubleTapPolicy: (tx, ty, canFit) =>
      new Promise((resolve) =>
        setTimeout(() => {
          const v = view();
          const dipWidth = v.width * v.scale;
          const fitScale = computeFitScale(v, canFit);
          const restScale = restingScale(fitScale);
          const vp = parseViewportPolicy(fitScale);
          const pt = fromTile(tx, ty);
          const hit = deepElementFromPoint(pt.x, pt.y) || document.documentElement;
          if (
            !vp.userScalable ||
            singlePrevented ||
            !checkTouchAction(pt.x, pt.y, "doubleTap") ||
            isInteractiveTarget(hit)
          ) {
            resolve({ allowed: false, nextScale: v.scale });
            return;
          }
          // The page's own limits bound where a double tap comes back to.
          const rest = Math.max(vp.minScale, Math.min(vp.maxScale, restScale));
          if (v.scale > rest * 1.05) {
            resolve({ allowed: true, nextScale: rest });
            return;
          }
          if (isDeviceWidth(dipWidth)) {
            resolve({ allowed: false, nextScale: v.scale });
            return;
          }
          let targetScale = restScale < 0.98 ? Math.max(1, restScale * 2) : 2;
          for (let cur = hit; cur && cur !== document.body && cur !== document.documentElement; cur = cur.parentElement) {
            const display = getComputedStyle(cur).display;
            if (display === "inline") continue;
            const rect = cur.getBoundingClientRect();
            if (rect.width > 40 && rect.width < dipWidth * 0.92) {
              const fit = dipWidth / (rect.width + 24);
              if (fit >= 1.25) {
                targetScale = Math.min(2.5, Math.max(1.5, fit));
              }
              break;
            }
          }
          const nextScale = Math.max(vp.minScale, Math.min(vp.maxScale, targetScale));
          resolve({ allowed: Math.abs(nextScale - v.scale) >= 0.05, nextScale });
        }, 0),
      ),
    scheduleTapSettled: (token) => {
      setTimeout(() => {
        post({ type: "tapSettled", token });
      }, 0);
      return true;
    },
    scrollLayout: (x, y) => {
      window.scrollTo({ left: x, top: y, behavior: "instant" });
      return true;
    },
    settledVisualOffset: () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => {
          const v = view();
          resolve({ ox: v.x, oy: v.y, scale: v.scale });
        }),
      ),
  };
  let reportedFittedScale = 1;
  const maybeReportFittedScale = () => {
    const s = view().scale;
    if (!(s > 0) || !Number.isFinite(s)) return;
    if (Math.abs(s - reportedFittedScale) <= 0.005) return;
    if (reportedFittedScale === 1 && Math.abs(s - 1) <= 0.005) return;
    reportedFittedScale = s;
    post({ type: "fittedScale", scale: s });
  };
  if (window.visualViewport && typeof window.visualViewport.addEventListener === "function") {
    window.visualViewport.addEventListener("resize", maybeReportFittedScale);
  }
  post({ type: "ready" });
  maybeReportFittedScale();
})();`;
}

const bindingPayloadSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ready") }).strict(),
  z
    .object({ type: z.literal("fittedScale"), scale: z.number().positive() })
    .strict(),
  z
    .object({
      type: z.literal("tapSettled"),
      token: z.number().int().positive(),
    })
    .strict(),
]);

const pinchPolicyResultSchema = z.object({
  result: z.object({
    value: z
      .object({
        allowed: z.boolean(),
        isKept: z.boolean(),
        minScale: z.number().positive(),
        maxScale: z.number().positive(),
      })
      .strict(),
  }),
});

const doubleTapPolicyResultSchema = z.object({
  result: z.object({
    value: z
      .object({
        allowed: z.boolean(),
        nextScale: z.number().positive(),
      })
      .strict(),
  }),
});

const settledVisualOffsetSchema = z.object({
  result: z.object({
    value: z
      .object({
        ox: z.number(),
        oy: z.number(),
        scale: z.number().positive(),
      })
      .strict(),
  }),
});

export class DesktopTouchZoom {
  private readonly port: DesktopTouchZoomPort;
  private readonly sinks = new Set<DesktopTouchZoomObserverSink>();
  private unlistenBinding: (() => void) | null = null;
  private unlistenRenewed: (() => void) | null = null;
  private contextId: number | null = null;
  private documentGeneration = 0;
  private gestureGeneration = 0;
  private undoneStep: UndoneStep | null = null;
  private scriptId: string | null = null;
  private installing: Promise<void> | null = null;
  private pinch: PinchAnchor | null = null;
  private lastPinchScroll: FocalScrollState | null = null;
  private pinchConsumedGesture = false;
  private awaitingZoomEndLift = false;
  private singleTrack: SingleTouchTrack | null = null;
  private lastCompletedTap: CompletedTap | null = null;
  private nextTapToken = 0;
  private readonly pendingTaps = new Map<number, NodeJS.Timeout>();
  private disposed = false;

  constructor(port: DesktopTouchZoomPort) {
    this.port = port;
    this.unlistenBinding = port.onBindingCalled((params) => {
      this.handleBindingCalled(params);
      if (this.port.isEmbedPinchFree() || this.port.hasEmbedKept())
        this.undoneStep?.told.resolve();
    });
    this.unlistenRenewed = port.onRenewed((attached) => {
      this.resetAttachment();
      if (attached && this.sinks.size > 0) {
        void this.ensureInstalled();
      }
    });
  }

  subscribe(sink: DesktopTouchZoomObserverSink): () => void {
    if (this.disposed) return () => undefined;
    this.sinks.add(sink);
    if (this.port.isReady()) {
      void this.ensureInstalled();
    }
    return () => {
      this.sinks.delete(sink);
    };
  }

  navigationStarted(): void {
    this.documentGeneration += 1;
    this.contextId = null;
    this.installing = null;
    this.forgetGesture();
    this.settleAllPendingTaps();
  }

  /**
   * Ends what the gesture began, but not that a pinch took it: Chromium has no
   * fingers since, on the next page too, and would refuse the rest of it.
   */
  private forgetGesture(): void {
    const { pinchConsumedGesture } = this;
    this.clearGestureState();
    this.pinchConsumedGesture = pinchConsumedGesture;
  }

  navigationSettled(): void {
    if (!this.disposed && this.port.isReady() && this.contextId === null) {
      void this.ensureInstalled();
    }
  }

  reset(): void {
    this.clearGestureState();
    this.settleAllPendingTaps();
  }

  /**
   * A busy embedded page tells whose the pinch is only after its last step, so
   * a lift first zooms for that one, and waits for the page's word. A move
   * zooms for it too. Nothing zooms between two steps: the next one may be on
   * its way, with its points measured at the scale before.
   */
  async catchUpBefore(
    type: DesktopTouchInput["type"],
    ensureSendable: () => void,
  ): Promise<DesktopTouchDispatchOutcome> {
    const step = this.undoneStep;
    if (step === null) return {};
    if (type === "touchEnd") await this.embedTold(step);
    if (this.undoneStep !== step) return {};
    this.undoneStep = null;
    if (type !== "touchEnd" || !this.port.isEmbedPinchFree()) return {};
    try {
      ensureSendable();
      return await step.run();
    } catch {
      return {};
    }
  }

  /**
   * Settles once the embedded page said whose the fingers are, or had the time
   * to. How long it needs depends on its work, so for a pinch it is asked
   * something else too. A scroll glides on from the lift and can't wait for that.
   */
  private async embedTold(step: UndoneStep): Promise<void> {
    const leftFor = step.leftBy - this.port.now();
    const timers = [
      setTimeout(
        step.told.resolve,
        step.isPinch ? EMBED_ANSWER_LIMIT_MS : leftFor,
      ),
    ];
    const answered = (): void => {
      // Fingers that moved on meanwhile have a newer step.
      if (this.undoneStep !== step) return step.told.resolve();
      timers.push(
        setTimeout(
          step.told.resolve,
          Math.max(step.leftBy - this.port.now(), EMBED_LEAVES_AFTER_ANSWER_MS),
        ),
      );
    };
    if (step.isPinch)
      void this.port
        .sendCommand("Runtime.evaluate", { expression: "0" }, step.sessionId)
        .then(answered, answered);
    await step.told.promise;
    for (const timer of timers) clearTimeout(timer);
  }

  /** What becomes of two fingers on an embedded page at a step not yet sent. */
  tabPinch(
    input: DesktopTouchInput,
    plan: DesktopTouchPlan,
    shown: number,
  ): DesktopTabPinch {
    if (plan.isPlain || !this.port.isTouchApplied()) return "leaves";
    if (this.pinch === null) return "waits";
    if (this.pinch.isKept) return "keeps";
    if (this.pinch.disallowed) return "leaves";
    const [first, second] = input.touchPoints;
    if (
      input.type !== "touchMove" ||
      input.touchPoints.length !== 2 ||
      first === undefined ||
      second === undefined ||
      !(this.pinch.spanDip > 0)
    )
      return "waits";
    const scale =
      plan.pageScale > 0 && Number.isFinite(plan.pageScale)
        ? plan.pageScale
        : 1;
    const fingers = input.touchPoints.map(({ id, x, y }) => ({
      id,
      x: x * scale,
      y: y * scale,
    }));
    if (
      !this.pinchConsumedGesture &&
      this.pinch.pair !== null &&
      !this.pinch.pair.wouldPinch(fingers, shown)
    )
      return "waits";
    const span = Math.hypot(second.x - first.x, second.y - first.y) * scale;
    // At its limit the tab zooms no more, and the embedded page is to stand too,
    // but not under fingers that scroll it and drift nearer on the way.
    const isPinch =
      changesScale(this.pinch, scaleAt(this.pinch, span)) ||
      (changesScale(this.pinch, wantedScale(this.pinch, span)) &&
        isMostlyPinch(
          this.pinch,
          span,
          ((first.x + second.x) / 2) * scale,
          ((first.y + second.y) / 2) * scale,
        ));
    if (!isPinch) return "waits";
    return this.pinch.isLandingAnswered ? "takes" : "asks";
  }

  /** The page has lost its fingers already: what they do next is a pinch's. */
  takeGesture(): void {
    this.pinchConsumedGesture = true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearGestureState();
    for (const timer of this.pendingTaps.values()) clearTimeout(timer);
    this.pendingTaps.clear();
    this.sinks.clear();
    this.unlistenBinding?.();
    this.unlistenBinding = null;
    this.unlistenRenewed?.();
    this.unlistenRenewed = null;
    if (this.scriptId !== null && this.port.isReady()) {
      const id = this.scriptId;
      this.scriptId = null;
      void this.port
        .sendCommand(
          "Page.removeScriptToEvaluateOnNewDocument",
          { identifier: id },
          undefined,
        )
        .catch(() => undefined);
    }
  }

  async ensureInstalled(): Promise<number | null> {
    if (this.disposed || !this.port.isReady()) return null;
    if (this.contextId !== null) return this.contextId;
    if (this.installing !== null) {
      await this.installing;
      return this.contextId;
    }
    const work = this.installWorld();
    this.installing = work;
    try {
      await work;
    } finally {
      if (this.installing === work) this.installing = null;
    }
    return this.contextId;
  }

  async beforeTouchDispatch(
    input: DesktopTouchInput,
    plan: DesktopTouchPlan,
  ): Promise<{ readonly suppressRawTouch: boolean }> {
    if (!this.port.isTouchApplied()) {
      this.pinchConsumedGesture = false;
      return { suppressRawTouch: false };
    }
    if (input.type === "touchStart") {
      await this.ensureInstalled();
      if (plan.previousContactCount === 0) {
        this.pinchConsumedGesture = false;
      }
    }
    if (this.pinchConsumedGesture) {
      if (input.type === "touchCancel" || plan.nextContactCount === 0) {
        this.pinchConsumedGesture = false;
      }
      return { suppressRawTouch: true };
    }
    return { suppressRawTouch: false };
  }

  async afterTouchDispatched(
    input: DesktopTouchInput,
    plan: DesktopTouchPlan,
    timestampSeconds: number | null,
    guestScale: number,
    densityScale: number,
    phoneLayout: boolean,
  ): Promise<DesktopTouchDispatchOutcome> {
    if (!this.port.isTouchApplied()) {
      this.clearGestureState();
      return {};
    }
    if (plan.isPlain) {
      this.forgetGesture();
      return {};
    }

    const scale =
      plan.pageScale > 0 && Number.isFinite(plan.pageScale)
        ? plan.pageScale
        : 1;
    const eventMs =
      timestampSeconds !== null && Number.isFinite(timestampSeconds)
        ? timestampSeconds * 1_000
        : this.port.now();

    if (input.type === "touchCancel") {
      const endedPinch =
        this.awaitingZoomEndLift || this.pinch?.zoomed === true;
      this.clearGestureState();
      if (endedPinch) {
        this.emitPageScale(scale, true);
      }
      return {};
    }

    // Track 1-finger tap trajectory
    if (
      input.type === "touchStart" &&
      plan.previousContactCount === 0 &&
      plan.nextContactCount === 1 &&
      input.touchPoints.length === 1
    ) {
      const pt = input.touchPoints[0];
      // A tap on an embedded page is that page's own.
      if (plan.recipient.kind === "oopif") {
        this.singleTrack = null;
        this.lastCompletedTap = null;
      } else if (pt !== undefined) {
        const tx = pt.x * scale;
        const ty = pt.y * scale;
        this.singleTrack = {
          startMs: eventMs,
          startTileX: tx,
          startTileY: ty,
          lastTileX: tx,
          lastTileY: ty,
          maxTravelDip: 0,
          sawMultiTouch: false,
        };
      }
    } else if (this.singleTrack !== null) {
      if (plan.nextContactCount >= 2 || input.touchPoints.length >= 2) {
        this.singleTrack.sawMultiTouch = true;
      } else if (input.type === "touchMove" && input.touchPoints.length === 1) {
        const pt = input.touchPoints[0];
        if (pt !== undefined) {
          const tx = pt.x * scale;
          const ty = pt.y * scale;
          this.singleTrack.lastTileX = tx;
          this.singleTrack.lastTileY = ty;
          const dist = Math.hypot(
            tx - this.singleTrack.startTileX,
            ty - this.singleTrack.startTileY,
          );
          if (dist > this.singleTrack.maxTravelDip) {
            this.singleTrack.maxTravelDip = dist;
          }
        }
      }
    }

    // The step names the fingers that lifted. Those left are measured afresh
    // at their next move.
    if (input.type === "touchEnd" && plan.nextContactCount > 0) {
      this.pinch = null;
      return {};
    }

    // Once a pinch took the gesture the page gets no raw touches, so a finger
    // left alone moves the page from here too, at the scale the pinch left.
    const contacts = plan.nextContactCount;
    if (
      input.touchPoints.length === contacts &&
      (contacts === 2 || (contacts === 1 && this.pinchConsumedGesture))
    ) {
      const p0 = input.touchPoints[0];
      const p1 = input.touchPoints[contacts - 1];
      if (p0 !== undefined && p1 !== undefined) {
        const x0 = p0.x * scale;
        const y0 = p0.y * scale;
        const x1 = p1.x * scale;
        const y1 = p1.y * scale;
        const span = Math.hypot(x1 - x0, y1 - y0);
        const midX = (x0 + x1) / 2;
        const midY = (y0 + y1) / 2;

        const fingers = input.touchPoints.map(({ id, x, y }) => ({
          id,
          x: x * scale,
          y: y * scale,
        }));
        const before = this.pinch;
        const isMove = input.type === "touchMove" && before !== null;
        const goes =
          isMove && !this.pinchConsumedGesture && !before.disallowed
            ? before.pair?.follow(fingers, guestScale * densityScale)
            : undefined;
        // Chromium scrolls with them, as with one finger.
        if (goes === "scroll") {
          // A page may refuse only the moves, which its landing didn't tell.
          if (
            before !== null &&
            !before.isMoveAsked &&
            plan.recipient.kind !== "oopif"
          ) {
            before.isMoveAsked = true;
            void this.evaluatePinchPolicy(
              x0,
              y0,
              x1,
              y1,
              phoneLayout,
              false,
              true,
            ).then((policy) => {
              if (policy?.isKept === true) before.isKept = true;
            });
          }
          return {};
        }
        const isLate = goes === "late pinch";

        // Any change of fingers starts from the span the pair has now: the pair may
        // be a different one, or have moved while a third finger was down.
        if (!isMove || isLate) {
          const gesture = this.gestureGeneration;
          // The page may have gone on scrolling since the plan was made.
          const vp =
            (isLate && this.port.hasTabScrolled() ? null : plan.viewport) ??
            (await this.port.readViewportMetrics());
          if (!this.gestureCurrent(gesture)) return {};
          if (vp !== null && (contacts === 1 || span >= MIN_PINCH_SPAN_DIP)) {
            const guestWidth = vp.clientWidth * vp.scale;
            const guestHeight = vp.clientHeight * vp.scale;
            const layoutWidth = Math.max(1, vp.layoutWidth);
            const layoutHeight = Math.max(1, vp.layoutHeight);
            const pair =
              plan.isPaired && !isLate && !isZoomed(vp)
                ? new FingerPair(fingers)
                : null;
            const isOnEmbed = plan.recipient.kind === "oopif";
            // The embedded page never tells that the one around it refuses.
            const asked =
              !isLate && contacts === 2 && (isOnEmbed || pair !== null)
                ? this.evaluatePinchPolicy(
                    x0,
                    y0,
                    x1,
                    y1,
                    phoneLayout,
                    isOnEmbed,
                    false,
                  )
                : null;
            const landing =
              isLate && before !== null ? before.landing : pair && asked;
            const answer = asked ?? landing;
            const pinch: PinchAnchor = {
              pair,
              landing,
              isLandingAnswered: answer === null,
              spanDip: span,
              focalDocX: vp.pageX + midX / vp.scale,
              focalDocY: vp.pageY + midY / vp.scale,
              anchorScale: vp.scale,
              scroll: {
                guestWidth,
                guestHeight,
                layoutWidth,
                layoutHeight,
                contentWidth: Math.max(vp.contentWidth, layoutWidth),
                contentHeight: Math.max(vp.contentHeight, layoutHeight),
                visualX: vp.offsetX,
                visualY: vp.offsetY,
                wantVisualX: vp.offsetX,
                wantVisualY: vp.offsetY,
                wheelRemX: 0,
                wheelRemY: 0,
                currentScale: vp.scale,
              },
              focalTileX: midX,
              focalTileY: midY,
              minScale: DEFAULT_MIN_SCALE,
              maxScale: DEFAULT_MAX_SCALE,
              embedAnsweredAt: null,
              disallowed: false,
              isKept: false,
              isMoveAsked: false,
              zoomed: false,
            };
            this.pinch = pinch;
            void answer?.then((policy) => {
              if (policy === null || this.pinch !== pinch) return;
              pinch.isLandingAnswered = true;
              if (!policy.allowed) {
                pinch.disallowed = true;
                pinch.isKept = policy.isKept;
                this.undoneStep?.told.resolve();
                this.undoneStep = null;
                return;
              }
              pinch.minScale = policy.minScale;
              pinch.maxScale = policy.maxScale;
            });
          } else {
            this.pinch = null;
          }
          return {};
        }

        if (
          input.type === "touchMove" &&
          this.pinch !== null &&
          !this.pinch.disallowed
        ) {
          const activePinch = this.pinch;
          const gesture = this.gestureGeneration;
          const stepCurrent = (): boolean =>
            this.pinch === activePinch && this.gestureCurrent(gesture);
          // The landing's refusal can come while this step waits for an answer.
          const mayZoom = (): boolean =>
            !activePinch.disallowed && stepCurrent();
          const isEmbedded = plan.recipient.kind === "oopif";
          if (!activePinch.zoomed && contacts === 2) {
            if (
              isEmbedded &&
              !this.pinchConsumedGesture &&
              !this.port.isEmbedPinchFree()
            ) {
              activePinch.embedAnsweredAt ??= this.port.now();
              // Fingers that came back since the last move have no pinch left.
              this.undoneStep =
                this.port.hasEmbedKept() ||
                Math.abs(span - activePinch.spanDip) <= LATE_PINCH_SPAN_DIP
                  ? null
                  : {
                      leftBy:
                        activePinch.embedAnsweredAt + EMBED_LEAVES_WITHIN_MS,
                      isPinch: isMostlyPinch(activePinch, span, midX, midY),
                      sessionId: plan.sessionId,
                      told: Promise.withResolvers<void>(),
                      run: () =>
                        this.afterTouchDispatched(
                          input,
                          plan,
                          timestampSeconds,
                          guestScale,
                          densityScale,
                          phoneLayout,
                        ),
                    };
              return {};
            }
            // It came before this one, which now zooms itself.
            this.undoneStep = null;
            const { landing } = activePinch;
            const asked = this.evaluatePinchPolicy(
              x0,
              y0,
              x1,
              y1,
              phoneLayout,
              isEmbedded,
              landing !== null,
            );
            const landed = landing === null ? null : await landing;
            const policy =
              landing === null || landed?.allowed === true
                ? await asked
                : landed;
            if (policy === null || !policy.allowed) {
              if (this.pinch === activePinch) {
                activePinch.disallowed = true;
                activePinch.isKept ||= policy?.isKept === true;
              }
              return {};
            }
            activePinch.minScale = policy.minScale;
            activePinch.maxScale = policy.maxScale;
          }
          if (!mayZoom()) return {};
          const nextScale = scaleAt(
            activePinch,
            contacts === 1 ? activePinch.spanDip : span,
          );
          // Until a pinch takes the gesture, the page scrolls itself. A zoomed
          // one goes the wrong way in a tab the window draws smaller, and two
          // fingers that move in one step may never change the scale.
          const isTaken =
            this.pinchConsumedGesture ||
            (plan.isPaired && isZoomed(plan.viewport));
          if (
            !changesScale(activePinch, nextScale) &&
            (!isTaken ||
              Math.hypot(
                midX - activePinch.focalTileX,
                midY - activePinch.focalTileY,
              ) < MIN_FOCAL_MOVE_DIP)
          ) {
            return {};
          }
          if (!activePinch.zoomed) {
            activePinch.zoomed = true;
            this.awaitingZoomEndLift = true;
            if (!this.pinchConsumedGesture) {
              this.pinchConsumedGesture = true;
              const cancelled = this.port.cancelTouch(plan.sessionId);
              // An embedded page's process may be too busy to answer.
              if (!isEmbedded) await cancelled;
            }
            const freshVp = await this.port.readViewportMetrics();
            if (freshVp !== null && stepCurrent()) {
              activePinch.scroll.visualX = freshVp.offsetX;
              activePinch.scroll.visualY = freshVp.offsetY;
              activePinch.scroll.currentScale = freshVp.scale;
            }
          }
          if (!mayZoom()) return {};
          const applied = await this.applyScaleWithFocalPoint(
            nextScale,
            activePinch.focalDocX,
            activePinch.focalDocY,
            midX,
            midY,
            guestScale,
            densityScale,
            activePinch.scroll,
          );
          if (!applied || !stepCurrent()) return {};
          activePinch.focalTileX = midX;
          activePinch.focalTileY = midY;
          this.lastPinchScroll = activePinch.scroll;
          this.emitPageScale(nextScale, false);
          return { pageScaleFactor: nextScale };
        }
      }
    } else if (plan.nextContactCount < 2) {
      if (this.pinch !== null) {
        this.pinch = null;
      }
      if (plan.nextContactCount === 0 && this.awaitingZoomEndLift) {
        this.awaitingZoomEndLift = false;
        const settled = this.lastPinchScroll;
        this.lastPinchScroll = null;
        if (settled !== null) {
          const gesture = this.gestureGeneration;
          await this.settleAfterRaf(settled, guestScale, densityScale);
          if (!this.gestureCurrent(gesture)) return {};
        }
        this.emitPageScale(scale, true);
      }
    }

    // Single-finger tap lift. Only a quick one counts towards a double tap, but
    // any of them can click, and a focus that moves into a frame reaches the
    // page around it a moment after this lift is answered.
    if (input.type === "touchEnd" && plan.nextContactCount === 0) {
      const track = this.singleTrack;
      this.singleTrack = null;
      if (
        track !== null &&
        !track.sawMultiTouch &&
        track.maxTravelDip <= TAP_SLOP_DIP
      ) {
        const quick = eventMs - track.startMs <= MAX_SINGLE_TAP_DURATION_MS;
        const tx = track.lastTileX;
        const ty = track.lastTileY;
        const prev = this.lastCompletedTap;
        let zoomedScale: number | undefined;
        if (
          quick &&
          prev !== null &&
          eventMs >= prev.atMs &&
          eventMs - prev.atMs <= DOUBLE_TAP_WINDOW_MS &&
          Math.hypot(tx - prev.tileX, ty - prev.tileY) <= DOUBLE_TAP_SLOP_DIP
        ) {
          this.lastCompletedTap = null;
          // A hand-back or a navigation while the page is asked ends the
          // gesture: its zoom must not land on the page that follows.
          const gesture = this.gestureGeneration;
          const current = (): boolean => this.gestureCurrent(gesture);
          const policy = await this.evaluateDoubleTapPolicy(
            tx,
            ty,
            phoneLayout,
          );
          if (policy !== null && policy.allowed && current()) {
            const vp = await this.port.readViewportMetrics();
            if (vp !== null && current()) {
              const guestWidth = vp.clientWidth * vp.scale;
              const guestHeight = vp.clientHeight * vp.scale;
              const layoutWidth = Math.max(1, vp.layoutWidth);
              const layoutHeight = Math.max(1, vp.layoutHeight);
              const focalDocX = vp.pageX + tx / vp.scale;
              const focalDocY = vp.pageY + ty / vp.scale;
              const applied = await this.applyScaleWithFocalPoint(
                policy.nextScale,
                focalDocX,
                focalDocY,
                tx,
                ty,
                guestScale,
                densityScale,
                {
                  guestWidth,
                  guestHeight,
                  layoutWidth,
                  layoutHeight,
                  contentWidth: Math.max(vp.contentWidth, layoutWidth),
                  contentHeight: Math.max(vp.contentHeight, layoutHeight),
                  visualX: vp.offsetX,
                  visualY: vp.offsetY,
                  wantVisualX: vp.offsetX,
                  wantVisualY: vp.offsetY,
                  wheelRemX: 0,
                  wheelRemY: 0,
                  currentScale: vp.scale,
                },
              );
              if (applied && current()) {
                zoomedScale = policy.nextScale;
                this.emitPageScale(policy.nextScale, true);
              }
            }
          }
        } else if (quick) {
          this.lastCompletedTap = { atMs: eventMs, tileX: tx, tileY: ty };
        }

        const tapDelayed = this.scheduleTapSettled();
        return {
          ...(zoomedScale !== undefined
            ? { pageScaleFactor: zoomedScale }
            : {}),
          ...(tapDelayed ? { tapDelayed: true } : {}),
        };
      }
    }

    return {};
  }

  private async applyScaleWithFocalPoint(
    nextScale: number,
    focalDocX: number,
    focalDocY: number,
    focalTileX: number,
    focalTileY: number,
    guestScale: number,
    densityScale: number,
    scroll: FocalScrollState,
  ): Promise<boolean> {
    const gesture = this.gestureGeneration;
    try {
      await this.port.sendCommand(
        "Emulation.setPageScaleFactor",
        { pageScaleFactor: nextScale },
        undefined,
      );
    } catch {
      return false;
    }
    if (!this.gestureCurrent(gesture)) return false;
    const {
      guestWidth,
      guestHeight,
      layoutWidth,
      layoutHeight,
      contentWidth,
      contentHeight,
    } = scroll;
    const visibleWidth = guestWidth / nextScale;
    const visibleHeight = guestHeight / nextScale;
    const maxVisualX = Math.max(0, layoutWidth - visibleWidth);
    const maxVisualY = Math.max(0, layoutHeight - visibleHeight);
    const curVisualX = clamp(scroll.visualX, 0, maxVisualX);
    const curVisualY = clamp(scroll.visualY, 0, maxVisualY);

    const maxPageX = Math.max(0, contentWidth - visibleWidth);
    const maxPageY = Math.max(0, contentHeight - visibleHeight);
    const wantPageX = clamp(focalDocX - focalTileX / nextScale, 0, maxPageX);
    const wantPageY = clamp(focalDocY - focalTileY / nextScale, 0, maxPageY);

    const maxLayoutX = Math.max(0, contentWidth - layoutWidth);
    const maxLayoutY = Math.max(0, contentHeight - layoutHeight);
    const wantLayoutX = clamp(wantPageX, 0, maxLayoutX);
    const wantLayoutY = clamp(wantPageY, 0, maxLayoutY);
    const wantVisualX = clamp(wantPageX - wantLayoutX, 0, maxVisualX);
    const wantVisualY = clamp(wantPageY - wantLayoutY, 0, maxVisualY);

    if (maxLayoutX > 0 || maxLayoutY > 0) {
      await this.evaluateScrollLayout(wantLayoutX, wantLayoutY);
      if (!this.gestureCurrent(gesture)) return false;
    }

    const dVisualX = wantVisualX - curVisualX;
    const dVisualY = wantVisualY - curVisualY;
    const displayScale = wheelScaleOf(guestScale);
    // Chromium's `ui::MouseWheelEvent` quantizes wheel offsets to integers;
    // carrying the fractional remainder across pinch steps prevents sub-pixel
    // drift even under `k = 2.5` phone-density transforms (`scale ≈ 0.24`).
    const rawWheelDX = dVisualX * displayScale * nextScale + scroll.wheelRemX;
    const rawWheelDY = dVisualY * displayScale * nextScale + scroll.wheelRemY;
    const sendWheelDX = Math.round(rawWheelDX);
    const sendWheelDY = Math.round(rawWheelDY);
    scroll.wheelRemX = rawWheelDX - sendWheelDX;
    scroll.wheelRemY = rawWheelDY - sendWheelDY;
    if (sendWheelDX !== 0 || sendWheelDY !== 0) {
      const k =
        densityScale > 0 && Number.isFinite(densityScale) ? densityScale : 1;
      // Aiming outside the guest's CSS box bypasses DOM hit-testing so zero
      // `wheel` events reach the page and inner scrollable elements never
      // intercept root visual-viewport focal panning.
      const wheelX = Math.round((Math.ceil(guestWidth) + 16) * k);
      const wheelY = Math.round((Math.ceil(guestHeight) + 16) * k);
      await this.port
        .sendCommand(
          "Input.dispatchMouseEvent",
          {
            type: "mouseWheel",
            x: wheelX,
            y: wheelY,
            deltaX: sendWheelDX,
            deltaY: sendWheelDY,
          },
          undefined,
        )
        .catch(() => undefined);
    }

    scroll.visualX = wantVisualX;
    scroll.visualY = wantVisualY;
    scroll.wantVisualX = wantVisualX;
    scroll.wantVisualY = wantVisualY;
    scroll.currentScale = nextScale;
    return true;
  }

  private async settleAfterRaf(
    scroll: FocalScrollState,
    guestScale: number,
    densityScale: number,
  ): Promise<void> {
    const gesture = this.gestureGeneration;
    const contextId = await this.ensureInstalled();
    if (contextId === null) return;
    const raw = await this.port
      .sendCommand(
        "Runtime.evaluate",
        {
          contextId,
          expression:
            "globalThis.traycerDesktopTouchZoom?.settledVisualOffset() ?? null",
          awaitPromise: true,
          returnByValue: true,
        },
        undefined,
      )
      .catch(() => null);
    if (!this.gestureCurrent(gesture)) return;
    const parsed = settledVisualOffsetSchema.safeParse(raw);
    if (!parsed.success) return;
    const { ox, oy, scale } = parsed.data.result.value;
    const errX = scroll.wantVisualX - ox;
    const errY = scroll.wantVisualY - oy;
    if (Math.abs(errX) < 0.5 && Math.abs(errY) < 0.5) return;
    const displayScale = wheelScaleOf(guestScale);
    const sendDX = Math.round(errX * displayScale * scale);
    const sendDY = Math.round(errY * displayScale * scale);
    if (sendDX === 0 && sendDY === 0) return;
    const k =
      densityScale > 0 && Number.isFinite(densityScale) ? densityScale : 1;
    const wheelX = Math.round((Math.ceil(scroll.guestWidth) + 16) * k);
    const wheelY = Math.round((Math.ceil(scroll.guestHeight) + 16) * k);
    await this.port
      .sendCommand(
        "Input.dispatchMouseEvent",
        {
          type: "mouseWheel",
          x: wheelX,
          y: wheelY,
          deltaX: sendDX,
          deltaY: sendDY,
        },
        undefined,
      )
      .catch(() => undefined);
  }

  private scheduleTapSettled(): boolean {
    if (this.sinks.size === 0) return false;
    const token = (this.nextTapToken += 1);
    const fallback = setTimeout(() => {
      this.settlePendingTap(token);
    }, TAP_SETTLED_FALLBACK_MS);
    this.pendingTaps.set(token, fallback);
    if (this.contextId !== null && this.port.isReady()) {
      void this.port
        .sendCommand(
          "Runtime.evaluate",
          {
            contextId: this.contextId,
            expression: `globalThis.traycerDesktopTouchZoom?.scheduleTapSettled(${token}) ?? false`,
            returnByValue: true,
          },
          undefined,
        )
        .catch(() => {
          this.settlePendingTap(token);
        });
    }
    return true;
  }

  private settlePendingTap(token: number): void {
    const timer = this.pendingTaps.get(token);
    if (timer === undefined) return;
    clearTimeout(timer);
    this.pendingTaps.delete(token);
    for (const sink of this.sinks) sink.tapSettled();
  }

  private settleAllPendingTaps(): void {
    if (this.pendingTaps.size === 0) return;
    for (const timer of this.pendingTaps.values()) clearTimeout(timer);
    this.pendingTaps.clear();
    for (const sink of this.sinks) sink.tapSettled();
  }

  private emitPageScale(pageScaleFactor: number, ended: boolean): void {
    for (const sink of this.sinks) sink.pageScale(pageScaleFactor, ended);
  }

  /**
   * False once a hand-back or a navigation ended the gesture that read
   * `generation`: what it was waiting for must not act on the page.
   */
  private gestureCurrent(generation: number): boolean {
    return this.gestureGeneration === generation && this.port.isTouchApplied();
  }

  private clearGestureState(): void {
    this.gestureGeneration += 1;
    this.undoneStep?.told.resolve();
    this.undoneStep = null;
    this.pinch = null;
    this.lastPinchScroll = null;
    this.pinchConsumedGesture = false;
    this.awaitingZoomEndLift = false;
    this.singleTrack = null;
    this.lastCompletedTap = null;
  }

  private async evaluateScrollLayout(x: number, y: number): Promise<void> {
    const contextId = await this.ensureInstalled();
    if (contextId === null) return;
    await this.port
      .sendCommand(
        "Runtime.evaluate",
        {
          contextId,
          expression: `globalThis.traycerDesktopTouchZoom?.scrollLayout(${x}, ${y}) ?? false`,
          returnByValue: true,
        },
        undefined,
      )
      .catch(() => undefined);
  }

  /** The debugger went away, and with it the page's script and binding. */
  resetAttachment(): void {
    this.documentGeneration += 1;
    this.contextId = null;
    this.scriptId = null;
    this.installing = null;
    this.clearGestureState();
    this.settleAllPendingTaps();
  }

  private async evaluatePinchPolicy(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    canFit: boolean,
    isEmbedded: boolean,
    hasLanded: boolean,
  ): Promise<PinchPolicy | null> {
    const contextId = await this.ensureInstalled();
    if (contextId === null) return null;
    const raw = await this.port
      .sendCommand(
        "Runtime.evaluate",
        {
          contextId,
          expression: `globalThis.traycerDesktopTouchZoom?.pinchPolicy(${x0}, ${y0}, ${x1}, ${y1}, ${canFit}, ${isEmbedded}${hasLanded ? ", true" : ""}) ?? null`,
          awaitPromise: true,
          returnByValue: true,
        },
        undefined,
      )
      .catch(() => null);
    const parsed = pinchPolicyResultSchema.safeParse(raw);
    return parsed.success ? parsed.data.result.value : null;
  }

  private async evaluateDoubleTapPolicy(
    tx: number,
    ty: number,
    canFit: boolean,
  ): Promise<{ readonly allowed: boolean; readonly nextScale: number } | null> {
    const contextId = await this.ensureInstalled();
    if (contextId === null) return null;
    const raw = await this.port
      .sendCommand(
        "Runtime.evaluate",
        {
          contextId,
          expression: `globalThis.traycerDesktopTouchZoom?.doubleTapPolicy(${tx}, ${ty}, ${canFit}) ?? null`,
          awaitPromise: true,
          returnByValue: true,
        },
        undefined,
      )
      .catch(() => null);
    const parsed = doubleTapPolicyResultSchema.safeParse(raw);
    return parsed.success ? parsed.data.result.value : null;
  }

  private async installWorld(): Promise<void> {
    const documentGeneration = this.documentGeneration;
    if (this.disposed || !this.port.isReady()) return;
    const source = desktopTouchZoomSource();
    await this.port
      .sendCommand(
        "Runtime.addBinding",
        {
          name: TOUCH_ZOOM_BINDING,
          executionContextName: TOUCH_ZOOM_WORLD,
        },
        undefined,
      )
      .catch(() => undefined);
    if (this.scriptId === null) {
      const added = recordValue(
        await this.port
          .sendCommand(
            "Page.addScriptToEvaluateOnNewDocument",
            {
              source,
              worldName: TOUCH_ZOOM_WORLD,
              runImmediately: true,
            },
            undefined,
          )
          .catch(() => null),
      );
      if (typeof added?.["identifier"] === "string") {
        this.scriptId = added["identifier"];
      }
    }
    if (this.contextId !== null || this.disposed || !this.port.isReady())
      return;
    const tree = recordValue(
      await this.port
        .sendCommand("Page.getFrameTree", {}, undefined)
        .catch(() => null),
    );
    const frameId = recordValue(recordValue(tree?.["frameTree"])?.["frame"])?.[
      "id"
    ];
    if (typeof frameId !== "string") return;
    const world = recordValue(
      await this.port
        .sendCommand(
          "Page.createIsolatedWorld",
          {
            frameId,
            worldName: TOUCH_ZOOM_WORLD,
          },
          undefined,
        )
        .catch(() => null),
    );
    const executionContextId = world?.["executionContextId"];
    if (typeof executionContextId !== "number") return;
    await this.port
      .sendCommand(
        "Runtime.evaluate",
        {
          contextId: executionContextId,
          expression: source,
        },
        undefined,
      )
      .catch(() => undefined);
    // A navigation while this ran left the world it made behind; the new
    // document's own script reports its world.
    if (this.documentGeneration !== documentGeneration) return;
    this.contextId = executionContextId;
  }

  private handleBindingCalled(params: Record<string, unknown>): void {
    if (
      this.disposed ||
      params["name"] !== TOUCH_ZOOM_BINDING ||
      typeof params["executionContextId"] !== "number" ||
      typeof params["payload"] !== "string" ||
      params["payload"].length > 4096
    ) {
      return;
    }
    let decoded: unknown;
    try {
      decoded = JSON.parse(params["payload"]);
    } catch {
      return;
    }
    const parsed = bindingPayloadSchema.safeParse(decoded);
    if (!parsed.success) return;
    if (parsed.data.type === "ready") {
      this.contextId = params["executionContextId"];
      return;
    }
    if (params["executionContextId"] !== this.contextId) return;
    if (parsed.data.type === "fittedScale") {
      if (
        this.port.isTouchApplied() &&
        this.pinch === null &&
        !this.awaitingZoomEndLift
      ) {
        this.emitPageScale(parsed.data.scale, true);
      }
      return;
    }
    this.settlePendingTap(parsed.data.token);
  }
}

/** The scale a pinch asks for with its fingers `span` apart. */
function scaleAt(pinch: PinchAnchor, span: number): number {
  return clamp(wantedScale(pinch, span), pinch.minScale, pinch.maxScale);
}

function wantedScale(pinch: PinchAnchor, span: number): number {
  return pinch.spanDip > 0
    ? (pinch.anchorScale * span) / pinch.spanDip
    : pinch.anchorScale;
}

/** Whether the fingers changed their distance by more than their middle went. */
function isMostlyPinch(
  pinch: PinchAnchor,
  span: number,
  midX: number,
  midY: number,
): boolean {
  return (
    Math.abs(span - pinch.spanDip) >
    Math.hypot(midX - pinch.focalTileX, midY - pinch.focalTileY)
  );
}

function changesScale(pinch: PinchAnchor, scale: number): boolean {
  return Math.abs(scale - pinch.scroll.currentScale) >= 0.005;
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}
