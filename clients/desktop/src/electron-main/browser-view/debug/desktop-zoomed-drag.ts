import { z } from "zod";
import { recordValue, stringValue } from "../guards";
import { DragLine } from "./drag-line";
import { REST_MS } from "./embed-scroll";
import { SCROLL_ROOM } from "./page-scroll-room";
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
/** For the page to let go of the finger. A hung one must not hold the tab. */
const LET_GO_LIMIT_MS = 1_000;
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

/** The way outward from the finger through the pages of one process. */
interface OutwardWay {
  readonly sessionId: string | undefined;
  /** The element it begins at. Null when the page doesn't say. */
  readonly nodeId: Promise<string | null>;
  /**
   * The frame it has to be seen to end in: a script gets no further than a
   * frame of another origin, though its process may hold the page around that
   * too. Null where it can't end elsewhere.
   */
  readonly endsIn: string | null;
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
  /** The page the finger is in, and its world there. */
  readonly sessionId: string | undefined;
  readonly contextId: Promise<number | null>;
  /** From the finger to the tab's own page. None when it isn't known. */
  readonly ways: readonly OutwardWay[];
  /** Asked with the move the page can refuse. Null when it did not say. */
  refusal: Promise<boolean | null>;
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

/** What moves the page for one drag that was taken, and for its glide. */
interface DragWheels {
  readonly aim: WheelAim;
  /** Until the page let the finger go, Chromium throws wheels away. */
  readonly letGo: Promise<unknown>;
  /** Travel not sent yet. Chromium takes whole pixels only. */
  owed: Point;
  isSending: boolean;
}

interface Glide {
  readonly startedAt: number;
  readonly perMsX: number;
  readonly perMsY: number;
  readonly wheels: DragWheels;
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
 * Runs in every frame before a finger lands there, as a busy page would tell of
 * a late listener only after the landing.
 *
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
 * all of it hands the drag on to the tab's own page, "outer" when to a page of
 * another process, and "page" for anything else: Chromium then keeps the drag.
 * Also whether the way began on a slider, and which axis a `touch-action` locks.
 *
 * Then the elements that could hide a box on the way, the last of them the root
 * of the page it ends in. A script isn't told of a closed shadow root, nor of
 * Chromium's own, but the answer tells of those. All in one, for each question
 * costs a busy page a frame.
 */
const JUDGE_DRAG = String.raw`function (fingerX, fingerY, watched) {
  const kept = ["page", false, null];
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
  const hosts = new Set();
  let page = null, isOnSlider = false;
  for (let node = this; node; node = outOf(node)) {
    const host = unsureHost(node);
    if (host) hosts.add(host);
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
  const verdict = page.defaultView === page.defaultView.top ? "top" : "outer";
  hosts.delete(page.documentElement);
  return [verdict, isOnSlider, refused.size < 2 ? null : isSideways ? "y" : "x", ...hosts, page.documentElement];
}`;

/** How Chromium writes an answer out so that it tells of all shadow roots. */
const judgementSchema = z.object({
  result: z.object({
    deepSerializedValue: z.object({
      value: z
        .tuple([
          z.object({ value: z.enum(["page", "top", "outer"]) }),
          z.object({ value: z.boolean() }),
          z.object({ value: z.enum(["x", "y"]).optional() }),
        ])
        .rest(
          z.object({
            value: z.object({
              backendNodeId: z.number(),
              shadowRoot: z.unknown(),
            }),
          }),
        ),
    }),
  }),
});
interface Judgement {
  readonly verdict: "page" | "top" | "outer";
  readonly isOnSlider: boolean;
  readonly locked: "x" | "y" | null;
}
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
  /** The last taken drag's. Null once what they still owe must not go out. */
  private wheels: DragWheels | null = null;
  /** By page, until it has the script that hears its fingers. */
  private readonly watched = new Map<string | undefined, Promise<unknown>>();

  constructor(port: DesktopZoomedDragPort) {
    this.port = port;
    this.unlistenRenewed = port.onRenewed(() => {
      this.resetAttachment();
    });
  }

  reset(): void {
    this.endGlide();
    this.dropDrag();
    this.wheels = null;
  }

  /** The pages' scripts went with the attachment. */
  resetAttachment(): void {
    this.reset();
    this.watched.clear();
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
    this.wheels = null;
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

  /** Whether one was under way. A drag that is over moves the page no more. */
  endGlide(): boolean {
    const { drag, glide } = this;
    if (drag === null) this.wheels = null;
    if (glide === null) return false;
    this.finishGlide(glide);
    return true;
  }

  /** The page still gets the way it is owed. */
  private finishGlide(glide: Glide): void {
    if (glide.timer !== null) clearTimeout(glide.timer);
    this.glide = null;
    this.port.reportGlide(false);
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
      this.wheels = null;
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
        const ended = this.endTouch(drag, this.eventMs(timestampSeconds));
        if (drag.sessionId === undefined) await ended;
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
      else if (drag.phase === "taken" && this.wheels !== null) {
        const step = drag.line.moveTo(finger);
        this.scrollBy(this.wheels, { x: -step.x, y: -step.y });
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
    this.wheels = null;
    const finger = fingerOnTile(input, plan);
    const lastSent = input.touchPoints[0];
    if (finger === null || lastSent === undefined || plan.isPlain) return;
    const zoomed = isZoomed(plan.viewport);
    if (!zoomed && !stopsGlide) return;
    const startMs = this.port.now();
    const { sessionId } = plan;
    // Once a page answered this, no finger waits for it again.
    const watching = zoomed ? this.watch(sessionId) : Promise.resolve();
    const contextId = zoomed ? this.findWorld(plan) : Promise.resolve(null);
    const ways = zoomed ? this.lookOutward(plan, contextId) : [];
    await within(ANSWER_LIMIT_MS, watching);
    if (!this.port.isTouchApplied()) return;
    this.drag = {
      startMs,
      start: finger,
      isOnZoomedPage: zoomed,
      sessionId,
      contextId,
      ways,
      refusal: Promise.resolve(null),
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
    const isHandedOn = await within(
      ANSWER_LIMIT_MS,
      this.isHandedOn(drag, drag.line.way),
    );
    if (!this.isJudging(drag)) return input;
    if (isHandedOn !== true) {
      this.leaveWithPage(drag);
      return input;
    }
    drag.refusal = this.isRefused(drag);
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
    if (aim === null) return;
    const isRefused = await Promise.race([
      drag.refusal,
      drag.judged.promise.then(() => null),
    ]);
    if (!this.isJudging(drag)) return;
    if (isRefused !== false) {
      drag.isAnswerLate = isRefused === null;
      this.leaveWithPage(drag);
      return;
    }
    drag.phase = "taken";
    const ended = this.endTouch(drag, movedAt);
    const wheels: DragWheels = {
      aim,
      letGo: within(LET_GO_LIMIT_MS, ended),
      owed: { x: 0, y: 0 },
      isSending: false,
    };
    this.wheels = wheels;
    // The page follows from where the drag was judged, as after any slop.
    const left = Math.max(
      0,
      1 - JUDGE_AFTER_DIP / distance(finger, drag.start),
    );
    const { way } = drag.line;
    this.scrollBy(wheels, { x: -way.x * left, y: -way.y * left });
    // Not after that is answered: a lift would get past the steps that wait.
    drag.judged.resolve();
    // An embedded page whose process is busy answers only when it yields.
    if (drag.sessionId === undefined) await ended;
  }

  /**
   * Ends the touch for the page after a move at `movedAt`. Cancelled, a slider
   * would take the next drag for one across its track as well. Lifted, the page
   * would glide, unless the finger rested first.
   */
  private endTouch(
    { isOnSlider, sessionId }: ZoomedDrag,
    movedAt: number,
  ): Promise<void> {
    return isOnSlider
      ? this.port.liftTouch(sessionId, (movedAt + RESTED_MS) / 1000)
      : this.port.cancelTouch(sessionId);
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

  /** Settles once the page hears each finger that lands from then on. */
  private watch(sessionId: string | undefined): Promise<unknown> {
    const known = this.watched.get(sessionId);
    if (known !== undefined) return known;
    const watching = this.ask(
      "Page.addScriptToEvaluateOnNewDocument",
      { source: WATCH_FINGER, worldName: DRAG_WORLD, runImmediately: true },
      sessionId,
    ).then((answer) => {
      if (answer === null && this.watched.get(sessionId) === watching)
        this.watched.delete(sessionId);
    });
    this.watched.set(sessionId, watching);
    return watching;
  }

  private async findWorld({
    sessionId,
    under,
  }: DesktopTouchPlan): Promise<number | null> {
    if (under === null) return null;
    const world = await this.ask(
      "Page.createIsolatedWorld",
      { frameId: under.frameId, worldName: DRAG_WORLD },
      sessionId,
    );
    const contextId = world?.["executionContextId"];
    return typeof contextId === "number" ? contextId : null;
  }

  /** The press doesn't wait for this: it is needed once the finger moved. */
  private lookOutward(
    { sessionId, under, rootFrameId, outerFrames }: DesktopTouchPlan,
    contextId: Promise<number | null>,
  ): readonly OutwardWay[] {
    if (under === null) return [];
    const { backendNodeId, frameId } = under;
    return [
      {
        sessionId,
        nodeId: contextId.then((executionContextId) =>
          executionContextId === null
            ? null
            : this.hold({ backendNodeId, executionContextId }, sessionId),
        ),
        endsIn: frameId === rootFrameId ? null : rootFrameId,
      },
      ...outerFrames.map((outer) => ({
        sessionId: outer.sessionId,
        nodeId: this.hold(
          { backendNodeId: outer.ownerNodeId },
          outer.sessionId,
        ),
        endsIn: outer.rootFrameId,
      })),
    ];
  }

  /** The debugger's name for a node, until the next finger lands. */
  private async hold(
    node: Record<string, unknown>,
    sessionId: string | undefined,
  ): Promise<string | null> {
    const objectGroup = DRAG_WORLD;
    void this.ask("Runtime.releaseObjectGroup", { objectGroup }, sessionId);
    const held = await this.ask(
      "DOM.resolveNode",
      { ...node, objectGroup },
      sessionId,
    );
    return stringValue(recordValue(held?.["object"])?.["objectId"]);
  }

  /** Whether it is certain that all under the finger hands its drag on. */
  private async isHandedOn(drag: ZoomedDrag, travel: Point): Promise<boolean> {
    const judgements = drag.ways.map((way, index) =>
      this.judgeAlong(way, travel, index === 0),
    );
    let verdict = KEPT.verdict;
    for (const judgement of judgements) {
      const judged = await judgement;
      drag.isOnSlider ||= judged.isOnSlider;
      if (judged.locked !== null && drag.aim !== null)
        drag.aim = { ...drag.aim, locked: judged.locked };
      verdict = judged.verdict;
      if (verdict !== "outer") break;
    }
    return verdict === "top";
  }

  /** Null when the page did not say. */
  private async isRefused({
    sessionId,
    contextId,
  }: ZoomedDrag): Promise<boolean | null> {
    const answer = refusedSchema.safeParse(
      await this.ask(
        "Runtime.evaluate",
        {
          contextId: await contextId,
          expression: IS_REFUSED,
          awaitPromise: true,
          returnByValue: true,
        },
        sessionId,
      ),
    );
    return answer.success ? answer.data.result.value : null;
  }

  private async judgeAlong(
    { sessionId, nodeId, endsIn }: OutwardWay,
    travel: Point,
    watched: boolean,
  ): Promise<Judgement> {
    const objectId = await nodeId;
    if (objectId === null) return KEPT;
    const answer = judgementSchema.safeParse(
      await this.ask(
        "Runtime.callFunctionOn",
        {
          objectId,
          functionDeclaration: JUDGE_DRAG,
          arguments: [
            { value: travel.x },
            { value: travel.y },
            { value: watched },
          ],
          serializationOptions: {
            serialization: "deep",
            maxDepth: 1,
            additionalParameters: { maxNodeDepth: 0 },
          },
        },
        sessionId,
      ),
    );
    if (!answer.success) return KEPT;
    const [verdict, isOnSlider, locked, ...hosts] =
      answer.data.result.deepSerializedValue.value;
    if (hosts.some(({ value }) => value.shadowRoot !== null)) return KEPT;
    const root = hosts.at(-1);
    if (endsIn !== null && root !== undefined) {
      const { backendNodeId } = root.value;
      const described = await this.ask(
        "DOM.describeNode",
        { backendNodeId, depth: 0 },
        sessionId,
      );
      if (recordValue(described?.["node"])?.["frameId"] !== endsIn) return KEPT;
    }
    return {
      verdict: verdict.value,
      isOnSlider: isOnSlider.value,
      locked: locked.value ?? null,
    };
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

  private scrollBy(wheels: DragWheels, travel: Point): void {
    const { aim, owed } = wheels;
    wheels.owed = {
      x: aim.locked === "x" ? 0 : owed.x + travel.x * aim.wheelScale,
      y: aim.locked === "y" ? 0 : owed.y + travel.y * aim.wheelScale,
    };
    if (!wheels.isSending) void this.sendOwed(wheels);
  }

  /** One wheel at a time: what comes meanwhile goes with the next. */
  private async sendOwed(wheels: DragWheels): Promise<void> {
    const { aim, letGo } = wheels;
    wheels.isSending = true;
    await letGo;
    while (this.wheels === wheels) {
      const deltaX = Math.round(wheels.owed.x);
      const deltaY = Math.round(wheels.owed.y);
      if (deltaX === 0 && deltaY === 0) break;
      wheels.owed = {
        x: wheels.owed.x - deltaX,
        y: wheels.owed.y - deltaY,
      };
      await this.ask(
        "Input.dispatchMouseEvent",
        { type: "mouseWheel", x: aim.x, y: aim.y, deltaX, deltaY },
        undefined,
      );
    }
    wheels.isSending = false;
  }

  private startGlide(drag: ZoomedDrag, liftedAt: number): void {
    const { velocity } = drag;
    const { wheels } = this;
    if (velocity === null || wheels === null) return;
    // The average began from rest; weigh that start back out.
    const covered =
      1 - Math.exp(-(velocity.at - velocity.since) / VELOCITY_SMOOTHING_MS);
    if (covered === 0 || liftedAt - velocity.at > FINGER_REST_MS) return;
    const kept = [wheels.aim.locked, drag.line.keptFrom];
    const perMsX = kept.includes("x") ? 0 : velocity.perMsX / covered;
    const perMsY = kept.includes("y") ? 0 : velocity.perMsY / covered;
    if (Math.hypot(perMsX, perMsY) < GLIDE_LAUNCH_DIP_PER_MS) return;
    const glide: Glide = {
      startedAt: this.port.now(),
      perMsX,
      perMsY,
      wheels,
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
    this.scrollBy(glide.wheels, {
      x: glide.sent.x - reach.x,
      y: glide.sent.y - reach.y,
    });
    glide.sent = reach;
    const speed = Math.hypot(glide.perMsX, glide.perMsY) * decay;
    if (speed * GLIDE_FRAME_MS < 1) this.finishGlide(glide);
    else this.scheduleGlide(glide);
  }

  /** Ends a glide the page no longer follows, so the next tap is a tap. */
  private async watchGlide(glide: Glide): Promise<void> {
    let previous: { readonly page: Point; readonly sent: Point } | null = null;
    await glide.wheels.letGo;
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
