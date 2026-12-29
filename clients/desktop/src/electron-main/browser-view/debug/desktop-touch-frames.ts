import { NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE } from "@traycer/protocol/host/browser/cdp-contracts";
import type { GuestEmbedPlace } from "../../../ipc-contracts/guest-embed-channel";
import { recordValue, stringValue } from "../guards";
import type {
  PointerFrameSession,
  PointerFramesPort,
} from "./browser-pointer-frames";
import { EmbedPairHold, type EmbedPairState } from "./embed-pair-hold";
import {
  EmbedScroll,
  type NodeUnderFinger,
  type ToldStep,
} from "./embed-scroll";
import { TouchFingers, UNUSED_TOUCH_ID } from "./touch-fingers";
import type { WindowTouch, WindowTouchTab } from "./window-touch";

export type DesktopTouchEventType =
  | "touchStart"
  | "touchMove"
  | "touchEnd"
  | "touchCancel";

export interface DesktopTouchPoint {
  readonly x: number;
  readonly y: number;
  readonly id: number;
}

export interface DesktopTouchInput {
  readonly type: DesktopTouchEventType;
  /**
   * Points in the guest's visual-viewport CSS space (`px = (normX * W) / scale`),
   * matching `BrowserInputDispatcher.toDispatch`.
   */
  readonly touchPoints: readonly DesktopTouchPoint[];
}

/** A step as Chromium gets it. */
interface DesktopTouchStep extends DesktopTouchInput {
  readonly timestamp?: number;
}

export type DesktopTouchRecipient =
  | { readonly kind: "top" }
  | { readonly kind: "oopif"; readonly session: PointerFrameSession };

export interface DesktopTouchViewportMetrics {
  readonly pageX: number;
  readonly pageY: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly scale: number;
  readonly clientWidth: number;
  readonly clientHeight: number;
  readonly layoutWidth: number;
  readonly layoutHeight: number;
  readonly contentWidth: number;
  readonly contentHeight: number;
}

/** An embedded page's element in the page around it. */
export interface DesktopOuterFrame {
  readonly sessionId: string | undefined;
  readonly ownerNodeId: number;
  /** The outermost frame of that session. Null for the tab's own page. */
  readonly rootFrameId: string | null;
}

export interface DesktopTouchFramesPort extends PointerFramesPort {
  /** While true Chromium answers no question to the tab's own page. */
  isPageChanging(): boolean;
  /**
   * The page of another process at `point`, asked past the debugger. Null when
   * the tab's own page is there.
   */
  embedAt(point: TouchCoord): Promise<DesktopTouchEmbed | "unknown" | null>;
  /** The touch that all tabs of the window share. */
  windowTouch(): WindowTouch;
  /** Another tab waits while this one's fingers may still count. */
  settleTouch(): void;
  /** A finger is on its way to the embedded page of `sessionId`. */
  enterEmbed(sessionId: string): void;
}

/** What the tab does with two fingers where a step puts them. */
export type DesktopTabPinch =
  /** It leaves the step to their page and Chromium, and may take a later one. */
  | "waits"
  /** It zooms as far as it may, once their page leaves them. */
  | "takes"
  /** As "takes", but its own page has not said yet whether it allows a pinch. */
  | "asks"
  /** The page allows no pinch, so it never takes them. */
  | "leaves"
  /** Nor does Chromium: the style where they landed gives them to the page. */
  | "keeps";

/** An embedded page, found while the tab's own page could not be looked at. */
export interface DesktopTouchEmbed {
  readonly frameId: string;
  readonly session: PointerFrameSession;
  readonly place: GuestEmbedPlace;
  /**
   * Where it is now, once the page shows what the finger may have scrolled.
   * Null when that cannot be told any more.
   */
  readonly placeNow: (
    mayHaveScrolled: boolean,
  ) => Promise<GuestEmbedPlace | null>;
}

export interface DesktopTouchPlan {
  readonly recipient: DesktopTouchRecipient;
  readonly sessionId: string | undefined;
  /** Chromium's number for each finger of the step, by the phone's id. */
  readonly numbers: ReadonlyMap<number, number>;
  readonly pageScale: number;
  readonly viewport: DesktopTouchViewportMetrics | null;
  /**
   * Contact coordinates mapped into the pinned OOPIF's local client CSS space
   * when `recipient.kind === "oopif"`, or `null` when targeting `top`.
   */
  readonly localPoints: readonly DesktopTouchPoint[] | null;
  /** What a gesture's first finger landed on, in the page of `sessionId`. */
  readonly under: NodeUnderFinger | null;
  /** The outermost frame of `sessionId`. Null for the tab's own page. */
  readonly rootFrameId: string | null;
  /**
   * The frames around the page the gesture is in, innermost first, without one
   * that was found while the page changed: nobody knows its element.
   */
  readonly outerFrames: readonly DesktopOuterFrame[];
  readonly previousContactCount: number;
  readonly nextContactCount: number;
  /**
   * The gesture met a page change: the page gets its raw touches, and nothing
   * else is made of them until the last finger is up.
   */
  readonly isPlain: boolean;
  /** Two fingers are down, and the host sends both in one step when both move. */
  readonly isPaired: boolean;
  readonly commit: () => void;
  readonly rollback: () => void;
}

/** What Chromium may count of a tab's fingers. */
interface TouchCount {
  /** The page the first one landed on: it gets every touch in the window. */
  readonly page: string | undefined;
  /** By number, where each finger last landed on that page. */
  readonly places: Map<number, DesktopTouchPoint>;
  landings: number;
}

interface TouchCoord {
  readonly x: number;
  readonly y: number;
}

type TouchBoxTransform = (viewPoint: TouchCoord) => TouchCoord;

interface TouchFrameHop {
  readonly parentSessionId: string | undefined;
  readonly frameId: string;
  /** The element that holds it, or how to ask where a `DesktopTouchEmbed` is. */
  readonly owner: number | DesktopTouchEmbed["placeNow"];
  readonly session: PointerFrameSession;
  /**
   * Settles once the page around it has drawn a frame begun after the call, with
   * how long its frames take it, in ms.
   */
  readonly drawAround: () => Promise<number>;
}

interface ResolvedRecipient {
  readonly recipient: DesktopTouchRecipient;
  readonly hops: readonly TouchFrameHop[];
  readonly localMapper: ((pt: TouchCoord) => TouchCoord) | null;
  /** The tab's own page's scale, when only the embedded page's place told it. */
  readonly pageScale: number | null;
  /** In the recipient's page. */
  readonly under: NodeUnderFinger | null;
}

const TOP_RECIPIENT: ResolvedRecipient = {
  recipient: { kind: "top" },
  hops: [],
  localMapper: null,
  pageScale: null,
  under: null,
};

const MAX_FRAME_DEPTH = 16;

const DRAWN_WORLD = "traycerTouchDrawn";
/** How long a finger waits for the pages around its own to draw. */
const DRAWN_LIMIT_MS = 500;
/** A page whose frames take longer than this falls behind the finger. */
const BUSY_FRAME_MS = 20;
/** So does one that takes longer than this to answer: two frames and a bit. */
const LATE_ANSWER_MS = 40;
/**
 * Settles with a scroll the page heard since the last question, or once it
 * draws a frame. One begun before the question can lack the last step's scroll.
 * Tells the middle one of the last three frames' times, or the shorter of two,
 * from their begin until the page is free again.
 */
const DRAW_FRAME = `(isFirst) => {
  const page = (globalThis.${DRAWN_WORLD} ??= (() => {
    const heard = { hasScrolled: false, settle: null, took: [] };
    const scrolled = ({ target }) => {
      if (!target.querySelector?.("iframe, frame")) return;
      heard.hasScrolled = true;
      if (heard.took.length > 0) heard.settle?.();
    };
    addEventListener("scroll", scrolled, { capture: true, passive: true });
    return heard;
  })());
  if (isFirst) {
    page.hasScrolled = false;
    page.took = [];
  }
  return new Promise((drawn) => {
    const askedAt = performance.now();
    const settle = () => {
      if (page.settle !== settle) return;
      page.settle = null;
      page.hasScrolled = false;
      drawn(page.took.toSorted((a, b) => a - b)[(page.took.length - 1) >> 1]);
    };
    const look = (begunAt) => {
      const isNew = begunAt >= askedAt;
      setTimeout(() => {
        page.took = [...page.took.slice(-2), performance.now() - begunAt];
        if (isNew) settle();
      });
      if (!isNew) requestAnimationFrame(look);
      else if (page.took.length > 0) settle();
    };
    page.settle = settle;
    if (page.hasScrolled && page.took.length > 0) settle();
    requestAnimationFrame(look);
  });
}`;

/** A finger that moves on after this long has rested, to Chromium. */
const PAUSE_SECONDS = 0.04;

/** The steps that go one at a time while a busy page around the embedded one scrolls. */
interface TouchTurns {
  last: Promise<void> | null;
  /** The times of the moves that wait, in seconds. */
  waiting: number[];
  /** The time of the last step sent. */
  sentAt: number;
  /** Settles once the pages around show what was sent before it was asked for. */
  drawn: Promise<void> | null;
  askedAt: number;
}

/**
 * What a wheel's way is multiplied by, because Chromium divides it by the size
 * the window draws the page at. Chromium takes no size below a quarter.
 */
export function wheelScaleOf(guestScale: number): number {
  return guestScale > 0 && Number.isFinite(guestScale)
    ? Math.max(guestScale, 0.25)
    : 1;
}

/**
 * How long after the page answered a lift its tap can still follow: Chromium
 * waits 300 ms for a second tap where one would zoom.
 */
const TAP_SETTLE_MS = 350;

/**
 * How long a renewal still waits for the answer to a touch once the tab's own
 * page answers: an embedded page can hang alone, and Chromium can keep a touch
 * step to itself.
 */
const LET_GO_MS = 500;

/**
 * Pins a desktop `<webview>` touch gesture's frame recipient (top document or
 * out-of-process iframe) from first finger-down (`0 -> 1` active contact)
 * through final release or cancel (`-> 0`), without ever falling back to root
 * if an OOPIF detaches mid-gesture or moving an active gesture to a sibling
 * frame when a second finger lands.
 *
 * On Electron 45 / Chromium 156, `Input.dispatchTouchEvent` dispatches in the
 * target widget's own coordinate space:
 * - Root `<webview>` session (`sessionId === undefined`): guest visual-viewport
 *   CSS coordinates multiplied by `densityScale` (`k`), matching
 *   `Input.dispatchMouseEvent`.
 * - Child OOPIF session (`sessionId !== undefined`): frame-local client CSS
 *   coordinates divided by root `pageScaleFactor` (`Emulation.setDeviceMetricsOverride`
 *   scales only the root widget, not out-of-process child frames).
 */
export class DesktopTouchFrames implements WindowTouchTab {
  private readonly port: DesktopTouchFramesPort;
  private pinned: DesktopTouchRecipient | null = null;
  private starting = false;
  /** Touch steps the page has not answered, by the session they went to. */
  private readonly unanswered = new Set<{
    readonly sessionId: string | undefined;
  }>();
  /** The page's answer to each touch step, until it comes. */
  private readonly answers = new Set<Promise<unknown>>();
  /** The touch of the tab's window, while this tab has it. */
  private window: WindowTouch | null = null;
  /** Null while Chromium counts no finger of this tab. */
  private counted: TouchCount | null = null;
  /** The debugger left before Chromium had counted all fingers off. */
  private isLeft = false;
  /** A tap the app makes itself has begun. */
  private isTapping = false;
  /** Fingers whose landing was refused, until lifted or a new single press begins. */
  private readonly refused = new Set<number>();
  private tapSettling: NodeJS.Timeout | null = null;
  private released: PromiseWithResolvers<void> | null = null;
  private pinnedHops: readonly TouchFrameHop[] = [];
  private pinnedLocalMapper: ((pt: TouchCoord) => TouchCoord) | null = null;
  /** Where a lone first finger landed, and its last step that came in. */
  private lone: {
    readonly landing: DesktopTouchPoint;
    readonly last: DesktopTouchPoint;
    readonly lastSeconds: number;
  } | null = null;
  /** How large the window drew one pixel of the page as the finger landed. */
  private shownScale: number | null = null;
  /** A step that waits for what its embedded page says to the one ahead of it. */
  private held: {
    readonly step: DesktopTouchPoint;
    readonly ahead: DesktopTouchPoint;
    readonly aheadWent: PromiseWithResolvers<void>;
    readonly went: PromiseWithResolvers<void>;
  } | null = null;
  /** Settles once the page answered a held step that the host didn't wait for. */
  private heldAnswer: Promise<void> | null = null;
  /** The page's scale at the last step, for one that cannot ask for it. */
  private pinnedPageScale = 1;
  private isPlain = false;
  /** The steps of a host that sends both fingers in one. */
  private readonly pairedSteps = new WeakSet<DesktopTouchInput>();
  /** Whether the second finger's landing was one of them, until one lifts. */
  private isPaired = false;
  /** When Chromium was told that the last step was, in seconds. */
  private toldAt: number | null = null;
  /** The outermost page of `pinnedHops`, found anew once the page changes. */
  private refound: Promise<DesktopTouchEmbed | "unknown" | null> | null = null;
  /** Chromium's number for each finger that is down, by the phone's id. */
  private active: ReadonlyMap<number, number> = new Map();
  private readonly fingers = new TouchFingers();
  private readonly embedScroll: EmbedScroll;
  private readonly pairHold = new EmbedPairHold();
  private readonly touchEnabledSessions = new Set<string>();
  private turns: TouchTurns = {
    last: null,
    waiting: [],
    sentAt: 0,
    drawn: null,
    askedAt: 0,
  };
  /** Counts the steps sent, and up to which one the pages around show them. */
  private sentSteps = 0;
  private shownSteps = 0;
  /** By the phone's id, where on the tab each finger was in the last step. */
  private places: ReadonlyMap<number, TouchCoord> = new Map();
  private haveMoved = false;
  /** By the phone's id, the last place on the tab each was told at truly. */
  private origins: ReadonlyMap<number, TouchCoord> = new Map();
  /** The phone's density at the last step. It reaches only the tab's own page. */
  private density = 1;
  /** How long the pages around the finger's own take for a frame, in ms. */
  private frameTook = 0;
  /** Raised when the contacts are dropped: a plan made before is void. */
  private contactGeneration = 0;

  constructor(port: DesktopTouchFramesPort) {
    this.port = port;
    this.embedScroll = new EmbedScroll(
      (method, params, sessionId) => port.send(method, params, sessionId),
      process.platform,
    );
  }

  hasActiveContacts(): boolean {
    return this.active.size > 0;
  }

  /**
   * Whether the host of the step that came sends both fingers in one. Kept by
   * step: a later one, of another host, can come while this one waits.
   */
  noteHost(step: DesktopTouchInput, sendsFingerPairs: boolean): void {
    if (sendsFingerPairs) this.pairedSteps.add(step);
  }

  /** The page scrolls under the finger. */
  noteScroll(): void {
    this.fingers.noteScroll();
  }

  /** As `noteScroll`, but only where no style refuses it. */
  noteScrollStep(): void {
    this.fingers.noteStep();
    this.embedScroll.noteAround();
  }

  /** Whether the tab's own page has scrolled in this gesture. */
  hasTabScrolled(): boolean {
    return this.fingers.hasTabScrolled();
  }

  /** Whether the fingers' page refuses, by its style, the scroll they began. */
  isScrollRefused(): boolean {
    return this.fingers.isRefused() || this.embedScroll.hasRefused();
  }

  /** A script in the embedded page of `sessionId` reports. */
  noteBindingCalled(sessionId: string, params: Record<string, unknown>): void {
    this.embedScroll.bindingCalled(sessionId, params);
    if (this.embedScroll.hasTaken()) this.fingers.noteTaken();
  }

  /** As `EmbedScroll.noteWorld`. */
  noteWorld(
    method: string,
    sessionId: string,
    params: Record<string, unknown>,
  ): void {
    this.embedScroll.noteWorld(method, sessionId, params);
  }

  pinnedRecipient(): DesktopTouchRecipient | null {
    return this.pinned;
  }

  /** Whether a finger is down, or on its way to the page. */
  hasFinger(): boolean {
    return this.starting || this.pinned !== null;
  }

  /** Whether a finger is down, or the last one's tap may still be on its way. */
  isBusy(): boolean {
    return this.isTouching() || this.tapSettling !== null;
  }

  private isTouching(): boolean {
    return this.hasFinger() || this.unanswered.size > 0;
  }

  /** Settles once `isBusy` is false. */
  whenReleased(): Promise<void> {
    if (!this.isBusy()) return Promise.resolve();
    this.released ??= Promise.withResolvers<void>();
    return this.released.promise;
  }

  setStarting(starting: boolean): void {
    const wasTouching = this.isTouching();
    this.starting = starting;
    this.noteTouching(wasTouching);
    this.leaveWindow();
  }

  /** Whether a finger may go to Chromium: no other tab has the window's touch. */
  takeWindow(): boolean {
    const window = this.port.windowTouch();
    if (this.window === window) return true;
    if (this.window !== null) this.dropWindow();
    if (!window.take(this)) return false;
    this.window = window;
    return true;
  }

  /** Once Chromium counts no finger of this tab, and owes it no answer. */
  private leaveWindow(): void {
    if (
      !this.isLeft &&
      !this.starting &&
      !this.isTapping &&
      !this.fingers.areDown() &&
      this.answers.size === 0
    )
      this.dropWindow();
  }

  /** The tab is gone, and Chromium's count of its fingers with it. */
  dropWindow(): void {
    this.counted = null;
    this.isLeft = false;
    this.window?.leave(this);
    this.window = null;
  }

  noteWaitedFor(): void {
    this.port.settleTouch();
  }

  private noteLanding(
    page: string | undefined,
    points: readonly DesktopTouchPoint[],
  ): void {
    this.counted ??= { page, places: new Map(), landings: 0 };
    // The place of a finger the app taps with itself is not told.
    this.counted.landings += Math.max(1, points.length);
    if (page !== this.counted.page) return;
    for (const point of points) this.counted.places.set(point.id, point);
  }

  /** Whether Chromium still counts fingers whose debugger has left. */
  hasLeft(): boolean {
    return this.isLeft;
  }

  /** Whether fingers that are up here may still count in Chromium. */
  owesTouch(): boolean {
    return this.isLeft || (this.answers.size > 0 && !this.hasFinger());
  }

  /** The page that Chromium sends the window's touch to. */
  countedPage(): string | undefined {
    return this.counted?.page;
  }

  /** The page of the counted fingers is gone, and the count with it. */
  forgetCount(): void {
    this.counted = null;
    this.isLeft = false;
    this.leaveWindow();
  }

  /**
   * Settles once Chromium counts no finger that is up here. One whose debugger
   * has left lands on its page again, through `send`, and is cancelled. Lifts
   * of a finger that never was down go between, which no page hears of:
   * Chromium counts a landing at most twice, and never less than no finger.
   */
  async settle(
    send: (step: DesktopTouchInput) => Promise<unknown>,
  ): Promise<void> {
    if (!this.isLeft) {
      await Promise.allSettled(this.answers);
      return;
    }
    while (this.isBusy()) await this.whenReleased();
    const { counted } = this;
    if (counted === null) return;
    const [first = { x: 0, y: 0, id: 0 }, ...others] = counted.places.values();
    const touchPoints = [first, ...others];
    counted.landings += touchPoints.length;
    const { landings } = counted;
    const lift: DesktopTouchInput = {
      type: "touchEnd",
      touchPoints: [{ ...first, id: UNUSED_TOUCH_ID }],
    };
    await Promise.all([
      send({ type: "touchStart", touchPoints }),
      ...Array.from({ length: 2 * landings }, () => send(lift)),
      send({ type: "touchCancel", touchPoints: [] }),
    ]);
    // A finger that landed meanwhile may count.
    if (this.counted === counted && counted.landings === landings)
      this.forgetCount();
  }

  noteRefused(points: readonly DesktopTouchPoint[]): void {
    for (const { id } of points) this.refused.add(id);
  }

  clearRefused(): void {
    this.refused.clear();
  }

  /** Whether this start joins a finger whose landing was refused. */
  isRefusedAddition(points: readonly DesktopTouchPoint[]): boolean {
    return (
      this.active.size === 0 &&
      points.length > 1 &&
      points.some(({ id }) => this.refused.has(id))
    );
  }

  /** A step of a tap the app makes itself on `page`, sent as it is. */
  async sendTapStep(
    params: Record<string, unknown>,
    sessionId: string | undefined,
    page: string | undefined,
  ): Promise<unknown> {
    const isStart = params["type"] === "touchStart";
    if (isStart && !this.takeWindow())
      throw new Error(NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE);
    if (isStart) this.noteLanding(page, []);
    this.isTapping = isStart;
    try {
      return await this.noteAnswer(
        this.port.send("Input.dispatchTouchEvent", params, sessionId),
      );
    } catch (error) {
      this.isTapping = false;
      this.leaveWindow();
      throw error;
    }
  }

  /**
   * Runs one touch step, busy until the page has answered it: Chromium makes
   * the tap only then, however long a slow page takes over the lift.
   */
  async whileUnanswered<T>(
    sessionId: string | undefined,
    step: () => Promise<T>,
  ): Promise<T> {
    const sent = { sessionId };
    const wasTouching = this.isTouching();
    this.unanswered.add(sent);
    this.noteTouching(wasTouching);
    let landing = 0;
    try {
      const answer = step();
      landing = this.embedScroll.lastLanding();
      return await this.noteAnswer(answer);
    } finally {
      this.embedScroll.noteAnswered(sessionId, landing);
      this.forgetUnanswered((other) => other === sent);
    }
  }

  private noteAnswer<T>(answer: Promise<T>): Promise<T> {
    this.answers.add(answer);
    const forget = (): void => {
      if (!this.answers.delete(answer)) return;
      this.leaveWindow();
    };
    void answer.then(forget, forget);
    return answer;
  }

  private forgetUnanswered(
    isForgotten: (sent: { readonly sessionId: string | undefined }) => boolean,
  ): void {
    const wasTouching = this.isTouching();
    const forgotten = [...this.unanswered].filter(isForgotten);
    if (forgotten.length === 0) return;
    for (const sent of forgotten) this.unanswered.delete(sent);
    this.noteTouching(wasTouching);
  }

  private pin(recipient: DesktopTouchRecipient | null): void {
    const wasTouching = this.isTouching();
    this.pinned = recipient;
    this.noteTouching(wasTouching);
  }

  private noteTouching(wasTouching: boolean): void {
    if (!wasTouching && !this.isTouching()) return;
    if (this.tapSettling !== null) clearTimeout(this.tapSettling);
    this.tapSettling = this.isTouching()
      ? null
      : setTimeout(() => {
          this.tapSettling = null;
          this.released?.resolve();
          this.released = null;
        }, TAP_SETTLE_MS);
  }

  invalidateSession(sessionId: string): void {
    this.touchEnabledSessions.delete(sessionId);
    this.embedScroll.forget(sessionId);
    // A page that is gone may never answer.
    this.forgetUnanswered((sent) => sent.sessionId === sessionId);
  }

  /**
   * The debugger has left. Chromium still counts each finger whose lift it had
   * not answered, and `settle` takes those off.
   */
  reset(): void {
    this.isLeft ||=
      this.counted !== null &&
      (this.isTapping || this.fingers.areDown() || this.answers.size > 0);
    this.contactGeneration += 1;
    this.lone = null;
    this.turns = {
      last: null,
      waiting: [],
      sentAt: 0,
      drawn: null,
      askedAt: 0,
    };
    this.pin(null);
    this.forgetUnanswered(() => true);
    this.pinnedHops = [];
    this.pinnedLocalMapper = null;
    this.pinnedPageScale = 1;
    this.isPlain = false;
    this.isPaired = false;
    this.toldAt = null;
    this.active = new Map();
    this.fingers.take("touchCancel", []);
    this.answers.clear();
    this.refused.clear();
    this.isTapping = false;
    if (!this.isLeft) this.dropWindow();
    this.touchEnabledSessions.clear();
    this.embedScroll.forgetAll();
  }

  /**
   * Sends a best-effort `touchCancel` to the pinned recipient when contacts
   * are still down (on swap, viewport hand-back, or attachment renewal), then
   * clears local state. Never falls back to root for a dead OOPIF.
   */
  cancelActiveTouch(): Promise<void> {
    return this.cancelContact(false);
  }

  /** The compositor must finish the child's queued moves at the old scale. */
  async cancelBeforeFitShrink(): Promise<void> {
    if (this.hasFinger()) await this.cancelContact(true);
  }

  private async cancelContact(waitForChild: boolean): Promise<void> {
    this.contactGeneration += 1;
    this.lone = null;
    this.embedScroll.dropWait();
    const recipient = this.pinned;
    const hadContacts = this.active.size > 0;
    this.turns = {
      last: null,
      waiting: [],
      sentAt: 0,
      drawn: null,
      askedAt: 0,
    };
    this.pin(null);
    this.forgetUnanswered(() => true);
    this.pinnedHops = [];
    this.pinnedLocalMapper = null;
    this.pinnedPageScale = 1;
    this.isPlain = false;
    this.isPaired = false;
    this.toldAt = null;
    this.active = new Map();
    if (!hadContacts || recipient === null) return;
    if (recipient.kind === "oopif") {
      if (recipient.session.isLive()) {
        const answer = this.sendCancel(recipient.session.sessionId);
        // Ordinary hand-back can proceed while a busy child is unresponsive.
        if (waitForChild) await answer;
      } else {
        this.fingers.take("touchCancel", []);
        this.leaveWindow();
      }
      return;
    }
    await this.sendCancel(undefined);
  }

  /**
   * Cancels what is down before the debugger leaves, and settles once every
   * touch step is answered, or `LET_GO_MS` after the tab's own page answers
   * anything. Null when no answer is owed. Chromium keeps a finger whose
   * debugger left before that, and later ones go to its frame.
   */
  letGo(): Promise<unknown> | null {
    void this.cancelActiveTouch();
    if (this.answers.size === 0) return null;
    return Promise.race([
      Promise.allSettled(this.answers),
      this.readViewportMetrics(undefined).then(
        () =>
          new Promise<void>((resolve) => {
            setTimeout(resolve, LET_GO_MS);
          }),
      ),
    ]);
  }

  /** Cancels the touch for the page; the phone's fingers may stay down. */
  async sendCancel(sessionId: string | undefined): Promise<void> {
    await this.sendLast(sessionId, "touchCancel", null);
  }

  /** As `sendCancel`, but the page hears the touch end, at `timestamp`. */
  async sendLift(
    sessionId: string | undefined,
    timestamp: number,
  ): Promise<void> {
    await this.sendLast(sessionId, "touchEnd", timestamp);
  }

  private async sendLast(
    sessionId: string | undefined,
    type: "touchCancel" | "touchEnd",
    timestamp: number | null,
  ): Promise<void> {
    const step = this.fingers.take(type, []);
    await this.noteAnswer(
      this.port.send(
        "Input.dispatchTouchEvent",
        timestamp === null ? { ...step } : { ...step, timestamp },
        sessionId,
      ),
    ).catch(() => undefined);
  }

  /**
   * Turns touch off in every embedded page that got it for a gesture. The
   * main page's own switch does not reach them, so after a hand-back the
   * desktop's mouse would still act as touch inside them. The answers are
   * not waited for: an embedded page whose process is busy answers only when
   * it yields, and the hand-back must not wait on a page it does not own.
   */
  disableFrameTouchEmulation(): void {
    const sessions = [...this.touchEnabledSessions];
    this.touchEnabledSessions.clear();
    for (const sessionId of sessions) {
      void this.port
        .send(
          "Emulation.setTouchEmulationEnabled",
          { enabled: false },
          sessionId,
        )
        .catch(() => undefined);
    }
  }

  /** Whether the embedded page under both fingers leaves a pinch to the tab. */
  isEmbedPinchFree(): boolean {
    return this.embedScroll.hasTakenPair();
  }

  hasEmbedKept(): boolean {
    return this.embedScroll.hasKept();
  }

  /** Whether a lone finger's way is certain to scroll something in its embed. */
  scrollsEmbed(): boolean {
    return this.embedScroll.scrollsUnder();
  }

  /**
   * The step an embedded page hears before `input`, on the finger's own line,
   * so that it can say who has the finger. `input` is held until then, and what
   * comes after it too. Every step passes here as it comes in.
   */
  stepAhead(
    input: DesktopTouchInput,
    seconds: number | null,
    mayAsk: boolean,
  ): { readonly point: DesktopTouchPoint; readonly seconds: number } | null {
    const [point] = input.touchPoints;
    if (this.held !== null && this.held.ahead === point) return null;
    const { lone } = this;
    this.lone = this.loneAfter(input, seconds);
    if (!mayAsk || lone === null || this.lone === null) return null;
    if (input.type !== "touchMove" || point === undefined || seconds === null)
      return null;
    const { shownScale, pinnedLocalMapper: toLocal } = this;
    if (shownScale === null || toLocal === null || this.active.size !== 1)
      return null;
    const { landing, last, lastSeconds } = lone;
    const from = toLocal(landing);
    const to = toLocal(point);
    const goneTo = (at: TouchCoord): number =>
      Math.hypot(at.x - landing.x, at.y - landing.y) * shownScale;
    const share = this.embedScroll.shareAhead(
      to.x - from.x,
      to.y - from.y,
      goneTo(point),
      goneTo(last),
    );
    if (share === null) return null;
    const place = {
      id: point.id,
      x: landing.x + (point.x - landing.x) * share,
      y: landing.y + (point.y - landing.y) * share,
    };
    const before = Math.hypot(place.x - last.x, place.y - last.y);
    const after = Math.hypot(point.x - place.x, point.y - place.y);
    const part = before + after === 0 ? 1 : before / (before + after);
    this.held = {
      step: point,
      ahead: place,
      aheadWent: Promise.withResolvers<void>(),
      went: Promise.withResolvers<void>(),
    };
    return {
      point: place,
      seconds: lastSeconds + (seconds - lastSeconds) * part,
    };
  }

  /** The lone finger once `input` came in. */
  private loneAfter(
    { type, touchPoints }: DesktopTouchInput,
    seconds: number | null,
  ): DesktopTouchFrames["lone"] {
    const [point] = touchPoints;
    if (point === undefined || touchPoints.length !== 1 || seconds === null)
      return null;
    const { lone } = this;
    if (type === "touchStart")
      return lone === null && this.active.size === 0
        ? { landing: point, last: point, lastSeconds: seconds }
        : null;
    if (type !== "touchMove" || lone === null || point.id !== lone.landing.id)
      return null;
    return { ...lone, last: point, lastSeconds: seconds };
  }

  /** Settles once the held step went. Null when `input` waits for none. */
  whenHeldWent(input: DesktopTouchInput): Promise<void> | null {
    const { held } = this;
    const [point] = input.touchPoints;
    if (held === null || held.ahead === point || held.step === point)
      return null;
    // A cancel leaves the held step no finger to move.
    if (input.type === "touchCancel") this.embedScroll.dropWait();
    // Chromium pinches only when the second finger lands before it took the first.
    if (input.type === "touchStart") this.embedScroll.endWait();
    return held.went.promise;
  }

  /** Settles once the step that is held now went, or never will. */
  async whenHeldStepWent(): Promise<void> {
    await this.held?.went.promise;
  }

  /** The host goes on, though the page has yet to give `answer` to a held step. */
  noteUnanswered(answer: Promise<unknown>): void {
    const forget = (): void => {
      if (this.heldAnswer === settled) this.heldAnswer = null;
    };
    const settled = answer.then(forget, forget);
    this.heldAnswer = settled;
  }

  /** False when the held step has nowhere to go any more. */
  async whenEmbedAnswered(): Promise<boolean> {
    await this.held?.aheadWent.promise;
    return this.embedScroll.whenAnswered();
  }

  /** `input` went to the page, or never will. */
  noteWent(input: DesktopTouchInput): void {
    const { held } = this;
    const [point] = input.touchPoints;
    if (held === null) return;
    if (held.ahead === point) held.aheadWent.resolve();
    if (held.step !== point) return;
    held.went.resolve();
    this.held = null;
  }

  /** The page may never answer, but until the next one comes it still scrolls. */
  navigationStarted(): void {
    this.embedScroll.endWait();
  }

  /** A first finger goes to a page whose pixels the window draws this large. */
  noteShownScale(shownScale: number): void {
    this.shownScale = shownScale;
  }

  /** What to send, in order, for a step whose `points` are the page's own. */
  takeStep(
    type: DesktopTouchEventType,
    points: readonly DesktopTouchPoint[],
    numbers: DesktopTouchPlan["numbers"],
    seconds: number | null,
    density: number,
    drawnAt: number,
    tabPinch: DesktopTabPinch,
    isPaired: boolean,
  ): readonly DesktopTouchStep[] {
    // A finger the app took off the page can land there again.
    if (type === "touchStart" && !this.takeWindow())
      throw new Error(NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE);
    this.sentSteps += 1;
    this.density = density;
    const numbered = points.map((point) => ({
      ...point,
      id: numbers.get(point.id) ?? point.id,
    }));
    const isPairStep = numbered.length === 2;
    const isPairedMove = type === "touchMove" && isPaired;
    // Once Chromium scrolls, it asks the page nothing about a second finger.
    // From an older host nobody can tell yet whether the two will pinch. And a
    // page around has the first finger at another place than its own.
    if (type === "touchStart" && isPairStep && this.embedScroll.hasTaken()) {
      if (!isPaired || this.embedScroll.isScrollingAround())
        return this.landAnew(numbered, seconds, density, drawnAt);
      this.embedScroll.join();
    }
    const landing =
      isPairedMove &&
      isPairStep &&
      tabPinch === "takes" &&
      this.embedScroll.hasJoined()
        ? this.landAnew(
            this.pairHold.places(),
            this.toldAt ?? seconds,
            density,
            drawnAt,
          )
        : [];
    const pair = this.pairState(tabPinch);
    // A lift gets no small move before it then, see `beforeLift`.
    const isPinchOver =
      type === "touchEnd" &&
      pair !== "left" &&
      this.embedScroll.hasTakenPair() &&
      this.pairHold.isPinch();
    const held = this.pairHold.tell(type, numbered, pair);
    this.fingers.drawnAt(drawnAt);
    // A page that keeps both fingers hears where they are from the first move.
    const mayScroll = tabPinch !== "keeps" && !this.embedScroll.hasPair();
    if (isPairedMove) {
      // Their speed counts from the last step that went.
      if (mayScroll && this.fingers.areShortOfScroll(held)) return landing;
      const passing = mayScroll ? this.fingers.passesSlop(held) : null;
      const passed =
        passing === null
          ? null
          : this.embedScroll.pass(held, passing, seconds, density);
      const told = this.embedScroll.tell(type, held, seconds, density);
      return [
        ...landing,
        ...(passed === null ? [] : this.movesTo(passed, mayScroll, false)),
        ...this.movesTo(told, mayScroll, true),
      ];
    }
    const due = type === "touchEnd" ? this.embedScroll.dueBeforeLift() : null;
    const told = this.embedScroll.tell(type, held, seconds, density);
    const since = this.toldAt ?? told.seconds;
    this.toldAt = told.seconds;
    // One left of a pinch that the tab took is to stand.
    const places =
      type === "touchMove" &&
      pair !== "taken" &&
      this.haveMoved &&
      this.lagsAround()
        ? this.fingers.nudged(told.points)
        : told.points;
    const returned = due === null ? null : this.fingers.take("touchMove", due);
    const before =
      type === "touchEnd" && !isPinchOver
        ? this.fingers.beforeLift(
            told.points,
            !mayScroll || this.isScrollRefused(),
          )
        : null;
    const step = this.fingers.take(
      type,
      type === "touchStart" && isPaired && mayScroll
        ? this.fingers.joinStraight(told.points)
        : places,
    );
    if (type === "touchStart")
      this.noteLanding(this.fingers.lastPage(), step.touchPoints);
    // The app's own move is no way that a finger went. At the lift's time, a
    // moment after the last true one, Chromium can reckon a huge speed from it.
    // A move owed to the embedded page has just gone out at the lift's time.
    const beforeAt = returned === null ? since : told.seconds;
    return [
      ...(returned === null ? [] : [stampedAt(returned, told.seconds)]),
      ...(before === null ? [] : [stampedAt(before, beforeAt)]),
      stampedAt(step, told.seconds),
    ];
  }

  /**
   * The first move past Chromium's slop picks the scroll axis. Keep it
   * together even on a slow link and cut only the following moves by time.
   */
  private movesTo(
    { points, seconds }: ToldStep,
    mayScroll: boolean,
    isCutByTime: boolean,
  ): readonly DesktopTouchStep[] {
    const since = this.toldAt ?? seconds;
    this.toldAt = seconds;
    const parts = this.fingers.takeInParts(
      points,
      this.pinned?.kind === "oopif" ? this.pinnedPageScale : null,
      mayScroll,
      !isCutByTime || seconds === null || since === null
        ? null
        : (seconds - since) * 1000,
    );
    if (seconds === null || since === null)
      return parts.map(({ step }) => step);
    // At one time, Chromium could not tell how fast the fingers go.
    return parts.map(({ share, step }) => ({
      ...step,
      timestamp: seconds - (seconds - since) * (1 - share),
    }));
  }

  /**
   * Ends Chromium's scroll of the embedded page and lands its two fingers at
   * `places` once more, so that the page is asked about both. Where its style
   * refuses a pinch, Chromium begins no other scroll with them.
   */
  private landAnew(
    places: readonly DesktopTouchPoint[],
    seconds: number | null,
    density: number,
    drawnAt: number,
  ): readonly DesktopTouchStep[] {
    this.embedScroll.landAnew();
    this.pairHold.begin();
    const told = this.embedScroll.tell(
      "touchStart",
      this.pairHold.tell("touchStart", places, "open"),
      seconds,
      density,
    );
    this.fingers.drawnAt(drawnAt);
    this.toldAt = told.seconds;
    const steps = this.fingers.landAnew(told.points);
    for (const step of steps)
      if (step.type === "touchStart")
        this.noteLanding(this.fingers.lastPage(), step.touchPoints);
    return steps.map((step) => stampedAt(step, told.seconds));
  }

  private pairState(tabPinch: DesktopTabPinch): EmbedPairState {
    if (
      this.pinned?.kind !== "oopif" ||
      this.embedScroll.hasKept() ||
      tabPinch === "leaves" ||
      tabPinch === "keeps"
    )
      return "left";
    return this.embedScroll.hasTakenPair() && tabPinch !== "waits"
      ? "taken"
      : "open";
  }

  async plan(input: DesktopTouchInput): Promise<DesktopTouchPlan> {
    // Its start was refused, or its page is gone.
    if (this.active.size === 0) {
      if (input.type === "touchMove")
        throw new Error(NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE);
      if (
        input.type === "touchStart" &&
        this.isRefusedAddition(input.touchPoints)
      ) {
        this.noteRefused(input.touchPoints);
        throw new Error(NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE);
      }
      if (
        input.type === "touchCancel" ||
        (input.type === "touchEnd" && input.touchPoints.length === 0)
      )
        this.refused.clear();
      else if (input.type === "touchEnd")
        for (const { id } of input.touchPoints) this.refused.delete(id);
    }
    const contactGeneration = this.contactGeneration;
    const wasScrolling = this.scrollsAround();
    if (input.touchPoints.length > 0) await this.whenDrawn();
    const rootMetrics = await this.readViewportMetrics(undefined);
    const previousPageScale = this.pinnedPageScale;
    let pageScale = rootMetrics?.scale ?? previousPageScale;
    const wasPlain = this.isPlain;
    const wasPaired = this.isPaired;
    const previousToldAt = this.toldAt;
    const previousPlaces = this.places;
    const previousPinned = this.pinned;
    const previousHops = this.pinnedHops;
    const previousMapper = this.pinnedLocalMapper;
    const previousOrigins = this.origins;
    const previous = this.active;
    const undoFingers = this.fingers.undo();
    const undoEmbedScroll = this.embedScroll.undo();
    const undoPairHold = this.pairHold.undo();

    const isFreshFirstFinger =
      input.type === "touchStart" &&
      previous.size === 0 &&
      input.touchPoints.length === 1;

    let recipient: DesktopTouchRecipient;
    let hops: readonly TouchFrameHop[] = [];
    let localMapper: ((pt: TouchCoord) => TouchCoord) | null = null;
    let under: NodeUnderFinger | null = null;

    if (isFreshFirstFinger) {
      const first = input.touchPoints[0];
      if (first === undefined) {
        recipient = { kind: "top" };
      } else {
        const resolved = await this.recipientAt(first, rootMetrics);
        recipient = resolved.recipient;
        hops = resolved.hops;
        localMapper = resolved.localMapper;
        pageScale = resolved.pageScale ?? pageScale;
        under = resolved.under;
      }
    } else if (this.pinned !== null) {
      recipient = this.pinned;
      hops = this.pinnedHops;
      localMapper = this.pinnedLocalMapper;
    } else if (input.type === "touchStart" && input.touchPoints.length > 0) {
      const first = input.touchPoints[0];
      if (first === undefined) {
        recipient = { kind: "top" };
      } else {
        const resolved = await this.recipientAt(first, rootMetrics);
        recipient = resolved.recipient;
        hops = resolved.hops;
        localMapper = resolved.localMapper;
        pageScale = resolved.pageScale ?? pageScale;
        under = resolved.under;
      }
    } else {
      recipient = { kind: "top" };
    }

    /** The embedded page was found while the page changed. */
    const isFound = hops.some(({ owner }) => typeof owner !== "number");
    let localPoints: readonly DesktopTouchPoint[] | null = null;
    const truly = input.touchPoints.map((pt) => [pt.id, pt] as const);
    let origins: ReadonlyMap<number, TouchCoord> = new Map([
      ...previousOrigins,
      ...truly,
    ]);
    if (recipient.kind === "oopif") {
      if (!recipient.session.isLive()) {
        void this.cancelActiveTouch();
        // Its last lift or cancel has nothing left to end.
        if (
          input.type !== "touchStart" &&
          fingersAfter(previous, input).size === 0
        )
          return this.plan(input);
        throw new Error(NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE);
      }
      // A hand-back while the page was read has turned touch off in the
      // embedded pages; this plan must not turn it back on.
      if (this.contactGeneration !== contactGeneration)
        throw new Error("Touch contacts were reset before dispatch.");
      this.embedScroll.watch(recipient.session.sessionId);
      this.port.enterEmbed(recipient.session.sessionId);
      await this.ensureFrameTouchEmulation(recipient.session);
      if (input.touchPoints.length === 0) {
        localPoints = [];
      } else {
        if (!isFreshFirstFinger && hops.length > 0) {
          const refreshed = await this.buildPinnedLocalMapper(
            rootMetrics === null ? await this.refind(hops, input) : hops,
            rootMetrics,
            !isLift(input.type) && !this.embedScroll.isScrolling(),
          );
          if (this.contactGeneration !== contactGeneration)
            throw new Error("Touch contacts were reset before dispatch.");
          // It began while the place was read, which can be of before.
          if (!wasScrolling && this.scrollsAround()) return this.plan(input);
          if (refreshed !== null) {
            localMapper = refreshed.localMapper;
            pageScale = refreshed.pageScale ?? pageScale;
          } else if (
            !isLift(input.type) &&
            (isFound ||
              // A second finger that lands doesn't end the first one's touch.
              (input.type === "touchMove" &&
                rootMetrics === null &&
                this.fingers.scrollsTab()))
          ) {
            // Sent to its last place, the finger would chase the page around it.
            void this.cancelActiveTouch();
            throw new Error(NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE);
          }
        }
        // Such a page goes `density` times as far as the finger, and takes the
        // finger's own with it: the way is divided before it is looked up there.
        if (input.type !== "touchStart" && this.embedScroll.isScrollingAround())
          origins = new Map([...truly, ...previousOrigins]);
        const mapCoord = localMapper;
        localPoints = input.touchPoints.map((pt) => {
          const { x, y } = origins.get(pt.id) ?? pt;
          const at = {
            x: x + (pt.x - x) / this.density,
            y: y + (pt.y - y) / this.density,
          };
          return { id: pt.id, ...(mapCoord === null ? at : mapCoord(at)) };
        });
      }
    }

    const sessionId =
      recipient.kind === "oopif" ? recipient.session.sessionId : undefined;
    if (previous.size === 0) {
      this.embedScroll.begin(sessionId, under);
      this.embedScroll.watchAround(
        new Set(hops.slice(0, -1).map(({ session }) => session.sessionId)),
      );
      this.pairHold.begin();
      this.refound = null;
    }
    const numbers = new Map(previous);
    for (const { id } of input.touchPoints) {
      if (numbers.has(id)) continue;
      numbers.set(
        id,
        numbers.size === 0
          ? this.fingers.first(hops.at(-1)?.frameId)
          : this.fingers.another(new Set(numbers.values())),
      );
    }
    const next = fingersAfter(numbers, input);
    const isPlain =
      isFound || (previous.size > 0 && wasPlain) || this.port.isPageChanging();
    const isPaired =
      next.size > 1 &&
      (previous.size > 1 ? wasPaired : this.pairedSteps.has(input));
    const nextPinned = next.size === 0 ? null : recipient;
    const nextHops = next.size === 0 ? [] : hops;
    const nextMapper = next.size === 0 ? null : localMapper;

    return {
      recipient,
      sessionId,
      numbers,
      pageScale,
      viewport: rootMetrics,
      localPoints,
      under,
      rootFrameId: hops.at(-1)?.frameId ?? null,
      outerFrames: outerFramesOf(hops),
      previousContactCount: previous.size,
      nextContactCount: next.size,
      isPlain,
      isPaired,
      commit: () => {
        if (this.contactGeneration !== contactGeneration)
          throw new Error("Touch contacts were reset before dispatch.");
        this.active = next;
        this.haveMoved = input.touchPoints.some(({ id, x, y }) => {
          const last = this.places.get(id);
          return last?.x !== x || last.y !== y;
        });
        const places = new Map(next.size === 0 ? [] : this.places);
        for (const point of input.touchPoints) places.set(point.id, point);
        this.places = places;
        this.origins = new Map([...origins].filter(([id]) => next.has(id)));
        this.pin(nextPinned);
        this.pinnedHops = nextHops;
        if (previous.size === 0) {
          this.frameTook = 0;
          // Asked now, the answer is mostly there before the finger scrolls.
          if (nextHops.length > 0) void this.askDrawn();
        }
        this.pinnedLocalMapper = nextMapper;
        this.pinnedPageScale = next.size === 0 ? 1 : pageScale;
        this.isPlain = next.size > 0 && isPlain;
        this.isPaired = isPaired;
      },
      rollback: () => {
        if (this.contactGeneration !== contactGeneration) return;
        this.active = previous;
        this.places = previousPlaces;
        undoFingers();
        this.leaveWindow();
        undoEmbedScroll();
        this.origins = previousOrigins;
        undoPairHold();
        this.pin(previousPinned);
        this.pinnedHops = previousHops;
        this.pinnedLocalMapper = previousMapper;
        this.pinnedPageScale = previousPageScale;
        this.isPlain = wasPlain;
        this.isPaired = wasPaired;
        this.toldAt = previousToldAt;
      },
    };
  }

  private async ensureFrameTouchEmulation(
    session: PointerFrameSession,
  ): Promise<void> {
    if (this.touchEnabledSessions.has(session.sessionId)) return;
    // Recorded before the answer, so a hand-back meanwhile turns it off.
    this.touchEnabledSessions.add(session.sessionId);
    try {
      await this.port.send(
        "Emulation.setTouchEmulationEnabled",
        { enabled: true, maxTouchPoints: 5 },
        session.sessionId,
      );
    } catch (error) {
      this.touchEnabledSessions.delete(session.sessionId);
      throw error;
    }
  }

  /**
   * Whom a first finger at `point` is for. While the page changes, its preload
   * and the browser name the embedded page of another process. A finger on one
   * they cannot name is dropped whole: it would reach the page around it, or
   * another one. One whose process is the page's own counts as such a page too
   * when the tab has another that is and it cannot be read, or any page of the
   * tab's process holds that other one.
   */
  private async recipientAt(
    point: TouchCoord,
    rootMetrics: DesktopTouchViewportMetrics | null,
  ): Promise<ResolvedRecipient> {
    const resolved =
      rootMetrics === null
        ? TOP_RECIPIENT
        : await this.resolveRecipient(point, rootMetrics, null);
    // Asked last: a change that began meanwhile left the look unfinished.
    if (!this.port.isPageChanging()) return resolved;
    const embed = await this.port.embedAt(point);
    if (embed === null) return TOP_RECIPIENT;
    if (embed === "unknown")
      throw new Error(NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE);
    return this.resolveRecipient(point, null, embed);
  }

  /** Looks from the tab's own page inwards, or from `embed` in it. */
  private async resolveRecipient(
    point: TouchCoord,
    rootViewport: DesktopTouchViewportMetrics | null,
    embed: DesktopTouchEmbed | null,
  ): Promise<ResolvedRecipient> {
    let sessionId: string | undefined;
    let deepest: PointerFrameSession | null = null;
    let under: NodeUnderFinger | null = null;
    const hops: TouchFrameHop[] = [];
    const stepMappers: Array<(pt: TouchCoord) => TouchCoord> = [];
    let at = point;
    let viewport: DesktopTouchViewportMetrics | null = rootViewport;
    if (embed !== null) {
      const toLocal = this.placeMapper(embed.place);
      hops.push({
        parentSessionId: undefined,
        frameId: embed.frameId,
        owner: embed.placeNow,
        session: embed.session,
        // `placeNow` waits for that itself.
        drawAround: () => Promise.resolve(0),
      });
      stepMappers.push(toLocal);
      deepest = embed.session;
      sessionId = embed.session.sessionId;
      at = toLocal(point);
      viewport = await this.readViewportMetrics(sessionId);
    }

    for (let depth = hops.length; depth < MAX_FRAME_DEPTH; depth += 1) {
      if (viewport === null) break;
      const vp = viewport;
      const isRootDepth = depth === 0;
      const unscaledX = isRootDepth ? at.x : at.x / (vp.scale || 1);
      const unscaledY = isRootDepth ? at.y : at.y / (vp.scale || 1);
      let hit: Record<string, unknown> | null;
      try {
        hit = recordValue(
          await this.port.send(
            "DOM.getNodeForLocation",
            {
              x: Math.round(vp.pageX + unscaledX),
              y: Math.round(vp.pageY + unscaledY),
              includeUserAgentShadowDOM: true,
              ignorePointerEventsNone: false,
            },
            sessionId,
          ),
        );
      } catch {
        break;
      }
      const ownerNodeId = hit?.["backendNodeId"];
      const parentFrameId = stringValue(hit?.["frameId"]);
      if (typeof ownerNodeId !== "number" || parentFrameId === null) break;
      under = { backendNodeId: ownerNodeId, frameId: parentFrameId };
      let node: Record<string, unknown> | null;
      try {
        node = recordValue(
          recordValue(
            await this.port.send(
              "DOM.describeNode",
              { backendNodeId: ownerNodeId },
              sessionId,
            ),
          )?.["node"],
        );
      } catch {
        break;
      }
      const frameId = stringValue(node?.["frameId"]);
      if (frameId === null) break;
      const box = await this.readBoxTransform(sessionId, ownerNodeId);
      if (box === null) break;
      // The box is where the view shows it, moved by the view's own offset.
      const local = box.project({ x: unscaledX, y: unscaledY }, true);
      if (local === null) break;
      const childSession = await this.port.frameSession(
        frameId,
        parentFrameId,
        sessionId,
      );
      if (childSession === null) break;
      hops.push({
        parentSessionId: sessionId,
        frameId,
        owner: ownerNodeId,
        session: childSession,
        drawAround: this.frameDrawer(parentFrameId, sessionId),
      });
      const stepScale = vp.scale || 1;
      const unboundProject = box.transform;
      stepMappers.push((incoming) =>
        unboundProject({
          x: isRootDepth ? incoming.x : incoming.x / stepScale,
          y: isRootDepth ? incoming.y : incoming.y / stepScale,
        }),
      );
      deepest = childSession;
      under = null;
      sessionId = childSession.sessionId;
      at = local;
      viewport = await this.readViewportMetrics(sessionId);
    }

    if (deepest === null) {
      return { ...TOP_RECIPIENT, under };
    }
    return {
      recipient: { kind: "oopif", session: deepest },
      hops,
      localMapper: composeStepMappers(stepMappers),
      pageScale: embed?.place.pageScale ?? null,
      under,
    };
  }

  private placeMapper({
    origin,
    perX,
    perY,
  }: GuestEmbedPlace): TouchBoxTransform {
    const zoom = this.port.embedZoom();
    return ({ x, y }) => ({
      x: (origin.x + x * perX.x + y * perY.x) / zoom,
      y: (origin.y + x * perX.y + y * perY.y) / zoom,
    });
  }

  /**
   * `hops` for a finger that landed before the page changed, once it scrolls
   * that page: the outermost is found anew, as only the preload can tell where
   * it is. It is asked at the first step already, as the finger is still on it.
   */
  private async refind(
    hops: readonly TouchFrameHop[],
    { touchPoints: [finger] }: DesktopTouchInput,
  ): Promise<readonly TouchFrameHop[]> {
    const [outermost, ...inner] = hops;
    if (finger === undefined || typeof outermost?.owner !== "number")
      return hops;
    this.refound ??= this.port.embedAt(finger).catch(() => null);
    if (!this.fingers.scrollsTab()) return hops;
    const embed = await this.refound;
    if (
      embed === null ||
      embed === "unknown" ||
      embed.frameId !== outermost.frameId
    ) {
      this.refound = null;
      return hops;
    }
    return [{ ...outermost, owner: embed.placeNow }, ...inner];
  }

  /** Whether a lone finger scrolls a page around the embedded one it is on. */
  private scrollsAround(): boolean {
    return (
      this.pinnedHops.length > 0 &&
      (this.fingers.scrollsTab() ||
        (this.fingers.isAlone() &&
          this.embedScroll.hasTaken() &&
          !this.embedScroll.isScrolling()))
    );
  }

  /**
   * As `scrollsAround`, on a page too busy to keep up with the finger. On any
   * other a step doesn't wait: it would only make the scroll less even, and a
   * flick glide too far. But an embedded page around goes `density` times as far
   * as the finger seems to, so a scroll counted twice there grows with each step.
   */
  private lagsAround(): boolean {
    const { drawn, askedAt } = this.turns;
    const isLate = drawn !== null && Date.now() - askedAt > LATE_ANSWER_MS;
    return (
      this.scrollsAround() &&
      (isLate ||
        this.frameTook > BUSY_FRAME_MS ||
        this.embedScroll.isScrollingAround())
    );
  }

  /**
   * Runs `step`. Moves that scroll a busy page around their own go one at a time,
   * and some of those that wait are left out, or a drag would fall behind. But
   * the finger must not seem to pause, for a lift glides only from moves that
   * follow each other closely. Where it has, or too many wait, only the newest
   * goes: Chromium takes two close moves after a pause for a sudden speed.
   */
  async inTurn<T>(
    type: DesktopTouchEventType,
    seconds: number | null,
    step: () => Promise<T>,
    leftOut: T,
  ): Promise<T> {
    const { turns } = this;
    const before = turns.last;
    const at = seconds ?? Date.now() / 1000;
    if (before === null && !this.lagsAround()) {
      turns.sentAt = at;
      return step();
    }
    const { promise, resolve } = Promise.withResolvers<void>();
    turns.last = promise;
    try {
      const waiting = type === "touchMove" ? turns.waiting : null;
      if (waiting !== null) waiting.push(at);
      else turns.waiting = [];
      await before;
      if (waiting !== null) {
        await this.whenDrawn();
        waiting.shift();
        const [next] = waiting;
        const pausesAt = turns.sentAt + PAUSE_SECONDS;
        if (
          next !== undefined &&
          (next <= pausesAt || at > pausesAt || waiting.length > 2)
        )
          return leftOut;
      }
      turns.sentAt = at;
      return await step();
    } finally {
      resolve();
      if (turns.last === promise) turns.last = null;
    }
  }

  /**
   * While a finger scrolls a busy page around its own, waits until that one shows
   * the last step. Chromium adds the embedded page's place now to where a finger
   * is told to be in it. Were that worked out from the place before the scroll,
   * the scroll would count twice, and each step would add to it.
   */
  private async whenDrawn(): Promise<void> {
    while (this.shownSteps !== this.sentSteps && this.scrollsAround()) {
      // No page scrolls for a step before the finger's own has handled it.
      if (this.heldAnswer !== null && this.lagsAround()) {
        await this.heldAnswer;
        continue;
      }
      const drawn = this.turns.drawn ?? this.askDrawn();
      if (!this.lagsAround()) return;
      await drawn;
    }
  }

  private askDrawn(): Promise<void> {
    const { sentSteps, turns, pinnedHops } = this;
    const drawn = Promise.all(
      pinnedHops.map(({ drawAround }) => withinDrawnLimit(drawAround())),
    ).then((took) => {
      if (turns.drawn === drawn) turns.drawn = null;
      this.shownSteps = sentSteps;
      if (this.pinnedHops === pinnedHops) this.frameTook = Math.max(...took);
    });
    turns.drawn = drawn;
    turns.askedAt = Date.now();
    return drawn;
  }

  private frameDrawer(
    frameId: string,
    sessionId: string | undefined,
  ): TouchFrameHop["drawAround"] {
    let world: Promise<unknown> | null = null;
    return async () => {
      const isFirst = world === null;
      world ??= this.port.send(
        "Page.createIsolatedWorld",
        { frameId, worldName: DRAWN_WORLD },
        sessionId,
      );
      const contextId = recordValue(await world)?.["executionContextId"];
      // Without it, the script would run in the page's own world.
      if (typeof contextId !== "number") return 0;
      const answer = await this.port.send(
        "Runtime.evaluate",
        {
          contextId,
          expression: `(${DRAW_FRAME})(${String(isFirst)})`,
          awaitPromise: true,
        },
        sessionId,
      );
      const took = recordValue(recordValue(answer)?.["result"])?.["value"];
      return typeof took === "number" ? took : 0;
    };
  }

  private async buildPinnedLocalMapper(
    hops: readonly TouchFrameHop[],
    rootViewport: DesktopTouchViewportMetrics | null,
    mayHaveScrolled: boolean,
  ): Promise<Pick<ResolvedRecipient, "localMapper" | "pageScale"> | null> {
    const stepMappers: Array<(pt: TouchCoord) => TouchCoord> = [];
    let pageScale: number | null = null;
    for (let index = 0; index < hops.length; index += 1) {
      const hop = hops[index];
      if (hop === undefined) break;
      const { owner } = hop;
      if (typeof owner !== "number") {
        const place = await owner(mayHaveScrolled);
        if (place === null) return null;
        pageScale = place.pageScale;
        stepMappers.push(this.placeMapper(place));
        continue;
      }
      const isRootDepth = index === 0;
      const vp = isRootDepth
        ? rootViewport
        : await this.readViewportMetrics(hop.parentSessionId);
      if (vp === null) return null;
      const box = await this.readBoxTransform(hop.parentSessionId, owner);
      if (box === null) return null;
      const stepScale = vp.scale || 1;
      const unboundProject = box.transform;
      stepMappers.push((incoming) =>
        unboundProject({
          x: isRootDepth ? incoming.x : incoming.x / stepScale,
          y: isRootDepth ? incoming.y : incoming.y / stepScale,
        }),
      );
    }
    return stepMappers.length === hops.length
      ? { localMapper: composeStepMappers(stepMappers), pageScale }
      : null;
  }

  async readViewportMetrics(
    sessionId: string | undefined,
  ): Promise<DesktopTouchViewportMetrics | null> {
    let metrics: Record<string, unknown> | null;
    try {
      metrics = recordValue(
        await this.port.send("Page.getLayoutMetrics", {}, sessionId),
      );
    } catch {
      return null;
    }
    const viewport = recordValue(metrics?.["cssVisualViewport"]);
    const layoutViewport = recordValue(metrics?.["cssLayoutViewport"]);
    const content = recordValue(metrics?.["cssContentSize"]);
    const clientWidth = finiteOr(viewport?.["clientWidth"], 0);
    const clientHeight = finiteOr(viewport?.["clientHeight"], 0);
    const scale = finiteOr(viewport?.["scale"], 1) || 1;
    const fallbackWidth = Math.max(1, clientWidth * scale);
    const fallbackHeight = Math.max(1, clientHeight * scale);
    const rawLayoutWidth = finiteOr(
      layoutViewport?.["clientWidth"],
      fallbackWidth,
    );
    const rawLayoutHeight = finiteOr(
      layoutViewport?.["clientHeight"],
      fallbackHeight,
    );
    const layoutWidth = rawLayoutWidth > 0 ? rawLayoutWidth : fallbackWidth;
    const layoutHeight = rawLayoutHeight > 0 ? rawLayoutHeight : fallbackHeight;
    return {
      pageX: finiteOr(viewport?.["pageX"], 0),
      pageY: finiteOr(viewport?.["pageY"], 0),
      offsetX: finiteOr(viewport?.["offsetX"], 0),
      offsetY: finiteOr(viewport?.["offsetY"], 0),
      scale,
      clientWidth,
      clientHeight,
      layoutWidth,
      layoutHeight,
      contentWidth: finiteOr(content?.["width"], layoutWidth),
      contentHeight: finiteOr(content?.["height"], layoutHeight),
    };
  }

  private async readBoxTransform(
    sessionId: string | undefined,
    ownerNodeId: number,
  ): Promise<{
    readonly transform: TouchBoxTransform;
    readonly project: (
      viewPoint: TouchCoord,
      inside: boolean,
    ) => TouchCoord | null;
  } | null> {
    let model: Record<string, unknown> | null;
    try {
      model = recordValue(
        recordValue(
          await this.port.send(
            "DOM.getBoxModel",
            { backendNodeId: ownerNodeId },
            sessionId,
          ),
        )?.["model"],
      );
    } catch {
      return null;
    }
    const content = quad(model?.["content"]);
    const border = quad(model?.["border"]);
    const width = model?.["width"];
    const height = model?.["height"];
    if (
      content === null ||
      border === null ||
      typeof width !== "number" ||
      typeof height !== "number" ||
      width <= 0 ||
      height <= 0
    ) {
      return null;
    }
    const across = { x: content[2] - content[0], y: content[3] - content[1] };
    const down = { x: content[6] - content[0], y: content[7] - content[1] };
    const determinant = across.x * down.y - across.y * down.x;
    if (determinant === 0) return null;
    const scaleX =
      Math.hypot(border[2] - border[0], border[3] - border[1]) / width;
    const scaleY =
      Math.hypot(border[6] - border[0], border[7] - border[1]) / height;
    if (scaleX <= 0 || scaleY <= 0) return null;
    // A page embedded in another embedded one has pixels of the same size.
    const zoom = sessionId === undefined ? this.port.embedZoom() : 1;
    const acrossLen = Math.hypot(across.x, across.y) / zoom;
    const downLen = Math.hypot(down.x, down.y) / zoom;
    const project = (
      viewPoint: TouchCoord,
      inside: boolean,
    ): TouchCoord | null => {
      const offset = {
        x: viewPoint.x - content[0],
        y: viewPoint.y - content[1],
      };
      const u = (offset.x * down.y - offset.y * down.x) / determinant;
      const v = (across.x * offset.y - across.y * offset.x) / determinant;
      if (inside && (u < 0 || u >= 1 || v < 0 || v >= 1)) return null;
      return {
        x: (u * acrossLen) / scaleX,
        y: (v * downLen) / scaleY,
      };
    };
    return {
      transform: (viewPoint) => {
        const offset = {
          x: viewPoint.x - content[0],
          y: viewPoint.y - content[1],
        };
        const u = (offset.x * down.y - offset.y * down.x) / determinant;
        const v = (across.x * offset.y - across.y * offset.x) / determinant;
        return {
          x: (u * acrossLen) / scaleX,
          y: (v * downLen) / scaleY,
        };
      },
      project,
    };
  }
}

function outerFramesOf(
  hops: readonly TouchFrameHop[],
): readonly DesktopOuterFrame[] {
  return hops
    .flatMap(({ parentSessionId, owner }, index) =>
      typeof owner === "number"
        ? [
            {
              sessionId: parentSessionId,
              ownerNodeId: owner,
              rootFrameId: hops[index - 1]?.frameId ?? null,
            },
          ]
        : [],
    )
    .reverse();
}

function composeStepMappers(
  steps: ReadonlyArray<(pt: TouchCoord) => TouchCoord>,
): (pt: TouchCoord) => TouchCoord {
  return (initial) => {
    let cur = initial;
    for (const step of steps) {
      cur = step(cur);
    }
    return cur;
  };
}

/**
 * Maps guest visual-viewport touch points (`px = (normX * W) / pageScale`) into
 * the coordinates `Input.dispatchTouchEvent` expects on Electron 45 / Chromium 156:
 * - Root `<webview>` session (`localPoints === null`): scales by `densityScale`
 *   (`k`), matching `scaleRootMouseParams` under `Emulation.setDeviceMetricsOverride`.
 * - Child OOPIF session (`localPoints !== null`): divides frame-local CSS
 *   coordinates by root `pageScaleFactor`.
 */
export function mapTouchPointsForDispatch(
  points: readonly DesktopTouchPoint[],
  localPoints: readonly DesktopTouchPoint[] | null,
  pageScaleFactor: number,
  densityScale: number,
): readonly DesktopTouchPoint[] {
  if (localPoints !== null) {
    const s =
      pageScaleFactor > 0 && Number.isFinite(pageScaleFactor)
        ? pageScaleFactor
        : 1;
    return localPoints.map((pt) => ({
      id: pt.id,
      x: pt.x / s,
      y: pt.y / s,
    }));
  }
  const k =
    densityScale > 0 && Number.isFinite(densityScale) ? densityScale : 1;
  return points.map((pt) => ({
    id: pt.id,
    x: pt.x * k,
    y: pt.y * k,
  }));
}

/** A step goes on without a page that is gone, or that draws nothing. */
async function withinDrawnLimit(drawn: Promise<number>): Promise<number> {
  const late = Promise.withResolvers<number>();
  const limit = setTimeout(() => late.resolve(Infinity), DRAWN_LIMIT_MS);
  const took = await Promise.race([drawn, late.promise]).catch(() => 0);
  clearTimeout(limit);
  return took;
}

function stampedAt(
  step: DesktopTouchInput,
  seconds: number | null,
): DesktopTouchStep {
  return seconds === null ? step : { ...step, timestamp: seconds };
}

function isLift(type: DesktopTouchEventType): boolean {
  return type === "touchEnd" || type === "touchCancel";
}

/** The fingers of `fingers` still down after `input`, which names those it lifts. */
function fingersAfter(
  fingers: ReadonlyMap<number, number>,
  { type, touchPoints }: DesktopTouchInput,
): ReadonlyMap<number, number> {
  if (!isLift(type)) return fingers;
  if (type === "touchCancel" || touchPoints.length === 0) return new Map();
  const lifted = new Set(touchPoints.map(({ id }) => id));
  return new Map([...fingers].filter(([id]) => !lifted.has(id)));
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function quad(
  value: unknown,
):
  | readonly [number, number, number, number, number, number, number, number]
  | null {
  if (
    !Array.isArray(value) ||
    value.length !== 8 ||
    !value.every((entry) => typeof entry === "number" && Number.isFinite(entry))
  ) {
    return null;
  }
  return [
    value[0],
    value[1],
    value[2],
    value[3],
    value[4],
    value[5],
    value[6],
    value[7],
  ];
}
