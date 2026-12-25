import { z } from "zod";
import { recordValue, stringValue } from "../guards";
import { DragLine } from "./drag-line";
import { REST_MS } from "./embed-scroll";
import { SCROLL_ROOM, sureWay, type SureWay } from "./page-scroll-room";
import {
  wheelScaleOf,
  type DesktopTouchInput,
  type DesktopTouchPlan,
  type DesktopTouchPoint,
  type DesktopTouchViewportMetrics,
} from "./desktop-touch-frames";

const DRAG_WORLD = "traycerDesktopZoomedDrag";

/** The finger's travel, in the phone's pixels, after which the drag is judged. */
const JUDGE_AFTER_DIP = 15;
/**
 * Chromium keeps a finger's moves from the page for this many pixels of the
 * window. The page can refuse the drag only with the first one after that.
 */
const CHROMIUM_SLOP_DIP = 15;
/** How far past Chromium's slop the move is sent that the page can refuse. */
const PAST_SLOP_DIP = 2;
/** A finger this much nearer to its start than it has been has turned back. */
const TURNED_BACK_DIP = 3;
/** A phone's own browser scrolls after about this much. */
const JUDGE_SLOW_AFTER_DIP = 10;
/** A finger that has been down this long will soon count as a long press. */
const SLOW_AFTER_MS = 400;
/** For the questions about what is under it. Unanswered, a drag stays raw. */
const ANSWER_LIMIT_MS = 100;
/**
 * For the page to refuse. A busy one needs this long, and a slow drag that
 * goes on without its word scrolls the wrong way. Nothing under it scrolls.
 */
const REFUSAL_LIMIT_MS = 1_000;
/** A box the window doesn't shrink scrolls the right way by itself. */
const FULL_SIZE = 0.99;

/** The phone app's own swipe: `screencast-controller.ts` in gui-app. */
const GLIDE_DECAY_MS = -1 / Math.log(0.998);
const GLIDE_FRAME_MS = 1000 / 60;
const GLIDE_LAUNCH_DIP_PER_MS = 0.3;
const FINGER_REST_MS = 50;
const VELOCITY_SMOOTHING_MS = 30;
const SAMPLE_MIN_MS = 4;

const GLIDE_CHECK_MS = 100;
/** Travel between two checks that must show, or the page is at its end. */
const GLIDE_CHECK_MIN_DIP = 2;

/** One more than Chromium asks for: it can round a step's time down. */
const RESTED_MS = REST_MS + 1;

interface Point {
  readonly x: number;
  readonly y: number;
}

export interface DesktopZoomedDragPort {
  readonly isTouchApplied: () => boolean;
  readonly sendCommand: (
    method: string,
    params: Record<string, unknown>,
    sessionId: string | undefined,
  ) => Promise<unknown>;
  readonly readViewportMetrics: (
    sessionId: string | undefined,
  ) => Promise<DesktopTouchViewportMetrics | null>;
  readonly cancelTouch: (sessionId: string | undefined) => Promise<void>;
  readonly liftTouch: (
    sessionId: string | undefined,
    seconds: number,
  ) => Promise<void>;
  /** Whether the finger's way is certain to scroll something in an embedded page. */
  readonly scrollsEmbed: () => boolean;
  /** The page has no fingers any more, and a second one starts a pinch. */
  readonly handToPinch: () => void;
  readonly reportGlide: (active: boolean) => void;
  readonly onRenewed: (listener: (attached: boolean) => void) => () => void;
  readonly now: () => number;
}

interface FingerVelocity {
  since: number;
  at: number;
  x: number;
  y: number;
  perMsX: number;
  perMsY: number;
}

interface NodeUnderFinger {
  readonly sessionId: string | undefined;
  readonly backendNodeId: number;
  readonly contextId: number;
}

interface WheelAim {
  /** Outside the page, so neither the page nor a list in it hears the wheel. */
  readonly x: number;
  readonly y: number;
  readonly wheelScale: number;
  /** The way a `touch-action` under the finger keeps the page from going. */
  readonly locked: "x" | "y" | null;
}

/**
 * - `watching`: the page has the finger, which has not moved far enough yet.
 * - `judging`: the page answers whether the drag is its own.
 * - `page`: it is.
 * - `ahead`: it is, and was sent a place the finger has yet to reach.
 * - `taken`: the wheels move the page, and it has no fingers any more.
 * - `spent`: as `taken`, but nothing follows the finger until it lifts.
 */
type DragPhase = "watching" | "judging" | "page" | "ahead" | "taken" | "spent";

interface ZoomedDrag {
  readonly startMs: number;
  readonly start: Point;
  /** Elsewhere the finger only stops a glide. */
  readonly isOnZoomedPage: boolean;
  /** Known once the page has answered for the landing. */
  readonly under: Promise<NodeUnderFinger | null>;
  /** From the finger to the tab's own page. Null when part of it is hidden. */
  readonly ways: Promise<readonly SureWay[] | null>;
  /** An embedded page that let the landing go on, and has yet to tell `ways`. */
  isSilent: boolean;
  readonly viewport: DesktopTouchViewportMetrics | null;
  /** It landed on a glide, so lifting it where it landed clicks nothing. */
  readonly stopsGlide: boolean;
  isOnSlider: boolean;
  velocity: FingerVelocity | null;
  readonly judged: PromiseWithResolvers<void>;
  phase: DragPhase;
  /** The step it was judged at. The one before may be answered after that. */
  judgedAt: DesktopTouchPoint | null;
  /** The place sent for the page to refuse, on the phone's tile. */
  ahead: Point | null;
  /** The page did not refuse that place in time, but may have scrolled to it. */
  isAnswerLate: boolean;
  /** Taken back from there, the page would glide backwards from a lift. */
  endsCancelled: boolean;
  farthest: number;
  readonly line: DragLine;
  /** The same place as the phone sent it. */
  lastSent: DesktopTouchPoint;
  aim: WheelAim | null;
  /** How large the window draws the page: 1 is the phone's own size. */
  shownScale: number;
}

interface Glide {
  readonly startedAt: number;
  readonly perMsX: number;
  readonly perMsY: number;
  readonly aim: WheelAim;
  sent: Point;
  timer: NodeJS.Timeout | null;
}

export interface ZoomedDragStep {
  readonly input: DesktopTouchInput;
  readonly suppressRawTouch: boolean;
  /** The lift of a finger that only stopped a glide. */
  readonly stoppedGlide: boolean;
}

/**
 * Keeps whether the page refused the finger that is down. A turn is a message
 * and not a timer: Chromium slows the timers of a page that is covered.
 */
const WATCH_FINGER = String.raw`(() => {
  if (globalThis.traycerZoomedDrag) return;
  const { port1, port2 } = new MessageChannel();
  const waiting = [];
  port1.onmessage = () => waiting.shift()();
  const turn = () => new Promise((resolve) => { waiting.push(resolve); port2.postMessage(0); });
  const drag = {
    // Not known until it hears a finger land.
    refused: null,
    hearMove: () => {},
    awaitMove: () => {
      drag.hearMove();
      drag.moveHeard = new Promise((resolve) => { drag.hearMove = resolve; });
    },
  };
  globalThis.traycerZoomedDrag = drag;
  const note = async (event) => {
    if (!event.isTrusted) return;
    if (event.type === "touchstart" && event.touches.length === 1) drag.refused = false;
    await turn();
    if (event.defaultPrevented) drag.refused = true;
    if (event.type === "touchmove") drag.hearMove();
  };
  addEventListener("touchstart", note, { capture: true, passive: true });
  addEventListener("touchmove", note, { capture: true, passive: true });
})()`;

/**
 * Waits for the first move the page hears after `JUDGE_DRAG`: Chromium calls
 * a move done up to a frame before the page's own listeners hear it.
 */
const IS_REFUSED = String.raw`globalThis.traycerZoomedDrag.moveHeard.then(() => globalThis.traycerZoomedDrag.refused)`;

/**
 * Walks outward from a node, across the frames its process can read. "top" when
 * it is certain that all of it hands the drag on to the tab's own page, "outer"
 * when to a page of another process, and "page" for anything else: Chromium
 * then keeps the drag. `sureHosts` are the elements known to hide nothing.
 * Also whether the way began on a slider, and which axis a `touch-action` locks.
 */
const JUDGE_DRAG = String.raw`function (fingerX, fingerY, watched, sureHosts) {
  const kept = { verdict: "page", isOnSlider: false, locked: null };
  if (watched && globalThis.traycerZoomedDrag?.refused !== false) return kept;
  ${SCROLL_ROOM}
  if (watched && isFrame(this)) return kept;
  if (watched) globalThis.traycerZoomedDrag.awaitMove();
  // Chromium asks a touch-action for the longer way only, and scrolls the
  // shorter one along unless that is refused. A box with room that way gets the
  // drag when the two are nearly as long, even if it then may not scroll.
  const isSideways = Math.abs(fingerX) > Math.abs(fingerY);
  const [longer, shorter] = isSideways ? [fingerX, fingerY] : [fingerY, fingerX];
  const isSlanted = Math.abs(longer) <= Math.abs(shorter) * 1.25;
  // A touch-action has no say on a way that a box inside it scrolls, nor on what
  // a frame inside it shows.
  const freed = new Set(watched ? [] : [true, false]);
  const refused = new Set();
  let page = null, isOnSlider = false;
  for (let node = this; node; node = outOf(node)) {
    const host = unsureHost(node);
    if (host && !sureHosts.includes(host)) return kept;
    page = node.nodeType === 9 ? node : null;
    if (page) freed.add(true).add(false);
    if (node.nodeType !== 1) continue;
    const view = node.ownerDocument.defaultView;
    if (!view) return kept;
    const style = view.getComputedStyle(node);
    const refuses = (vertical, forward) => !freed.has(vertical) && !takesPan(style, vertical, forward);
    if (refuses(!isSideways, longer < 0) || mayKeep(node, view, !isSideways, longer < 0)) return kept;
    for (const forward of [true, false]) if (refuses(isSideways, forward)) refused.add(forward);
    if (isSlanted && mayKeep(node, view, isSideways, shorter < 0)) return kept;
    for (const vertical of [true, false]) if (["auto", "scroll"].includes(flowOf(node, view, vertical))) freed.add(vertical);
    isOnSlider ||= node.localName === "input" && node.type === "range";
  }
  if (!page?.defaultView) return kept;
  return { verdict: page.defaultView === page.defaultView.top ? "top" : "outer", isOnSlider, locked: refused.size < 2 ? null : isSideways ? "y" : "x" };
}`;

const judgementSchema = z.object({
  result: z.object({
    value: z.object({
      verdict: z.enum(["page", "top", "outer"]),
      isOnSlider: z.boolean(),
      locked: z.enum(["x", "y"]).nullable(),
    }),
  }),
});
type Judgement = z.infer<typeof judgementSchema>["result"]["value"];
const KEPT: Judgement = { verdict: "page", isOnSlider: false, locked: null };
const refusedSchema = z.object({ result: z.object({ value: z.boolean() }) });

/**
 * Moves a zoomed page with wheels while one finger drags it.
 *
 * The window draws a page a phone holds smaller than its own size. Chromium
 * then takes the scale out of a finger's drag twice, and scrolls the page
 * against the finger as its zoomed view pans with it. A wheel turned outside
 * the page moves view and page together, the right way.
 *
 * The page keeps the finger until it had the chance to refuse the drag, and
 * for good when it does, or when something under the finger scrolls that way.
 */
export class DesktopZoomedDrag {
  private readonly port: DesktopZoomedDragPort;
  private readonly unlistenRenewed: () => void;
  private drag: ZoomedDrag | null = null;
  private glide: Glide | null = null;
  /** Wheel travel not sent yet. Chromium takes whole pixels only. */
  private owed: Point = { x: 0, y: 0 };
  private isSending = false;

  constructor(port: DesktopZoomedDragPort) {
    this.port = port;
    this.unlistenRenewed = port.onRenewed(() => {
      this.reset();
    });
  }

  reset(): void {
    this.endGlide();
    this.dropDrag();
    this.owed = { x: 0, y: 0 };
  }

  dispose(): void {
    this.reset();
    this.unlistenRenewed();
  }

  /** Whether the finger that is down was asked about here, and not left alone. */
  hasFinger(): boolean {
    const { drag } = this;
    if (drag === null || !drag.isOnZoomedPage || drag.phase === "watching")
      return false;
    return drag.phase !== "page" || drag.ahead !== null;
  }

  /** What follows would move the page that comes next. */
  navigationStarted(): void {
    this.endGlide();
    this.owed = { x: 0, y: 0 };
    if (this.drag === null) return;
    // Chromium has no finger since the drag was taken, on the next page too.
    if (this.drag.phase === "taken" || this.drag.phase === "spent")
      this.drag.phase = "spent";
    else this.dropDrag();
  }

  /**
   * The finger's own place, owed to a page that was sent one further on: the
   * finger lifts or gets company before it came that far.
   */
  async placeOwedBefore(
    input: DesktopTouchInput,
  ): Promise<DesktopTouchPoint | null> {
    const { drag } = this;
    if (drag === null) return null;
    if (input.type !== "touchStart" && input.type !== "touchEnd") return null;
    await this.untilJudged(drag);
    if (this.drag !== drag || drag.phase !== "ahead") return null;
    drag.phase = "page";
    drag.endsCancelled = drag.isAnswerLate;
    return drag.lastSent;
  }

  /** Whether one was under way. */
  endGlide(): boolean {
    const { glide } = this;
    if (glide === null) return false;
    if (glide.timer !== null) clearTimeout(glide.timer);
    this.glide = null;
    this.owed = { x: 0, y: 0 };
    this.port.reportGlide(false);
    return true;
  }

  async beforeTouchDispatch(
    input: DesktopTouchInput,
    plan: DesktopTouchPlan,
    timestampSeconds: number | null,
  ): Promise<ZoomedDragStep> {
    const pass = { input, suppressRawTouch: false, stoppedGlide: false };
    const suppressed = { ...pass, suppressRawTouch: true };
    if (!this.port.isTouchApplied()) {
      this.reset();
      return pass;
    }
    if (input.type === "touchStart" && plan.previousContactCount === 0) {
      await this.begin(input, plan);
      return pass;
    }
    const { drag } = this;
    if (drag === null) return pass;
    // No wait without need: the next step would pass this one before it is judged.
    if (drag.phase === "judging") await this.untilJudged(drag);
    if (this.drag !== drag) return pass;
    if (drag.phase === "taken" || drag.phase === "spent") {
      if (input.type !== "touchStart") return suppressed;
      const isEmbedded = plan.recipient.kind === "oopif";
      if (plan.isPlain || (isEmbedded && drag.phase === "spent")) {
        drag.phase = "spent";
        return suppressed;
      }
      this.drag = null;
      // An embedded page hears both fingers land, and can keep the pinch.
      if (!isEmbedded) this.port.handToPinch();
      return pass;
    }
    if (input.type === "touchStart" || plan.isPlain) {
      this.drag = null;
      return pass;
    }
    if (drag.phase === "ahead" && input.type === "touchMove")
      return this.isStillBehind(drag, input, plan) ? suppressed : pass;
    if (input.type === "touchEnd" && plan.nextContactCount === 0) {
      if (drag.endsCancelled && drag.isOnSlider) {
        await this.endTouch(drag, plan, this.eventMs(timestampSeconds));
        return suppressed;
      }
      const stoppedGlide = drag.phase === "watching" && drag.stopsGlide;
      return stoppedGlide || drag.endsCancelled
        ? {
            input: { type: "touchCancel", touchPoints: [] },
            suppressRawTouch: false,
            stoppedGlide,
          }
        : pass;
    }
    if (drag.phase !== "watching") return pass;
    if (input.type !== "touchMove") return pass;
    return { ...pass, input: await this.judge(drag, input, plan) };
  }

  /** `input` is the finger's own step, whatever was sent for it. */
  async afterTouchDispatched(
    input: DesktopTouchInput,
    plan: DesktopTouchPlan,
    timestampSeconds: number | null,
    guestScale: number,
    densityScale: number,
    layoutZoom: number,
  ): Promise<void> {
    const { drag } = this;
    if (drag === null) return;
    const at = this.eventMs(timestampSeconds);
    if (input.type === "touchStart") {
      drag.aim = wheelAim(drag.viewport, guestScale, densityScale);
      // Under the phone's layout `densityScale` is divided by the tab's zoom.
      drag.shownScale = guestScale * densityScale * layoutZoom;
      drag.velocity = { since: at, at, ...drag.start, perMsX: 0, perMsY: 0 };
      return;
    }
    if (input.type === "touchMove") {
      const finger = fingerOnTile(input, plan);
      const lastSent = input.touchPoints[0];
      if (finger === null || lastSent === undefined) return;
      drag.lastSent = lastSent;
      if (drag.velocity !== null) sampleVelocity(drag.velocity, finger, at);
      if (drag.phase === "judging" && lastSent === drag.judgedAt)
        await this.takeUnlessRefused(drag, finger, at);
      else if (drag.phase === "taken" && drag.aim !== null) {
        const step = drag.line.moveTo(finger);
        this.scrollBy(drag.aim, { x: -step.x, y: -step.y });
      }
      return;
    }
    if (plan.nextContactCount > 0) return;
    this.drag = null;
    if (drag.phase === "taken" && input.type === "touchEnd")
      this.startGlide(drag, at);
  }

  private eventMs(timestampSeconds: number | null): number {
    return timestampSeconds !== null && Number.isFinite(timestampSeconds)
      ? timestampSeconds * 1_000
      : this.port.now();
  }

  private async begin(
    input: DesktopTouchInput,
    plan: DesktopTouchPlan,
  ): Promise<void> {
    const stopsGlide = this.endGlide();
    this.dropDrag();
    this.owed = { x: 0, y: 0 };
    const finger = fingerOnTile(input, plan);
    const lastSent = input.touchPoints[0];
    if (finger === null || lastSent === undefined || plan.isPlain) return;
    const zoomed = isZoomed(plan.viewport);
    if (!zoomed && !stopsGlide) return;
    const startMs = this.port.now();
    const under = zoomed
      ? this.watchNodeUnder(input, plan)
      : Promise.resolve(null);
    // The landing goes on without the answer. The drag can still use it.
    const inTime = await within(
      ANSWER_LIMIT_MS,
      under.then(() => true),
    );
    if (!this.port.isTouchApplied()) return;
    const drag: ZoomedDrag = {
      startMs,
      start: finger,
      isOnZoomedPage: zoomed,
      under,
      ways: under.then((node) =>
        node === null ? null : this.lookOutward(node, plan),
      ),
      isSilent: inTime === null && plan.sessionId !== undefined,
      viewport: plan.viewport,
      stopsGlide,
      isOnSlider: false,
      velocity: null,
      judged: Promise.withResolvers<void>(),
      phase: "watching",
      judgedAt: null,
      ahead: null,
      isAnswerLate: false,
      endsCancelled: false,
      farthest: 0,
      line: new DragLine(finger),
      lastSent,
      aim: null,
      shownScale: 1,
    };
    this.drag = drag;
    void drag.ways.then(() => {
      drag.isSilent = false;
    });
  }

  /**
   * The move to send. Once the finger went far enough, all that is under it is
   * asked. When that hands the drag on, the page still gets one move just past
   * Chromium's slop, however far the finger is: it hears of that one and can
   * refuse, and Chromium has next to nothing to scroll the wrong way.
   */
  private async judge(
    drag: ZoomedDrag,
    input: DesktopTouchInput,
    plan: DesktopTouchPlan,
  ): Promise<DesktopTouchInput> {
    const finger = fingerOnTile(input, plan);
    const point = input.touchPoints[0];
    if (finger === null || point === undefined) return input;
    // Told before it is sent: the next step can come before this one is answered.
    drag.line.moveTo(finger);
    const travel = distance(finger, drag.start);
    const heldMs = this.port.now() - drag.startMs;
    if (
      travel < (heldMs < SLOW_AFTER_MS ? JUDGE_AFTER_DIP : JUDGE_SLOW_AFTER_DIP)
    )
      return input;
    if (
      this.port.scrollsEmbed() ||
      drag.aim === null ||
      !(drag.shownScale > 0) ||
      drag.aim.wheelScale >= FULL_SIZE
    ) {
      drag.phase = "page";
      return input;
    }
    drag.phase = "judging";
    drag.judgedAt = point;
    const way = { x: finger.x - drag.start.x, y: finger.y - drag.start.y };
    // A second wait for a page that busy would only make the drag begin later.
    const isHandedOn = drag.isSilent
      ? null
      : await within(ANSWER_LIMIT_MS, this.isHandedOn(drag, drag.line.way));
    if (!this.isJudging(drag)) return input;
    if (isHandedOn !== true) {
      this.leaveWithPage(drag);
      return input;
    }
    void this.limitRefusal(drag);
    const reach =
      (CHROMIUM_SLOP_DIP / drag.shownScale + PAST_SLOP_DIP) / travel;
    drag.ahead = {
      x: drag.start.x + way.x * reach,
      y: drag.start.y + way.y * reach,
    };
    drag.farthest = travel;
    const scale = pageScaleOf(plan);
    return {
      type: "touchMove",
      touchPoints: [
        { ...point, x: drag.ahead.x / scale, y: drag.ahead.y / scale },
      ],
    };
  }

  private async takeUnlessRefused(
    drag: ZoomedDrag,
    finger: Point,
    movedAt: number,
  ): Promise<void> {
    const { aim } = drag;
    const under = await drag.under;
    if (under === null || aim === null) return;
    const isRefused = await Promise.race([
      this.isRefused(under),
      drag.judged.promise.then(() => null),
    ]);
    if (!this.isJudging(drag)) return;
    if (isRefused !== false) {
      drag.isAnswerLate = isRefused === null;
      this.leaveWithPage(drag);
      return;
    }
    drag.phase = "taken";
    const ended = this.endTouch(drag, under, movedAt);
    // The page follows from where the drag was judged, as after any slop.
    const left = Math.max(
      0,
      1 - JUDGE_AFTER_DIP / distance(finger, drag.start),
    );
    const { way } = drag.line;
    this.scrollBy(aim, { x: -way.x * left, y: -way.y * left });
    // Not after that is answered: a lift would get past the steps that wait.
    drag.judged.resolve();
    await ended;
  }

  /**
   * Ends the touch for the page after a move at `movedAt`. Cancelled, a slider
   * would take the next drag for one across its track as well. Lifted, the page
   * would glide, unless the finger rested first.
   */
  private async endTouch(
    { isOnSlider }: ZoomedDrag,
    { sessionId }: Pick<DesktopTouchPlan, "sessionId">,
    movedAt: number,
  ): Promise<void> {
    const ended = isOnSlider
      ? this.port.liftTouch(sessionId, (movedAt + RESTED_MS) / 1000)
      : this.port.cancelTouch(sessionId);
    // An embedded page whose process is busy answers only when it yields.
    if (sessionId === undefined) await ended;
  }

  private isJudging(drag: ZoomedDrag): boolean {
    return this.drag === drag && drag.phase === "judging";
  }

  private leaveWithPage(drag: ZoomedDrag): void {
    drag.phase = drag.ahead === null ? "page" : "ahead";
    drag.judged.resolve();
  }

  /** Counts from the judging: the move ahead can stay unanswered for long. */
  private async limitRefusal(drag: ZoomedDrag): Promise<void> {
    await within(REFUSAL_LIMIT_MS, drag.judged.promise);
    if (!this.isJudging(drag)) return;
    drag.isAnswerLate = true;
    this.leaveWithPage(drag);
  }

  /**
   * One end for all the steps that wait. With a limit each, they would go on
   * in another order than they came, and the finger would jump back.
   */
  private async untilJudged(drag: ZoomedDrag): Promise<void> {
    if (drag.phase === "judging") await drag.judged.promise;
  }

  /** The steps that wait for its judging go on. */
  private dropDrag(): void {
    this.drag?.judged.resolve();
    this.drag = null;
  }

  /**
   * Whether the finger still comes up to the place the page was sent. A move
   * before that would take the page back; one that turns back has to.
   */
  private isStillBehind(
    drag: ZoomedDrag,
    input: DesktopTouchInput,
    plan: DesktopTouchPlan,
  ): boolean {
    const finger = fingerOnTile(input, plan);
    if (finger === null || drag.ahead === null) return false;
    const travel = distance(finger, drag.start);
    drag.farthest = Math.max(drag.farthest, travel);
    if (
      travel < distance(drag.ahead, drag.start) &&
      travel > drag.farthest - TURNED_BACK_DIP
    )
      return true;
    drag.phase = "page";
    return false;
  }

  private async watchNodeUnder(
    input: DesktopTouchInput,
    plan: DesktopTouchPlan,
  ): Promise<NodeUnderFinger | null> {
    const { sessionId } = plan;
    const point = (plan.localPoints ?? input.touchPoints)[0];
    const viewport =
      sessionId === undefined
        ? plan.viewport
        : await this.port.readViewportMetrics(sessionId);
    if (point === undefined || viewport === null) return null;
    const unscale = sessionId === undefined ? 1 : viewport.scale;
    const hit = await this.ask(
      "DOM.getNodeForLocation",
      {
        x: Math.round(viewport.pageX + point.x / unscale),
        y: Math.round(viewport.pageY + point.y / unscale),
        includeUserAgentShadowDOM: true,
        ignorePointerEventsNone: false,
      },
      sessionId,
    );
    const frameId = stringValue(hit?.["frameId"]);
    const backendNodeId = hit?.["backendNodeId"];
    if (frameId === null || typeof backendNodeId !== "number") return null;
    const world = await this.ask(
      "Page.createIsolatedWorld",
      { frameId, worldName: DRAG_WORLD },
      sessionId,
    );
    const contextId = world?.["executionContextId"];
    if (typeof contextId !== "number") return null;
    const watching = await this.ask(
      "Runtime.evaluate",
      { contextId, expression: WATCH_FINGER },
      sessionId,
    );
    return watching === null ? null : { sessionId, backendNodeId, contextId };
  }

  /** The press doesn't wait for this: it is needed once the finger moved. */
  private async lookOutward(
    under: NodeUnderFinger,
    { rootFrameId, outerFrames }: DesktopTouchPlan,
  ): Promise<readonly SureWay[] | null> {
    const { sessionId, backendNodeId, contextId } = under;
    const nodes = [
      {
        sessionId,
        rootFrameId,
        node: { backendNodeId, executionContextId: contextId },
      },
      ...outerFrames.map((outer) => ({
        sessionId: outer.sessionId,
        rootFrameId: outer.rootFrameId,
        node: { backendNodeId: outer.ownerNodeId },
      })),
    ];
    const ways = await Promise.all(
      nodes.map(({ node, sessionId, rootFrameId }) =>
        sureWay(this.ask, node, sessionId, rootFrameId, DRAG_WORLD),
      ),
    );
    const sure = ways.filter((way) => way !== null);
    return sure.length === ways.length ? sure : null;
  }

  /** Whether it is certain that all under the finger hands its drag on. */
  private async isHandedOn(drag: ZoomedDrag, travel: Point): Promise<boolean> {
    let judged = KEPT;
    for (const [index, way] of ((await drag.ways) ?? []).entries()) {
      judged = await this.judgeAlong(way, travel, index === 0);
      drag.isOnSlider ||= judged.isOnSlider;
      if (judged.locked !== null && drag.aim !== null)
        drag.aim = { ...drag.aim, locked: judged.locked };
      if (judged.verdict !== "outer") break;
    }
    return judged.verdict === "top";
  }

  /** Null when the page did not say. */
  private async isRefused(under: NodeUnderFinger): Promise<boolean | null> {
    const answer = refusedSchema.safeParse(
      await this.ask(
        "Runtime.evaluate",
        {
          contextId: under.contextId,
          expression: IS_REFUSED,
          awaitPromise: true,
          returnByValue: true,
        },
        under.sessionId,
      ),
    );
    return answer.success ? answer.data.result.value : null;
  }

  private async judgeAlong(
    { sessionId, nodeId, hostsId }: SureWay,
    travel: Point,
    watched: boolean,
  ): Promise<Judgement> {
    const answer = judgementSchema.safeParse(
      await this.ask(
        "Runtime.callFunctionOn",
        {
          objectId: nodeId,
          functionDeclaration: JUDGE_DRAG,
          arguments: [
            { value: travel.x },
            { value: travel.y },
            { value: watched },
            { objectId: hostsId },
          ],
          returnByValue: true,
        },
        sessionId,
      ),
    );
    return answer.success ? answer.data.result.value : KEPT;
  }

  private readonly ask = async (
    method: string,
    params: Record<string, unknown>,
    sessionId: string | undefined,
  ): Promise<Record<string, unknown> | null> => {
    try {
      return recordValue(
        await this.port.sendCommand(method, params, sessionId),
      );
    } catch {
      return null;
    }
  };

  private scrollBy(aim: WheelAim, travel: Point): void {
    this.owed = {
      x: aim.locked === "x" ? 0 : this.owed.x + travel.x * aim.wheelScale,
      y: aim.locked === "y" ? 0 : this.owed.y + travel.y * aim.wheelScale,
    };
    if (!this.isSending) void this.sendOwed(aim);
  }

  /** One wheel at a time: what comes meanwhile goes with the next. */
  private async sendOwed(aim: WheelAim): Promise<void> {
    this.isSending = true;
    for (;;) {
      const deltaX = Math.round(this.owed.x);
      const deltaY = Math.round(this.owed.y);
      if (deltaX === 0 && deltaY === 0) break;
      this.owed = { x: this.owed.x - deltaX, y: this.owed.y - deltaY };
      await this.ask(
        "Input.dispatchMouseEvent",
        { type: "mouseWheel", x: aim.x, y: aim.y, deltaX, deltaY },
        undefined,
      );
    }
    this.isSending = false;
  }

  private startGlide(drag: ZoomedDrag, liftedAt: number): void {
    const { velocity, aim } = drag;
    if (velocity === null) return;
    // The average began from rest; weigh that start back out.
    const covered =
      1 - Math.exp(-(velocity.at - velocity.since) / VELOCITY_SMOOTHING_MS);
    if (
      aim === null ||
      covered === 0 ||
      liftedAt - velocity.at > FINGER_REST_MS
    )
      return;
    const kept = [aim.locked, drag.line.keptFrom];
    const perMsX = kept.includes("x") ? 0 : velocity.perMsX / covered;
    const perMsY = kept.includes("y") ? 0 : velocity.perMsY / covered;
    if (Math.hypot(perMsX, perMsY) < GLIDE_LAUNCH_DIP_PER_MS) return;
    const glide: Glide = {
      startedAt: this.port.now(),
      perMsX,
      perMsY,
      aim,
      sent: { x: 0, y: 0 },
      timer: null,
    };
    this.glide = glide;
    this.port.reportGlide(true);
    this.scheduleGlide(glide);
    void this.watchGlide(glide);
  }

  private scheduleGlide(glide: Glide): void {
    glide.timer = setTimeout(() => {
      this.glideStep(glide);
    }, GLIDE_FRAME_MS);
  }

  private glideStep(glide: Glide): void {
    if (!this.port.isTouchApplied()) {
      this.endGlide();
      return;
    }
    const decay = Math.exp(
      -(this.port.now() - glide.startedAt) / GLIDE_DECAY_MS,
    );
    const reach = {
      x: glide.perMsX * GLIDE_DECAY_MS * (1 - decay),
      y: glide.perMsY * GLIDE_DECAY_MS * (1 - decay),
    };
    this.scrollBy(glide.aim, {
      x: glide.sent.x - reach.x,
      y: glide.sent.y - reach.y,
    });
    glide.sent = reach;
    const speed = Math.hypot(glide.perMsX, glide.perMsY) * decay;
    if (speed * GLIDE_FRAME_MS < 1) this.endGlide();
    else this.scheduleGlide(glide);
  }

  /** Ends a glide the page no longer follows, so the next tap is a tap. */
  private async watchGlide(glide: Glide): Promise<void> {
    let previous: { readonly page: Point; readonly sent: Point } | null = null;
    while (this.glide === glide) {
      const { sent } = glide;
      const metrics = await this.port.readViewportMetrics(undefined);
      if (this.glide !== glide) return;
      if (metrics === null) {
        this.endGlide();
        return;
      }
      const page = { x: metrics.pageX, y: metrics.pageY };
      if (
        previous !== null &&
        distance(sent, previous.sent) >= GLIDE_CHECK_MIN_DIP &&
        distance(page, previous.page) < 0.5
      ) {
        this.endGlide();
        return;
      }
      previous = { page, sent };
      await new Promise((resolve) => setTimeout(resolve, GLIDE_CHECK_MS));
    }
  }
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function pageScaleOf(plan: DesktopTouchPlan): number {
  return plan.pageScale > 0 && Number.isFinite(plan.pageScale)
    ? plan.pageScale
    : 1;
}

/** Where the step's only finger is on the phone's tile. */
function fingerOnTile(
  input: DesktopTouchInput,
  plan: DesktopTouchPlan,
): Point | null {
  const point = input.touchPoints[0];
  if (point === undefined || input.touchPoints.length !== 1) return null;
  const scale = pageScaleOf(plan);
  return { x: point.x * scale, y: point.y * scale };
}

export function isZoomed(
  viewport: DesktopTouchViewportMetrics | null,
): boolean {
  return (
    viewport !== null &&
    (viewport.clientWidth < viewport.layoutWidth - 1 ||
      viewport.clientHeight < viewport.layoutHeight - 1)
  );
}

function wheelAim(
  viewport: DesktopTouchViewportMetrics | null,
  guestScale: number,
  densityScale: number,
): WheelAim | null {
  if (viewport === null) return null;
  const outside = (length: number): number =>
    Math.round((Math.ceil(length * viewport.scale) + 16) * densityScale);
  return {
    x: outside(viewport.clientWidth),
    y: outside(viewport.clientHeight),
    wheelScale: wheelScaleOf(guestScale),
    locked: null,
  };
}

/** The phone app's average: a sample that comes after a rest starts it anew. */
function sampleVelocity(
  velocity: FingerVelocity,
  finger: Point,
  at: number,
): void {
  const elapsed = at - velocity.at;
  if (elapsed < SAMPLE_MIN_MS) return;
  if (elapsed > FINGER_REST_MS) {
    velocity.since = velocity.at;
    velocity.perMsX = 0;
    velocity.perMsY = 0;
  }
  const weight = 1 - Math.exp(-elapsed / VELOCITY_SMOOTHING_MS);
  velocity.perMsX +=
    ((finger.x - velocity.x) / elapsed - velocity.perMsX) * weight;
  velocity.perMsY +=
    ((finger.y - velocity.y) / elapsed - velocity.perMsY) * weight;
  velocity.x = finger.x;
  velocity.y = finger.y;
  velocity.at = at;
}

/** `work`, or null when it takes longer. */
async function within<T>(ms: number, work: Promise<T>): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      resolve(null);
    }, ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}
