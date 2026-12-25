import {
  createContext,
  runInContext,
  runInNewContext,
  type Context,
} from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  DesktopOuterFrame,
  DesktopTouchEventType,
  DesktopTouchInput,
  DesktopTouchPlan,
  DesktopTouchViewportMetrics,
} from "../desktop-touch-frames";
import { LONG_PRESS_DELAY_MS } from "../desktop-touch-gestures";
import { DesktopZoomedDrag } from "../desktop-zoomed-drag";
import { judgementAnswer, plainJudgement } from "./zoomed-drag-answers";

/** A page zoomed to 2: a place of the page is half that place on the tile. */
const ZOOMED: DesktopTouchViewportMetrics = {
  pageX: 0,
  pageY: 0,
  offsetX: 0,
  offsetY: 0,
  scale: 2,
  clientWidth: 200,
  clientHeight: 300,
  layoutWidth: 400,
  layoutHeight: 600,
  contentWidth: 400,
  contentHeight: 4000,
};

interface Place {
  readonly x: number;
  readonly y: number;
}

/** A place on the phone's tile, on the vertical line the finger starts on. */
function at(y: number): Place {
  return { x: 100, y };
}

interface SentTouch {
  readonly type: DesktopTouchEventType;
  readonly places: readonly Place[];
}

interface Wheel {
  readonly x: number;
  readonly y: number;
  readonly deltaX: number;
  readonly deltaY: number;
}

/** A page's `MessageChannel`, whose message arrives without a timer. */
class TurnChannel {
  readonly port1 = { onmessage: (): void => {} };
  readonly port2 = {
    postMessage: (): void => queueMicrotask(() => this.port1.onmessage()),
  };
}

interface HeardTouch {
  readonly type: "touchstart" | "touchmove";
  readonly isTrusted: boolean;
  readonly touches: readonly object[];
  defaultPrevented: boolean;
}

/** One world for the page's scripts, where the test says when a move is heard. */
class FingerWorld {
  private readonly listeners = new Map<
    string,
    (event: HeardTouch) => Promise<void>
  >();
  readonly context: Context = createContext({
    MessageChannel: TurnChannel,
    addEventListener: (
      type: string,
      listener: (event: HeardTouch) => Promise<void>,
    ) => this.listeners.set(type, listener),
  });

  async hear(type: HeardTouch["type"], refuses: boolean): Promise<void> {
    const listener = this.listeners.get(type);
    if (listener === undefined) throw new Error(`nothing listens for ${type}`);
    const event: HeardTouch = {
      type,
      isTrusted: true,
      touches: [{}],
      defaultPrevented: false,
    };
    const noted = listener(event);
    // The page's own listeners run after the one that watches.
    event.defaultPrevented = refuses;
    await noted;
  }
}

/**
 * The class on a fake page: `under` is the element below the finger, and the
 * page script the class sends runs on it for real. The window draws the page at
 * `guestScale`, so Chromium's slop plus 2 is 32 of the phone's pixels.
 */
class DragPage {
  under: Node = document.body.appendChild(document.createElement("div"));
  /** The elements that embed the finger's page, by backend node id. */
  readonly owners = new Map<number, Element>();
  outerFrames: readonly DesktopOuterFrame[] = [];
  /** The outermost frame of the finger's session. Null for the tab's page. */
  rootFrameId: string | null = null;
  /** The frame each embedded page is in, as the debugger names it. */
  readonly frameIds = new Map<Document, string>();
  sessionId: string | undefined = undefined;
  viewport: DesktopTouchViewportMetrics = ZOOMED;
  guestScale = 0.5;
  densityScale = 1;
  touchApplied = true;
  refusedAtStart = false;
  refusedAtMove = false;
  /** Runs the page's scripts for real. Without it their answers are set above. */
  world: FingerWorld | null = null;
  refusalQuestions = 0;
  readonly refusalAsked = Promise.withResolvers<void>();
  /** Whether the page scrolls by what a wheel asks. */
  follows = true;
  /** Questions the page leaves open, until `answer` is called. */
  readonly silent = new Set<
    "script" | "world" | "resolve" | "judge" | "refusal" | "describe"
  >();
  answer: (value: unknown) => void = () => {};
  /** The elements with a shadow root that no script is shown. */
  readonly closedHosts = new Set<object>();
  /** The elements with a root of Chromium's own. */
  readonly ownRootHosts = new Set<object>();
  refusesScript = false;
  /**
   * How long the embedded page's frames take. It answers at the end of one all
   * that came until then. At 0 it answers at once.
   */
  frameMs = 0;
  private frame: Promise<void> | null = null;
  private readonly backendIds = new Map<object, number>();
  describeFails = false;
  /** Whether the finger's way is certain to scroll something in its embed. */
  scrollsEmbed = false;

  readonly touches: SentTouch[] = [];
  readonly wheels: Wheel[] = [];
  readonly cancels: Array<string | undefined> = [];
  /** The lifts sent in place of a cancel, and how long after now they are. */
  readonly lifts: Array<{
    readonly sessionId: string | undefined;
    readonly inMs: number;
  }> = [];
  readonly glides: boolean[] = [];
  readonly methods: string[] = [];
  /** The sessions of the pages that were asked whose the drag is. */
  readonly asked: Array<string | undefined> = [];
  pinchHandOvers = 0;
  /** What a cancel is answered with, and when the first one is asked. */
  cancelAnswer: Promise<void> = Promise.resolve();
  readonly cancelAsked = Promise.withResolvers<void>();
  renew: () => void = () => {};

  private scrolled: Place = { x: 0, y: 0 };
  private contacts = 0;
  /** What the debugger holds for the class, by object id. */
  private readonly objects = new Map<
    string,
    { readonly sessionId: string | undefined; readonly value: unknown }
  >();
  private objectsMade = 0;

  readonly drag = new DesktopZoomedDrag({
    isTouchApplied: () => this.touchApplied,
    sendCommand: (method, params, sessionId) =>
      this.respond(method, params, sessionId),
    readViewportMetrics: () =>
      Promise.resolve({
        ...this.viewport,
        pageX: this.scrolled.x,
        pageY: this.scrolled.y,
      }),
    cancelTouch: (sessionId) => {
      this.cancels.push(sessionId);
      this.cancelAsked.resolve();
      return this.inTurn(sessionId, () => this.cancelAnswer);
    },
    liftTouch: (sessionId, seconds) => {
      this.lifts.push({
        sessionId,
        inMs: Math.round(seconds * 1000 - Date.now()),
      });
      return Promise.resolve();
    },
    scrollsEmbed: () => this.scrollsEmbed,
    handToPinch: () => {
      this.pinchHandOvers += 1;
    },
    reportGlide: (active) => {
      this.glides.push(active);
    },
    onRenewed: (listener) => {
      this.renew = () => listener(true);
      return () => {};
    },
    now: () => Date.now(),
  });

  /** One step of the phone's fingers, taken as the debug session takes it. */
  async step(type: DesktopTouchEventType, places: readonly Place[]) {
    const sent = await this.dispatch(type, places);
    await sent.answered();
    await vi.advanceTimersByTimeAsync(0);
    return sent.taken;
  }

  /** A step up to its send. `answered` is what follows Chromium's answer. */
  async dispatch(type: DesktopTouchEventType, places: readonly Place[]) {
    const input: DesktopTouchInput = {
      type,
      touchPoints: places.map((place, index) => ({
        id: index + 1,
        x: place.x / ZOOMED.scale,
        y: place.y / ZOOMED.scale,
      })),
    };
    const owed = await this.drag.placeOwedBefore(input);
    if (owed !== null) this.send({ type: "touchMove", touchPoints: [owed] });
    const plan = this.plan(input);
    const taken = await this.drag.beforeTouchDispatch(
      input,
      plan,
      Date.now() / 1000,
    );
    const hasNoFinger =
      plan.previousContactCount === 0 && plan.nextContactCount === 0;
    if (!taken.suppressRawTouch && !hasNoFinger) this.send(taken.input);
    this.contacts = plan.nextContactCount;
    return {
      taken,
      answered: () =>
        this.drag.afterTouchDispatched(
          input,
          plan,
          Date.now() / 1000,
          this.guestScale,
          this.densityScale,
          1,
        ),
    };
  }

  start(y: number) {
    return this.step("touchStart", [at(y)]);
  }

  move(y: number) {
    return this.step("touchMove", [at(y)]);
  }

  lift() {
    return this.step("touchEnd", []);
  }

  /** The heights of the places the page was sent, in order. */
  heights(): number[] {
    return this.touches.flatMap((touch) =>
      touch.places.map((place) => place.y),
    );
  }

  sentTypes(): DesktopTouchEventType[] {
    return this.touches.map((touch) => touch.type);
  }

  /** Six moves of an upward finger at `speed` px/ms, then a lift. */
  async flick(speed: number, restMs: number): Promise<void> {
    await this.start(300);
    for (let move = 1; move <= 6; move += 1) {
      await vi.advanceTimersByTimeAsync(16);
      await this.move(300 - 16 * speed * move);
    }
    await vi.advanceTimersByTimeAsync(restMs);
    await this.lift();
  }

  private send(input: DesktopTouchInput): void {
    this.touches.push({
      type: input.type,
      places: input.touchPoints.map((point) => ({
        x: point.x * ZOOMED.scale,
        y: point.y * ZOOMED.scale,
      })),
    });
  }

  private plan(input: DesktopTouchInput): DesktopTouchPlan {
    const previous = this.contacts;
    const isLift = input.type === "touchEnd" || input.type === "touchCancel";
    const next =
      input.type === "touchMove" ? previous : input.touchPoints.length;
    const sessionId = this.sessionId;
    return {
      recipient:
        sessionId === undefined
          ? { kind: "top" }
          : { kind: "oopif", session: { sessionId, isLive: () => true } },
      sessionId,
      numbers: new Map(),
      pageScale: ZOOMED.scale,
      viewport: this.viewport,
      localPoints: null,
      under:
        previous === 0
          ? { backendNodeId: 1, frameId: this.frameIdOf(this.under) }
          : null,
      rootFrameId: this.rootFrameId,
      outerFrames: this.outerFrames,
      previousContactCount: previous,
      nextContactCount: isLift ? input.touchPoints.length : next,
      isPlain: false,
      isPaired: false,
      commit: () => {},
      rollback: () => {},
    };
  }

  /** The frame the node is in, as the debugger names it. */
  private frameIdOf(node: Node): string {
    const page = node.ownerDocument ?? document;
    const known = this.frameIds.get(page);
    if (known !== undefined) return known;
    return page === document ? (this.rootFrameId ?? "frame") : "nested-frame";
  }

  private inTurn<T>(
    sessionId: string | undefined,
    answer: () => Promise<T>,
  ): Promise<T> {
    if (this.frameMs === 0 || sessionId === undefined) return answer();
    this.frame ??= new Promise((resolve) => {
      setTimeout(() => {
        this.frame = null;
        resolve();
      }, this.frameMs);
    });
    return this.frame.then(answer);
  }

  private respond(
    method: string,
    params: Record<string, unknown>,
    sessionId: string | undefined,
  ): Promise<unknown> {
    this.methods.push(method);
    return this.inTurn(sessionId, () =>
      this.answerTo(method, params, sessionId),
    );
  }

  private answerTo(
    method: string,
    params: Record<string, unknown>,
    sessionId: string | undefined,
  ): Promise<unknown> {
    switch (method) {
      case "Page.addScriptToEvaluateOnNewDocument":
        return this.addScript(params);
      case "Page.createIsolatedWorld":
        if (this.silent.has("world")) return this.leaveOpen();
        return Promise.resolve({ executionContextId: 3 });
      case "DOM.resolveNode": {
        if (this.silent.has("resolve")) return this.leaveOpen();
        const id = Number(params["backendNodeId"]);
        const node = id === 1 ? this.under : this.owners.get(id);
        return Promise.resolve({
          object: { objectId: this.keep(node, sessionId) },
        });
      }
      case "Runtime.callFunctionOn":
        return this.judge(params, sessionId);
      case "DOM.describeNode":
        return this.describe(Number(params["backendNodeId"]));
      case "Runtime.releaseObjectGroup":
        for (const [id, kept] of this.objects)
          if (kept.sessionId === sessionId) this.objects.delete(id);
        return Promise.resolve({});
      case "Runtime.evaluate":
        return this.hearRefusal(params);
      case "Input.dispatchMouseEvent":
        this.wheel(params);
        return Promise.resolve({});
      default:
        return Promise.reject(new Error(`no answer for ${method}`));
    }
  }

  private addScript(params: Record<string, unknown>): Promise<unknown> {
    if (this.silent.has("script")) return this.leaveOpen();
    if (this.refusesScript)
      return Promise.reject(new Error("Session with given id not found"));
    if (this.world !== null)
      runInContext(String(params["source"]), this.world.context);
    return Promise.resolve({ identifier: "1" });
  }

  /** The question whether the page refused, which waits for its answer. */
  private hearRefusal(params: Record<string, unknown>): Promise<unknown> {
    this.refusalQuestions += 1;
    this.refusalAsked.resolve();
    const { world } = this;
    if (world !== null)
      return new Promise<unknown>((resolve) => {
        resolve(runInContext(String(params["expression"]), world.context));
      }).then((value) => ({ result: { value } }));
    if (this.silent.has("refusal")) return this.leaveOpen();
    return Promise.resolve({ result: { value: this.refusedAtMove } });
  }

  private leaveOpen(): Promise<unknown> {
    return new Promise((resolve) => {
      this.answer = resolve;
    });
  }

  private keep(value: unknown, sessionId: string | undefined): string {
    this.objectsMade += 1;
    const id = `object-${this.objectsMade}`;
    this.objects.set(id, { sessionId, value });
    return id;
  }

  private object(id: unknown): unknown {
    const kept = this.objects.get(String(id));
    if (kept === undefined) throw new Error(`No object ${String(id)}`);
    return kept.value;
  }

  /** Runs the page script that judges a drag, on the node it was asked of. */
  private judge(
    params: Record<string, unknown>,
    sessionId: string | undefined,
  ): Promise<unknown> {
    const node = this.object(params["objectId"]);
    this.asked.push(sessionId);
    if (this.silent.has("judge")) return this.leaveOpen();
    const source = `(${String(params["functionDeclaration"])})`;
    const run: unknown =
      this.world === null
        ? runInNewContext(source, {
            traycerZoomedDrag: {
              refused: this.refusedAtStart,
              awaitMove: () => {},
            },
          })
        : runInContext(source, this.world.context);
    if (typeof run !== "function") throw new Error("expected a function");
    const args = params["arguments"];
    if (!Array.isArray(args)) throw new Error("expected arguments");
    const values = args.map(
      (argument: { readonly value: unknown }) => argument.value,
    );
    const result: unknown = Reflect.apply(run, node, values);
    if (!Array.isArray(result)) throw new Error("expected a list");
    return Promise.resolve(
      judgementAnswer(result, (element) => this.nodeOf(element)),
    );
  }

  /** As Chromium does, tells of every shadow root of an element. */
  private nodeOf(element: object): object {
    if (!("shadowRoot" in element)) throw new Error("expected an element");
    const known = this.backendIds.get(element);
    const backendNodeId = known ?? 100 + this.backendIds.size;
    this.backendIds.set(element, backendNodeId);
    const hasRoot =
      element.shadowRoot !== null ||
      this.closedHosts.has(element) ||
      this.ownRootHosts.has(element);
    return { backendNodeId, shadowRoot: hasRoot ? { type: "node" } : null };
  }

  /** Of a root element it names the frame. */
  private describe(backendNodeId: number): Promise<unknown> {
    if (this.silent.has("describe")) return this.leaveOpen();
    if (this.describeFails)
      return Promise.reject(new Error("No node with given id found"));
    const element = [...this.backendIds].find(
      ([, id]) => id === backendNodeId,
    )?.[0];
    if (element === undefined) throw new Error("expected a serialized node");
    const frame = [...this.frameIds].find(
      ([page]) => page.documentElement === element,
    );
    return Promise.resolve({
      node: frame === undefined ? {} : { frameId: frame[1] },
    });
  }

  private wheel(params: Record<string, unknown>): void {
    // Adding 0 turns a -0 into 0.
    const wheel: Wheel = {
      x: Number(params["x"]),
      y: Number(params["y"]),
      deltaX: Number(params["deltaX"]) + 0,
      deltaY: Number(params["deltaY"]) + 0,
    };
    this.wheels.push(wheel);
    if (this.follows)
      this.scrolled = {
        x: this.scrolled.x + wheel.deltaX,
        y: this.scrolled.y + wheel.deltaY,
      };
  }
}

/** A `<div>` in `parent` with a 100px box over 500px of content. */
function scroller(parent: Element, style: string, scrolledTo: number): Element {
  const element = parent.appendChild(parent.ownerDocument.createElement("div"));
  element.setAttribute("style", style);
  sized(element, scrolledTo);
  return element;
}

function sized(element: Element, scrolledTo: number): void {
  Object.defineProperties(element, {
    clientHeight: { configurable: true, value: 100 },
    scrollHeight: { configurable: true, value: 500 },
    scrollTop: { configurable: true, value: scrolledTo },
    clientWidth: { configurable: true, value: 100 },
    scrollWidth: { configurable: true, value: 100 },
    scrollLeft: { configurable: true, value: 0 },
  });
}

function child(parent: Element): Element {
  return parent.appendChild(parent.ownerDocument.createElement("div"));
}

/** An embedded page in `parent`: its element there, and its document. */
function embed(parent: Element) {
  const frame = parent.appendChild(
    parent.ownerDocument.createElement("iframe"),
  );
  const view = frame.contentWindow;
  const page = frame.contentDocument;
  if (view === null || page === null) throw new Error("expected a frame page");
  return { frame, view, page };
}

/** A page of another process reads nothing of the page around it. */
function cutOff(view: Window): void {
  Object.defineProperty(view, "frameElement", { value: null });
}

/** Who the drag goes to when the finger on `under` has moved by `way`. */
async function ownerOfDrag(page: DragPage, way: Place): Promise<string> {
  await page.start(300);
  await page.step("touchMove", [{ x: 100 + way.x, y: 300 + way.y }]);
  return page.cancels.length + page.lifts.length === 0 ? "page" : "tab";
}

const UP = { x: 0, y: -25 };
const LEFT = { x: -25, y: 0 };
const LIST = "overflow-y: auto";
const CONTAINED = "overflow-y: auto; overscroll-behavior-y: contain";
/** A list scrolled to its bottom: no room for a finger that goes up. */
const AT_END = 400;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
  document.body.removeAttribute("style");
  document.documentElement.removeAttribute("style");
});

describe("a finger that drags a zoomed page", () => {
  it("moves it with wheels after one far move and a cancel, carrying the parts of a pixel", async () => {
    const page = new DragPage();
    await page.start(300);
    await page.move(290);
    await page.move(280);

    expect(page.touches).toEqual([
      { type: "touchStart", places: [at(300)] },
      { type: "touchMove", places: [at(290)] },
      { type: "touchMove", places: [at(268)] },
    ]);
    expect(page.cancels).toEqual([undefined]);

    for (const y of [273, 272, 271, 270]) await page.move(y);
    await page.lift();

    expect(page.touches).toHaveLength(3);
    // 15px of finger past where it was judged, at half size.
    expect(page.wheels.slice(0, 4)).toEqual(
      [3, 3, 1, 1].map((deltaY) => ({ x: 416, y: 616, deltaX: 0, deltaY })),
    );
  });

  it("scrolls once what the finger did while the cancel was unanswered", async () => {
    const page = new DragPage();
    const cancel = Promise.withResolvers<void>();
    page.cancelAnswer = cancel.promise;
    await page.start(300);
    const judged = await page.dispatch("touchMove", [at(280)]);
    const taking = judged.answered();
    await page.cancelAsked.promise;

    const held = await page.dispatch("touchMove", [at(250)]);
    await held.answered();
    cancel.resolve();
    await taking;
    const after = await page.dispatch("touchMove", [at(240)]);
    await after.answered();

    // 60px of finger less the first 15, at half size: 22.5 in whole pixels.
    const scrolled = page.wheels.reduce((sum, wheel) => sum + wheel.deltaY, 0);
    expect(scrolled).toBe(23);
  });

  it("scrolls all of the way, and sends the page no more, when the finger lifts while the cancel is unanswered", async () => {
    const page = new DragPage();
    const cancel = Promise.withResolvers<void>();
    page.cancelAnswer = cancel.promise;
    await page.start(300);
    const judged = await page.dispatch("touchMove", [at(280)]);
    const waited = page.move(250);
    await vi.advanceTimersByTimeAsync(0);
    const taking = judged.answered();
    await page.cancelAsked.promise;
    await vi.advanceTimersByTimeAsync(0);

    const lifted = page.lift();
    await vi.advanceTimersByTimeAsync(0);
    cancel.resolve();
    await Promise.all([taking, waited, lifted]);

    expect(page.heights()).toEqual([300, 268]);
    // 50px of finger less the first 15, at half size: 17.5 in whole pixels.
    const scrolled = page.wheels.reduce((sum, wheel) => sum + wheel.deltaY, 0);
    expect(scrolled).toBe(18);
  });

  it("stays raw over a list with room that way, and no place goes back", async () => {
    const page = new DragPage();
    page.under = child(scroller(document.body, LIST, 0));
    await page.start(300);
    for (const y of [280, 260, 240]) await page.move(y);
    await page.lift();

    expect(page.heights()).toEqual([300, 280, 260, 240]);
    expect(page.cancels).toEqual([]);
    expect(page.wheels).toEqual([]);
  });

  it.each([
    { list: "at its end", scrolledTo: AT_END, way: UP, owner: "tab" },
    {
      list: "in its middle, dragged sideways",
      scrolledTo: 200,
      way: LEFT,
      owner: "tab",
    },
    {
      list: "in its middle, dragged more up than sideways",
      scrolledTo: 200,
      way: { x: -15, y: -20 },
      owner: "page",
    },
  ])("gives a drag on a list $list to the $owner", async (row) => {
    const page = new DragPage();
    page.under = child(scroller(document.body, LIST, row.scrolledTo));

    await expect(ownerOfDrag(page, row.way)).resolves.toBe(row.owner);
  });

  it.each([
    {
      where: "a contained list at its end",
      owner: "page",
      under: () => child(scroller(document.body, CONTAINED, AT_END)),
    },
    {
      where: "a contained list at its end in an embedded page",
      owner: "page",
      under: () =>
        child(scroller(embed(document.body).page.body, CONTAINED, AT_END)),
    },
    {
      where: "a list at its end in an embedded page",
      owner: "tab",
      under: () =>
        child(scroller(embed(document.body).page.body, LIST, AT_END)),
    },
    {
      where: "a contained <body> that scrolls itself",
      owner: "page",
      under: () => {
        document.documentElement.setAttribute("style", "overflow-y: hidden");
        document.body.setAttribute("style", CONTAINED);
        sized(document.body, AT_END);
        return child(document.body);
      },
    },
    {
      where: "an embedded page with a contained <html>",
      owner: "page",
      under: () => {
        const inner = embed(document.body).page;
        inner.documentElement.setAttribute(
          "style",
          "overscroll-behavior-y: contain",
        );
        return child(inner.body);
      },
    },
    {
      where: "an element with touch-action none",
      owner: "page",
      under: () => child(scroller(document.body, "touch-action: none", 0)),
    },
  ])("gives a drag on $where to the $owner", async (row) => {
    const page = new DragPage();
    page.under = row.under();

    await expect(ownerOfDrag(page, UP)).resolves.toBe(row.owner);
  });

  it.each([
    { snap: "y mandatory", drag: "up", way: UP, owner: "page" },
    { snap: "y proximity", drag: "up", way: UP, owner: "page" },
    { snap: "both mandatory", drag: "up", way: UP, owner: "page" },
    { snap: "y mandatory", drag: "sideways", way: LEFT, owner: "tab" },
    { snap: "x mandatory", drag: "up", way: UP, owner: "tab" },
    { snap: "none", drag: "up", way: UP, owner: "tab" },
  ])(
    "gives a drag $drag on a page with scroll-snap-type $snap to the $owner",
    async (row) => {
      const page = new DragPage();
      document.documentElement.setAttribute(
        "style",
        `scroll-snap-type: ${row.snap}`,
      );

      await expect(ownerOfDrag(page, row.way)).resolves.toBe(row.owner);
    },
  );

  it("counts the snap points of the tab's own page only, not those of a list at its end", async () => {
    const page = new DragPage();
    page.under = child(
      scroller(document.body, `${LIST}; scroll-snap-type: y mandatory`, AT_END),
    );

    await expect(ownerOfDrag(page, UP)).resolves.toBe("tab");
  });

  it("sends nothing far to a page that refused the touch at its start", async () => {
    const page = new DragPage();
    page.refusedAtStart = true;
    await page.start(300);
    await page.move(280);
    await page.move(260);

    expect(page.heights()).toEqual([300, 280, 260]);
    expect(page.cancels).toEqual([]);
    expect(page.wheels).toEqual([]);
  });

  it("holds the moves of a page that refused the far move until the finger is that far", async () => {
    const page = new DragPage();
    page.refusedAtMove = true;
    await page.start(300);
    for (const y of [280, 275, 269]) await page.move(y);
    expect(page.heights()).toEqual([300, 268]);

    await page.move(267);
    await page.move(250);

    expect(page.heights()).toEqual([300, 268, 267, 250]);
    expect(page.cancels).toEqual([]);
    expect(page.wheels).toEqual([]);
  });

  it.each([
    {
      what: "lifts",
      then: (page: DragPage) => page.lift(),
      sent: ["touchStart", "touchMove", "touchMove", "touchEnd"],
      heights: [300, 268, 275],
    },
    {
      what: "is joined by a second finger",
      then: (page: DragPage) => page.step("touchStart", [at(275), at(400)]),
      sent: ["touchStart", "touchMove", "touchMove", "touchStart"],
      heights: [300, 268, 275, 275, 400],
    },
    {
      what: "turns back",
      then: (page: DragPage) => page.move(279),
      sent: ["touchStart", "touchMove", "touchMove"],
      heights: [300, 268, 279],
    },
  ])(
    "gives the page the finger's own place when a finger behind the far one $what",
    async (row) => {
      const page = new DragPage();
      page.refusedAtMove = true;
      await page.start(300);
      await page.move(280);
      await page.move(275);

      await row.then(page);

      expect(page.sentTypes()).toEqual(row.sent);
      expect(page.heights()).toEqual(row.heights);
    },
  );

  it("stays raw when the page does not say in 100 ms whose the drag is, whatever it says later", async () => {
    const page = new DragPage();
    page.silent.add("judge");
    await page.start(300);
    const moved = page.move(280);
    await vi.advanceTimersByTimeAsync(100);
    await moved;

    page.answer(plainJudgement("top"));
    await page.move(260);

    expect(page.heights()).toEqual([300, 280, 260]);
    expect(page.cancels).toEqual([]);
    expect(page.wheels).toEqual([]);
  });

  it("takes the drag when the page's world is answered after the landing went out", async () => {
    const page = new DragPage();
    const world = new FingerWorld();
    page.world = world;
    // An earlier finger leaves the page watching.
    await page.start(300);
    await page.lift();
    page.silent.add("world");
    await page.start(300);
    expect(page.sentTypes()).toEqual(["touchStart", "touchEnd", "touchStart"]);
    await world.hear("touchstart", false);

    page.answer({ executionContextId: 3 });
    const moved = page.move(280);
    await page.refusalAsked.promise;
    await world.hear("touchmove", false);
    await moved;

    expect(page.cancels).toEqual([undefined]);
  });

  it("stays raw, after 100 ms, when an embedded page silent for the landing is still silent", async () => {
    const page = new DragPage();
    const inner = embed(document.body);
    cutOff(inner.view);
    page.sessionId = "embed";
    page.rootFrameId = "embed-frame";
    page.frameIds.set(inner.page, "embed-frame");
    page.under = child(inner.page.body);
    page.owners.set(2, inner.frame);
    page.outerFrames = [
      { sessionId: undefined, ownerNodeId: 2, rootFrameId: null },
    ];
    page.silent.add("world");
    await page.start(300);

    const moved = page.move(280);
    await vi.advanceTimersByTimeAsync(99);
    expect(page.heights()).toEqual([300]);
    await vi.advanceTimersByTimeAsync(1);
    await moved;
    await page.move(260);

    expect(page.heights()).toEqual([300, 280, 260]);
    expect(page.cancels).toEqual([]);
    expect(page.wheels).toEqual([]);
  });

  it("asks the embedded page and takes the drag when it was silent for the landing and answers before the drag", async () => {
    const page = new DragPage();
    const world = new FingerWorld();
    page.world = world;
    const inner = embed(document.body);
    cutOff(inner.view);
    page.sessionId = "embed";
    page.rootFrameId = "embed-frame";
    page.frameIds.set(inner.page, "embed-frame");
    page.under = child(inner.page.body);
    page.owners.set(2, inner.frame);
    page.outerFrames = [
      { sessionId: undefined, ownerNodeId: 2, rootFrameId: null },
    ];
    await page.start(300);
    await page.lift();
    page.silent.add("world");
    await page.start(300);
    await world.hear("touchstart", false);

    page.silent.delete("world");
    page.answer({ executionContextId: 3 });
    await vi.advanceTimersByTimeAsync(16);
    const moved = page.move(280);
    await Promise.race([page.refusalAsked.promise, moved]);
    expect(page.asked).toEqual(["embed", undefined]);
    await world.hear("touchmove", false);
    await moved;

    expect(page.cancels).toEqual(["embed"]);
  });

  it("waits for an embedded page and takes the drag when it takes 50 ms to answer for the finger", async () => {
    const page = new DragPage();
    const world = new FingerWorld();
    page.world = world;
    page.sessionId = "embed";
    page.rootFrameId = "embed-frame";
    page.frameIds.set(document, "embed-frame");
    page.under = document.documentElement;
    page.silent.add("world");
    await page.start(300);
    await world.hear("touchstart", false);

    const moved = page.move(280);
    await vi.advanceTimersByTimeAsync(50);
    page.answer({ executionContextId: 3 });
    await Promise.race([page.refusalAsked.promise, moved]);
    expect(page.asked).toEqual(["embed"]);
    await world.hear("touchmove", false);
    await moved;

    expect(page.cancels).toEqual(["embed"]);
  });

  it("sends the landing after 100 ms without the page's word that it watches, and the drag stays raw", async () => {
    const page = new DragPage();
    page.world = new FingerWorld();
    page.silent.add("script");
    const pressed = page.start(300);
    await vi.advanceTimersByTimeAsync(99);
    expect(page.sentTypes()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(page.sentTypes()).toEqual(["touchStart"]);
    await pressed;
    await page.move(280);
    await page.move(260);

    expect(page.heights()).toEqual([300, 280, 260]);
    expect(page.cancels).toEqual([]);
    expect(page.wheels).toEqual([]);
  });

  it.each([
    { px: 11, heldMs: 399, asked: [] },
    { px: 11, heldMs: 400, asked: [undefined] },
    { px: 9, heldMs: 450, asked: [] },
  ])(
    "judges a finger $px px from its start, $heldMs ms after its landing, by asking $asked.length pages",
    async ({ px, heldMs, asked }) => {
      const page = new DragPage();
      await page.start(300);
      await vi.advanceTimersByTimeAsync(heldMs);
      await page.move(300 - px);

      expect(page.asked).toEqual(asked);
    },
  );

  it("takes the drag of a finger held for a long press before it moves", async () => {
    const page = new DragPage();
    await page.start(300);
    await vi.advanceTimersByTimeAsync(LONG_PRESS_DELAY_MS);
    await page.move(280);
    await page.move(270);

    expect(page.cancels).toEqual([undefined]);
    expect(page.wheels.map((wheel) => wheel.deltaY)).toEqual([3, 5]);
  });

  it("turns no wheel the other way for a slow finger whose drag is taken 11 px from its start", async () => {
    const page = new DragPage();
    await page.start(300);
    await vi.advanceTimersByTimeAsync(400);
    await page.move(289);

    expect(page.cancels).toEqual([undefined]);
    expect(page.wheels).toEqual([]);

    await page.move(279);
    expect(page.wheels).toEqual([{ x: 416, y: 616, deltaX: 0, deltaY: 5 }]);
  });

  it("asks the page nothing over an embed that surely scrolls, and never has the finger", async () => {
    const page = new DragPage();
    page.scrollsEmbed = true;

    await page.start(300);
    expect(page.drag.hasFinger()).toBe(false);
    for (const y of [280, 260]) {
      await page.move(y);
      expect(page.drag.hasFinger()).toBe(false);
    }

    expect(page.asked).toEqual([]);
    expect(page.heights()).toEqual([300, 280, 260]);
    expect(page.cancels).toEqual([]);
    expect(page.wheels).toEqual([]);
  });

  it("has the finger once it asked the page about its drag", async () => {
    const page = new DragPage();
    await page.start(300);
    expect(page.drag.hasFinger()).toBe(false);

    await page.move(280);

    expect(page.asked).toEqual([undefined]);
    expect(page.drag.hasFinger()).toBe(true);
  });

  it("leaves the page the finger when it does not say in 1 s whether it refused, whatever it says later", async () => {
    const page = new DragPage();
    page.silent.add("refusal");
    await page.start(300);
    const moved = page.move(280);
    await vi.advanceTimersByTimeAsync(1_000);
    await moved;

    page.answer({ result: { value: false } });
    await page.move(275);
    await page.move(265);

    expect(page.heights()).toEqual([300, 268, 265]);
    expect(page.cancels).toEqual([]);
    expect(page.wheels).toEqual([]);
  });

  it("cancels, rather than lifts, a finger behind the far place when the page answered too late", async () => {
    const page = new DragPage();
    page.silent.add("refusal");
    await page.start(300);
    const moved = page.move(280);
    await vi.advanceTimersByTimeAsync(1_000);
    await moved;

    await page.move(275);
    await page.lift();

    expect(page.sentTypes()).toEqual([
      "touchStart",
      "touchMove",
      "touchMove",
      "touchCancel",
    ]);
    expect(page.heights()).toEqual([300, 268, 275]);
  });

  it("takes the drag when the page says after 900 ms that it doesn't refuse, with all the finger went meanwhile", async () => {
    const page = new DragPage();
    page.silent.add("refusal");
    await page.start(300);
    const moves = [280, 270, 260, 250].map((y) => page.move(y));
    await vi.advanceTimersByTimeAsync(900);
    page.answer({ result: { value: false } });
    await Promise.all(moves);

    expect(page.cancels).toEqual([undefined]);
    // 50px of finger less the first 15, at half size: 17.5 in whole pixels.
    const scrolled = page.wheels.reduce((sum, wheel) => sum + wheel.deltaY, 0);
    expect(scrolled).toBe(18);
  });

  it("sends the moves that waited for the first question after the judged one, in the order they came", async () => {
    const page = new DragPage();
    page.silent.add("judge");
    await page.start(300);
    const moves = [280, 270, 260, 250, 240].map((y) => page.move(y));
    await vi.advanceTimersByTimeAsync(100);
    await Promise.all(moves);

    expect(page.heights()).toEqual([300, 280, 270, 260, 250, 240]);
  });

  it.each<{
    what: string;
    type: DesktopTouchEventType;
    places: Place[];
    heights: number[];
  }>([
    {
      what: "a move",
      type: "touchMove",
      places: [at(250)],
      heights: [300, 268, 250],
    },
    { what: "a lift", type: "touchEnd", places: [], heights: [300, 268] },
  ])("ends the wait of $what at once when a navigation starts", async (row) => {
    const page = new DragPage();
    page.silent.add("refusal");
    await page.start(300);
    const moved = page.move(280);
    await vi.advanceTimersByTimeAsync(0);
    const waited = page.dispatch(row.type, row.places);
    await vi.advanceTimersByTimeAsync(0);
    expect(page.heights()).toEqual([300, 268]);

    page.drag.navigationStarted();
    await Promise.all([moved, waited]);

    expect(page.sentTypes()).toEqual(["touchStart", "touchMove", row.type]);
    expect(page.heights()).toEqual(row.heights);
  });

  it("sends the moves and the lift that waited out the 1 s after the judged step, in the order they came", async () => {
    const page = new DragPage();
    page.silent.add("refusal");
    await page.start(300);
    const judged = page.move(280);
    await vi.advanceTimersByTimeAsync(0);
    const waited = [260, 250, 240, 230].map((y) => page.move(y));
    await vi.advanceTimersByTimeAsync(0);
    const lifted = page.lift();
    await vi.advanceTimersByTimeAsync(999);
    expect(page.heights()).toEqual([300, 268]);
    await vi.advanceTimersByTimeAsync(1);
    await Promise.all([judged, ...waited, lifted]);

    expect(page.heights()).toEqual([300, 268, 260, 250, 240, 230]);
    expect(page.sentTypes()).toEqual([
      "touchStart",
      "touchMove",
      "touchMove",
      "touchMove",
      "touchMove",
      "touchMove",
      "touchEnd",
    ]);
  });

  it("ends the wait after 1 s when the move ahead is never answered", async () => {
    const page = new DragPage();
    await page.start(300);
    await page.dispatch("touchMove", [at(280)]);
    const waited = page.dispatch("touchMove", [at(250)]);
    await vi.advanceTimersByTimeAsync(999);
    expect(page.heights()).toEqual([300, 268]);
    await vi.advanceTimersByTimeAsync(1);
    await waited;

    expect(page.heights()).toEqual([300, 268, 250]);
  });

  it("holds a second finger that lands during the judging, and sends the first one's own place before it", async () => {
    const page = new DragPage();
    page.silent.add("refusal");
    await page.start(300);
    const moved = page.move(280);
    await vi.advanceTimersByTimeAsync(0);
    const joined = page.step("touchStart", [at(280), at(400)]);
    await vi.advanceTimersByTimeAsync(999);
    expect(page.heights()).toEqual([300, 268]);
    await vi.advanceTimersByTimeAsync(1);
    await Promise.all([moved, joined]);

    expect(page.sentTypes()).toEqual([
      "touchStart",
      "touchMove",
      "touchMove",
      "touchStart",
    ]);
    expect(page.heights()).toEqual([300, 268, 280, 280, 400]);
  });

  it.each([
    {
      when: "the page is not zoomed",
      prepare: (page: DragPage) => {
        page.viewport = { ...ZOOMED, layoutWidth: 200, layoutHeight: 300 };
      },
    },
    {
      when: "the window does not shrink the box",
      prepare: (page: DragPage) => {
        page.guestScale = 1;
      },
    },
  ])("stays raw when $when", async (row) => {
    const page = new DragPage();
    row.prepare(page);
    await page.start(300);
    await page.move(280);
    await page.move(260);

    expect(page.heights()).toEqual([300, 280, 260]);
    expect(page.asked).toEqual([]);
    expect(page.cancels).toEqual([]);
    expect(page.wheels).toEqual([]);
  });

  it("takes the drag when the window shrinks a denser box to the phone's own size", async () => {
    const page = new DragPage();
    page.guestScale = 0.4;
    page.densityScale = 2.5;
    await page.start(300);
    await page.move(280);

    // Chromium's slop plus 2, at full size.
    expect(page.heights()).toEqual([300, 283]);
    expect(page.cancels).toEqual([undefined]);
  });

  it("turns the wheels for a quarter where the window draws the page smaller than that", async () => {
    const page = new DragPage();
    page.guestScale = 0.2;
    page.densityScale = 2.5;
    await page.start(300);
    await page.move(280);
    page.wheels.length = 0;

    await page.move(120);

    expect(page.wheels.map((wheel) => wheel.deltaY)).toEqual([40]);
  });

  /** A finger three embedded pages deep, each of another process. */
  function threeDeep(page: DragPage, middleStyle: string): void {
    const first = embed(document.body);
    const second = embed(scroller(first.page.body, middleStyle, 0));
    cutOff(first.view);
    cutOff(second.view);
    page.sessionId = "second";
    page.rootFrameId = "second-frame";
    page.frameIds.set(first.page, "first-frame");
    page.frameIds.set(second.page, "second-frame");
    page.under = child(second.page.body);
    page.owners.set(2, second.frame);
    page.owners.set(3, first.frame);
    page.outerFrames = [
      { sessionId: "first", ownerNodeId: 2, rootFrameId: "first-frame" },
      { sessionId: undefined, ownerNodeId: 3, rootFrameId: null },
    ];
  }

  it.each([
    {
      around: "nothing around it scrolls",
      middleStyle: "",
      owner: "tab",
      asked: ["second", "first", undefined],
    },
    {
      around: "the page around it scrolls its element",
      middleStyle: LIST,
      owner: "page",
      asked: ["second", "first", undefined],
    },
  ])(
    "gives a drag in an embedded page of another process to the $owner when $around",
    async (row) => {
      const page = new DragPage();
      threeDeep(page, row.middleStyle);

      await expect(ownerOfDrag(page, UP)).resolves.toBe(row.owner);
      expect(page.asked).toEqual(row.asked);
    },
  );
});

/** Up to the question whether the page refused, which no move has answered. */
async function judgeWithRealScripts(
  page: DragPage,
  earlier: (world: FingerWorld) => Promise<void>,
) {
  const world = new FingerWorld();
  page.world = world;
  await page.start(300);
  await world.hear("touchstart", false);
  await earlier(world);
  const judged = page.move(280);
  await page.refusalAsked.promise;
  return { world, judged };
}

async function hearNothing(): Promise<void> {}

describe("a move the page hears after Chromium answered for it", () => {
  it("leaves the finger with a page that refuses it then", async () => {
    const page = new DragPage();
    const { world, judged } = await judgeWithRealScripts(page, hearNothing);
    await vi.advanceTimersByTimeAsync(50);
    await world.hear("touchmove", true);
    await judged;
    await page.move(267);
    await page.move(250);

    expect(page.heights()).toEqual([300, 268, 267, 250]);
    expect(page.cancels).toEqual([]);
    expect(page.wheels).toEqual([]);
  });

  it("takes the drag only once a page that doesn't refuse has heard it", async () => {
    const page = new DragPage();
    const { world, judged } = await judgeWithRealScripts(page, hearNothing);
    await vi.advanceTimersByTimeAsync(99);
    expect(page.cancels).toEqual([]);

    await world.hear("touchmove", false);
    await judged;
    await page.move(270);

    expect(page.cancels).toEqual([undefined]);
    expect(page.wheels.map((wheel) => wheel.deltaY)).toEqual([3, 5]);
  });

  it("leaves the finger with a page that has not heard it in 1 s", async () => {
    const page = new DragPage();
    const { judged } = await judgeWithRealScripts(page, hearNothing);
    await vi.advanceTimersByTimeAsync(1_000);
    await judged;
    await page.move(250);

    expect(page.heights()).toEqual([300, 268, 250]);
    expect(page.cancels).toEqual([]);
    expect(page.wheels).toEqual([]);
  });

  it("leaves the finger with a page that did not hear it land", async () => {
    const page = new DragPage();
    page.world = new FingerWorld();
    await page.start(300);
    const moved = page.move(280);
    await vi.advanceTimersByTimeAsync(1_000);
    await moved;

    expect(page.heights()).toEqual([300, 280]);
    expect(page.cancels).toEqual([]);
  });

  it("is not answered for by a move heard before the drag was judged", async () => {
    const page = new DragPage();
    const { world, judged } = await judgeWithRealScripts(
      page,
      async (world) => {
        await page.move(290);
        await world.hear("touchmove", false);
      },
    );
    await vi.advanceTimersByTimeAsync(99);
    expect(page.cancels).toEqual([]);

    await world.hear("touchmove", false);
    await judged;

    expect(page.cancels).toEqual([undefined]);
  });
});

describe("a step still unanswered when the drag is judged", () => {
  it("does not take the drag when its answer comes", async () => {
    const page = new DragPage();
    await page.start(300);
    const earlier = await page.dispatch("touchMove", [at(290)]);
    const judged = await page.dispatch("touchMove", [at(280)]);

    await earlier.answered();
    expect(page.cancels).toEqual([]);

    await judged.answered();
    await page.move(270);

    expect(page.cancels).toEqual([undefined]);
    // As far as without the overlap.
    expect(page.wheels.map((wheel) => wheel.deltaY)).toEqual([3, 5]);
  });
});

describe("what may want the drag", () => {
  const DOWN = { x: 0, y: 25 };
  const RIGHT = { x: 25, y: 0 };

  /** An element under the finger, in a box with `style` that can't scroll. */
  function within(style: string): Element {
    const box = child(document.body);
    box.setAttribute("style", style);
    return child(box);
  }

  /** A box with 400px more than it shows, sideways only. */
  function sideways(style: string): Element {
    const box = child(document.body);
    box.setAttribute("style", `overflow-x: auto; ${style}`);
    Object.defineProperties(box, {
      clientHeight: { value: 100 },
      scrollHeight: { value: 100 },
      scrollTop: { value: 0 },
      clientWidth: { value: 100 },
      scrollWidth: { value: 500 },
      scrollLeft: { value: 0 },
    });
    return box;
  }

  /** The thumb of a slider, in the box that Chromium lets pan across it only. */
  function sliderThumb(pans: string): Element {
    const input = document.createElement("input");
    input.type = "range";
    // One with a thumb larger than its track reads as if it had room to scroll.
    sized(input, 0);
    const box = child(document.body.appendChild(input));
    box.setAttribute("style", `touch-action: ${pans}`);
    return child(box);
  }

  /** `host` shows its children in a slot of its own shadow root. */
  function slotting(host: Element, mode: ShadowRootMode): void {
    host
      .attachShadow({ mode })
      .appendChild(host.ownerDocument.createElement("slot"));
  }

  /** Text under the finger, slotted into a shadow root. */
  function slottedText(page: DragPage, mode: ShadowRootMode): void {
    const host = child(document.body);
    slotting(host, mode);
    if (mode === "closed") page.closedHosts.add(host);
    page.under = host.appendChild(document.createTextNode("words"));
  }

  /** The finger on a page of another process, whose frame is in `parent`. */
  function otherProcess(page: DragPage, parent: Element) {
    const inner = embed(parent);
    cutOff(inner.view);
    page.sessionId = "embed";
    page.rootFrameId = "embed-frame";
    page.frameIds.set(inner.page, "embed-frame");
    page.under = child(inner.page.body);
    page.owners.set(2, inner.frame);
    page.outerFrames = [
      { sessionId: undefined, ownerNodeId: 2, rootFrameId: null },
    ];
    return inner;
  }

  it.each([
    {
      what: "a turned box",
      way: UP,
      arrange: (page: DragPage) => {
        page.under = within("transform: matrix(0, 1, -1, 0, 0, 0)");
      },
    },
    {
      what: "a box with `rotate`",
      way: UP,
      arrange: (page: DragPage) => {
        page.under = within("rotate: 90deg");
      },
    },
    {
      what: "a box with a negative `scale`",
      way: UP,
      arrange: (page: DragPage) => {
        page.under = within("scale: -1 1");
      },
    },
    {
      what: "a box on an `offset-path`",
      way: UP,
      arrange: (page: DragPage) => {
        page.under = within('offset-path: path("M0 0 L1 1")');
      },
    },
    {
      what: "a box turned by a `matrix3d`",
      way: UP,
      arrange: (page: DragPage) => {
        page.under = within(
          "transform: matrix3d(0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)",
        );
      },
    },
    {
      what: "a turned frame of the same process",
      way: UP,
      arrange: (page: DragPage) => {
        const inner = embed(document.body);
        inner.frame.setAttribute(
          "style",
          "transform: matrix(-1, 0, 0, -1, 0, 0)",
        );
        page.under = child(inner.page.body);
      },
    },
    {
      what: "a turned frame of another process",
      way: UP,
      arrange: (page: DragPage) => {
        otherProcess(page, document.body).frame.setAttribute(
          "style",
          "transform: matrix(-1, 0, 0, -1, 0, 0)",
        );
      },
    },
    {
      what: "text slotted into a closed root",
      way: UP,
      arrange: (page: DragPage) => slottedText(page, "closed"),
    },
    {
      what: "a frame of another process slotted into a closed root",
      way: UP,
      arrange: (page: DragPage) => {
        const host = child(document.body);
        slotting(host, "closed");
        page.closedHosts.add(host);
        otherProcess(page, host);
      },
    },
    {
      what: "a way the debugger fails to describe",
      way: UP,
      arrange: (page: DragPage) => {
        const nested = embed(otherProcess(page, document.body).page.body);
        page.under = child(nested.page.body);
        page.describeFails = true;
      },
    },
    {
      what: "an `rtl` list that reads 0, sideways",
      way: RIGHT,
      arrange: (page: DragPage) => {
        page.under = sideways("direction: rtl");
      },
    },
    {
      what: "a `column-reverse` list that reads 0",
      way: DOWN,
      arrange: (page: DragPage) => {
        page.under = scroller(
          document.body,
          `${LIST}; flex-direction: column-reverse`,
          0,
        );
      },
    },
    {
      what: "a list with `align-content: end` that reads 0",
      way: DOWN,
      arrange: (page: DragPage) => {
        page.under = scroller(document.body, `${LIST}; align-content: end`, 0);
      },
    },
    {
      what: "an `<embed>`",
      way: UP,
      arrange: (page: DragPage) => {
        page.under = document.body.appendChild(document.createElement("embed"));
      },
    },
    {
      what: "a slider, along its track",
      way: RIGHT,
      arrange: (page: DragPage) => {
        page.under = sliderThumb("pan-y");
      },
    },
    {
      what: "an upright slider, along its track",
      way: UP,
      arrange: (page: DragPage) => {
        page.under = sliderThumb("pan-x");
      },
    },
    {
      what: "a list with room sideways only, under a finger that goes nearly as far sideways as up",
      way: { x: -25, y: -30 },
      arrange: (page: DragPage) => {
        page.under = sideways("");
      },
    },
    {
      what: "a list with room sideways that its own `touch-action: pan-y` locks, under the same finger",
      way: { x: -25, y: -30 },
      arrange: (page: DragPage) => {
        page.under = sideways("touch-action: pan-y");
      },
    },
    {
      what: "a box with `touch-action: pan-y`, under a finger that goes farther sideways than up",
      way: { x: -30, y: -20 },
      arrange: (page: DragPage) => {
        page.under = within("touch-action: pan-y");
      },
    },
    {
      // A script of `sub.b.test` in a page of `b.test` sees no frame around it.
      what: "a page whose walk ends short of its session's frame",
      way: UP,
      arrange: (page: DragPage) => {
        const inner = otherProcess(page, document.body);
        page.frameIds.set(inner.page, "sub-frame");
      },
    },
    {
      what: "an outer page whose walk ends short of its session's frame",
      way: UP,
      arrange: (page: DragPage) => {
        const middle = embed(document.body);
        const inner = otherProcess(page, middle.page.body);
        cutOff(middle.view);
        page.frameIds.set(middle.page, "sub-frame");
        page.owners.set(3, middle.frame);
        page.outerFrames = [
          {
            sessionId: "middle",
            ownerNodeId: 2,
            rootFrameId: "middle-frame",
          },
          { sessionId: undefined, ownerNodeId: 3, rootFrameId: null },
        ];
        page.owners.set(2, inner.frame);
      },
    },
  ])("leaves Chromium a drag on $what", async (row) => {
    const page = new DragPage();
    row.arrange(page);

    await expect(ownerOfDrag(page, row.way)).resolves.toBe("page");
  });

  it.each([
    {
      what: "plain text",
      way: UP,
      arrange: (page: DragPage) => {
        page.under = child(document.body).appendChild(
          document.createTextNode("words"),
        );
      },
    },
    {
      what: "a box moved by `translate` and `translateZ(0)`",
      way: UP,
      arrange: (page: DragPage) => {
        page.under = within(
          "translate: 10px; transform: matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 0, 0, 1)",
        );
      },
    },
    {
      what: "a box enlarged by `scale(1.2)`",
      way: UP,
      arrange: (page: DragPage) => {
        page.under = within("transform: matrix(1.2, 0, 0, 1.2, 0, 0)");
      },
    },
    {
      what: "a list at its top, dragged down",
      way: DOWN,
      arrange: (page: DragPage) => {
        page.under = scroller(document.body, LIST, 0);
      },
    },
    {
      what: "a slider, across its track",
      way: UP,
      arrange: (page: DragPage) => {
        page.under = sliderThumb("pan-y");
      },
    },
    {
      what: "an upright slider, across its track",
      way: RIGHT,
      arrange: (page: DragPage) => {
        page.under = sliderThumb("pan-x");
      },
    },
    {
      what: "text slotted into an open root",
      way: UP,
      arrange: (page: DragPage) => slottedText(page, "open"),
    },
    {
      what: "a frame of another process that can't scroll",
      way: UP,
      arrange: (page: DragPage) => {
        otherProcess(page, document.body);
      },
    },
    {
      what: "a list with room sideways only, under a finger that goes much farther up than sideways",
      way: { x: -20, y: -30 },
      arrange: (page: DragPage) => {
        page.under = sideways("");
      },
    },
    {
      what: "a scrolling box in one with `touch-action: pan-x`",
      way: UP,
      arrange: (page: DragPage) => {
        const box = within("touch-action: pan-x");
        box.setAttribute("style", "overflow-x: auto; overflow-y: auto");
        page.under = child(box);
      },
    },
    {
      what: "the root element of a page of another process",
      way: UP,
      arrange: (page: DragPage) => {
        page.under = otherProcess(page, document.body).page.documentElement;
      },
    },
  ])("gives the tab a drag on $what", async (row) => {
    const page = new DragPage();
    row.arrange(page);

    await expect(ownerOfDrag(page, row.way)).resolves.toBe("tab");
  });

  it.each([
    { content: "overflow-y: visible", owner: "tab" },
    { content: "overflow-y: auto", owner: "page" },
  ])(
    "gives a drag on text in an open <details> with $content in its content to the $owner",
    async (row) => {
      const page = new DragPage();
      const details = document.body.appendChild(
        document.createElement("details"),
      );
      details.open = true;
      page.under = details.appendChild(document.createTextNode("words"));
      // jsdom has no pseudo-elements: another element's style stands in.
      const stand = child(document.body);
      stand.setAttribute("style", row.content);
      const view = document.defaultView;
      if (view === null) throw new Error("expected a window");
      const read = view.getComputedStyle.bind(view);
      const stub = vi
        .spyOn(view, "getComputedStyle")
        .mockImplementation((element, pseudo) =>
          read(pseudo === "::details-content" ? stand : element),
        );

      await expect(ownerOfDrag(page, UP)).resolves.toBe(row.owner);
      stub.mockRestore();
    },
  );

  /** Something under the finger in a box that lets it pan upright only. */
  const inLocked = (arrange: (box: Element) => Element) =>
    arrange(within("touch-action: pan-y"));

  it.each([
    {
      on: "a box with `touch-action: pan-y`",
      x: -20,
      y: -30,
      moved: ["y"],
      arrange: () => within("touch-action: pan-y"),
    },
    {
      on: "a box with `touch-action: pan-x`",
      x: -30,
      y: -20,
      moved: ["x"],
      arrange: () => within("touch-action: pan-x"),
    },
    {
      on: "plain text",
      x: -20,
      y: -30,
      moved: ["x", "y"],
      arrange: () => within(""),
    },
    {
      on: "a box that refuses one of the two ways sideways",
      x: -20,
      y: -30,
      moved: ["x", "y"],
      arrange: () => within("touch-action: pan-y pan-left"),
    },
    {
      on: "two boxes that refuse one way sideways each",
      x: -20,
      y: -30,
      moved: ["y"],
      arrange: () => {
        const box = within("touch-action: pan-y pan-left");
        box.setAttribute("style", "touch-action: pan-y pan-right");
        return child(box);
      },
    },
    {
      on: "a box that hides what is too much, in one with `touch-action: pan-y`",
      x: -20,
      y: -30,
      moved: ["y"],
      arrange: () =>
        inLocked((box) => {
          box.setAttribute("style", "overflow-x: hidden; overflow-y: hidden");
          return child(box);
        }),
    },
    {
      on: "a scrolling box in one with `touch-action: pan-y`",
      x: -20,
      y: -30,
      moved: ["x", "y"],
      arrange: () =>
        inLocked((box) => {
          box.setAttribute("style", "overflow-x: auto; overflow-y: auto");
          return child(box);
        }),
    },
    {
      on: "a frame whose page hides what is too much, in a box with `touch-action: pan-y`",
      x: -20,
      y: -30,
      moved: ["x", "y"],
      arrange: () =>
        inLocked((box) => {
          const { body, documentElement } = embed(box).page;
          documentElement.setAttribute(
            "style",
            "overflow-x: hidden; overflow-y: hidden",
          );
          return child(body);
        }),
    },
    {
      on: "a frame of another process in a box with `touch-action: pan-y`",
      x: -20,
      y: -30,
      moved: ["x", "y"],
      arrange: (page: DragPage) =>
        inLocked((box) => child(otherProcess(page, box).page.body)),
    },
  ])(
    "moves the page along $moved only under a slanted finger on $on, and glides so too",
    async ({ arrange, x, y, moved }) => {
      const page = new DragPage();
      page.under = arrange(page);
      const wheeled = () => ({
        x: page.wheels.some((wheel) => wheel.deltaX !== 0),
        y: page.wheels.some((wheel) => wheel.deltaY !== 0),
      });
      const expected = { x: moved.includes("x"), y: moved.includes("y") };

      await page.start(300);
      for (const step of [1, 2, 3]) {
        await vi.advanceTimersByTimeAsync(16);
        await page.step("touchMove", [
          { x: 100 + x * step, y: 300 + y * step },
        ]);
      }
      expect(wheeled()).toEqual(expected);

      page.wheels.length = 0;
      await page.lift();
      await vi.advanceTimersByTimeAsync(100);
      expect(wheeled()).toEqual(expected);
    },
  );

  it("does not glide along the way a `touch-action` locks, so the next tap is a tap", async () => {
    const page = new DragPage();
    page.under = within("touch-action: pan-y");
    await page.start(300);
    for (const place of [
      { x: 80, y: 270 },
      { x: 60, y: 240 },
    ]) {
      await vi.advanceTimersByTimeAsync(16);
      await page.step("touchMove", [place]);
    }
    expect(page.wheels).not.toEqual([]);
    // After a rest the finger's speed is that of what follows only.
    await vi.advanceTimersByTimeAsync(60);
    for (const x of [30, 0]) {
      await page.step("touchMove", [{ x, y: 240 }]);
      await vi.advanceTimersByTimeAsync(16);
    }
    await page.lift();

    await page.start(200);
    const lift = await page.lift();

    expect(page.glides).toEqual([]);
    expect(lift.stoppedGlide).toBe(false);
    expect(page.sentTypes().at(-1)).toBe("touchEnd");
  });

  it.each([
    {
      on: "a slider",
      ending: "a lift after a rest",
      under: () => sliderThumb("pan-y"),
      cancels: [],
      lifts: [{ sessionId: undefined, inMs: 81 }],
    },
    {
      on: "a box",
      ending: "a cancel",
      under: () => within(""),
      cancels: [undefined],
      lifts: [],
    },
  ])("ends a drag taken on $on with $ending", async (row) => {
    const page = new DragPage();
    page.under = row.under();

    await ownerOfDrag(page, UP);
    await page.move(260);

    expect(page.cancels).toEqual(row.cancels);
    expect(page.lifts).toEqual(row.lifts);
    expect(page.wheels).not.toEqual([]);
  });

  it("lifts, after a rest, a finger behind the far place on a slider that answered too late", async () => {
    const page = new DragPage();
    page.under = sliderThumb("pan-y");
    page.silent.add("refusal");
    await page.start(300);
    const moved = page.move(280);
    await vi.advanceTimersByTimeAsync(1_000);
    await moved;
    await page.lift();

    expect(page.heights()).toEqual([300, 268, 280]);
    expect(page.lifts).toEqual([{ sessionId: undefined, inMs: 81 }]);
    expect(page.sentTypes()).not.toContain("touchEnd");
  });

  it("judges the way as it is when the drag is judged, not as it was at the press", async () => {
    const page = new DragPage();
    const under = child(document.body);
    page.under = under;
    await page.start(300);
    scroller(document.body, CONTAINED, AT_END).appendChild(under);

    await page.move(275);

    expect(page.heights()).toEqual([300, 275]);
    expect(page.cancels).toEqual([]);
  });

  it("sends the press while the way is still looked up, and leaves the drag after 100 ms", async () => {
    const page = new DragPage();
    page.silent.add("resolve");

    const pressed = page.start(300);
    await vi.advanceTimersByTimeAsync(0);
    expect(page.sentTypes()).toEqual(["touchStart"]);
    await pressed;
    const moved = page.move(280);
    await vi.advanceTimersByTimeAsync(100);
    await moved;

    expect(page.heights()).toEqual([300, 280]);
    expect(page.cancels).toEqual([]);
    expect(page.methods).toContain("DOM.resolveNode");
  });
});

describe("the line a drag began along", () => {
  interface Steps {
    readonly count: number;
    readonly x: number;
    readonly y: number;
  }
  const SLANTED_UP = { x: 4, y: -8 };

  /** What the wheels turned in all, in the page's pixels. */
  function turned(page: DragPage): Place {
    return page.wheels.reduce(
      (sum, wheel) => ({ x: sum.x + wheel.deltaX, y: sum.y + wheel.deltaY }),
      { x: 0, y: 0 },
    );
  }

  /** A finger that lands and then goes on by `path`, a step each 16 ms. */
  async function follow(page: DragPage, path: readonly Steps[]): Promise<void> {
    let place = at(300);
    await page.step("touchStart", [place]);
    for (const { count, x, y } of path)
      for (let step = 0; step < count; step += 1) {
        place = { x: place.x + x, y: place.y + y };
        await vi.advanceTimersByTimeAsync(16);
        await page.step("touchMove", [place]);
      }
  }

  function panningUpright(): Element {
    const box = child(document.body);
    box.setAttribute("style", "touch-action: pan-y");
    return box;
  }

  // The page moves by half of the finger's way, less the first 15 px of it.
  it.each([
    {
      name: "keeps the page off the way across under a finger that goes up at an angle",
      path: [{ count: 10, ...SLANTED_UP }],
      under: () => child(document.body),
      expected: { x: 0, y: 33 },
    },
    {
      name: "keeps the page off the way up under a finger that goes across at an angle",
      path: [{ count: 10, x: -8, y: 4 }],
      under: () => child(document.body),
      expected: { x: 33, y: 0 },
    },
    {
      name: "follows a finger that goes nearly as far across as up",
      path: [{ count: 6, x: -6, y: -7 }],
      under: () => child(document.body),
      expected: { x: 13, y: 15 },
    },
    {
      name: "keeps the page off the way across of a first short step, too",
      path: [
        { count: 1, x: -6, y: -5 },
        { count: 1, x: -6, y: -40 },
      ],
      under: () => child(document.body),
      expected: { x: 0, y: 15 },
    },
    {
      name: "follows a finger whose first step goes far both ways",
      path: [
        { count: 1, x: -20, y: -40 },
        { count: 1, x: -10, y: -20 },
      ],
      under: () => child(document.body),
      expected: { x: 12, y: 23 },
    },
    {
      // 80 px across, the first 16 of them before it is off the line.
      name: "frees the page once the finger leaves the line, and gives back nothing of before",
      path: [
        { count: 5, ...SLANTED_UP },
        { count: 10, x: -8, y: 0 },
      ],
      under: () => child(document.body),
      expected: { x: 32, y: 13 },
    },
    {
      name: "counts the finger's first steps, before it is a drag, as part of the way",
      path: [
        { count: 2, x: -4, y: -6 },
        { count: 6, x: -7, y: 0 },
      ],
      under: () => child(document.body),
      expected: { x: 14, y: 1 },
    },
    {
      name: "stays free when the finger goes on along the line it left",
      path: [
        { count: 5, ...SLANTED_UP },
        { count: 10, x: -8, y: 0 },
        { count: 3, ...SLANTED_UP },
      ],
      under: () => child(document.body),
      expected: { x: 26, y: 25 },
    },
    {
      name: "never frees the way a `touch-action` refuses",
      path: [
        { count: 5, ...SLANTED_UP },
        { count: 10, x: -8, y: 0 },
      ],
      under: panningUpright,
      expected: { x: 0, y: 13 },
    },
  ])("$name", async ({ path, under, expected }) => {
    const page = new DragPage();
    page.under = under();

    await follow(page, path);

    expect(turned(page)).toEqual(expected);
  });

  it.each([
    {
      name: "keeps to the way the first one went",
      steps: [
        { x: 0, y: -9 },
        { x: 20, y: -40 },
      ],
      expected: { x: 0, y: 13 },
    },
    {
      name: "leaves the line where the finger does",
      steps: [
        { x: 11, y: 6 },
        { x: 16, y: 20 },
        { x: 24, y: 34 },
        { x: 32, y: 50 },
      ],
      expected: { x: -11, y: -15 },
    },
    {
      name: "counts each step once on the way off the line",
      steps: [
        { x: 0, y: -9 },
        { x: 15, y: -19 },
        { x: 18, y: -60 },
      ],
      expected: { x: 0, y: 24 },
    },
  ])(
    "$name, whether the steps come one by one or before any is answered",
    async ({ steps, expected }) => {
      const places = steps.map(({ x, y }) => ({ x: 100 + x, y: 300 + y }));
      const slow = new DragPage();
      await slow.start(300);
      for (const place of places) await slow.step("touchMove", [place]);
      const busy = new DragPage();
      await busy.start(300);

      const sent = places.map((place) => busy.dispatch("touchMove", [place]));
      await vi.advanceTimersByTimeAsync(0);
      for (const step of sent) await (await step).answered();
      await vi.advanceTimersByTimeAsync(0);

      expect(turned(slow)).toEqual(expected);
      expect(turned(busy)).toEqual(expected);
      expect(busy.touches).toEqual(slow.touches);
    },
  );

  it("glides along it only", async () => {
    const page = new DragPage();
    await follow(page, [{ count: 10, ...SLANTED_UP }]);
    page.wheels.length = 0;

    await page.lift();
    await vi.advanceTimersByTimeAsync(100);

    expect(turned(page).x).toBe(0);
    expect(turned(page).y).toBeGreaterThan(0);
  });

  it("decides whether a list with room sideways gets the drag, not a bend after it", async () => {
    const page = new DragPage();
    const list = scroller(document.body, "overflow-x: auto", 0);
    Object.defineProperties(list, {
      scrollHeight: { value: 100 },
      scrollWidth: { value: 500 },
    });
    page.under = child(list);

    await follow(page, [
      { count: 1, x: 0, y: -9 },
      { count: 1, x: -13, y: -6 },
    ]);

    expect(page.cancels).toHaveLength(1);
  });
});

describe("the glide after a taken drag", () => {
  it.each([{ speed: 1 }, { speed: 2 }])(
    "starts at the finger's $speed px/ms and dies out",
    async ({ speed }) => {
      const page = new DragPage();
      await page.flick(speed, 10);
      const lifted = page.wheels.length;

      await vi.advanceTimersByTimeAsync(17);
      // A frame of the finger's speed, at half size.
      expect(page.wheels[lifted]?.deltaY).toBeGreaterThanOrEqual(8 * speed - 1);
      expect(page.wheels[lifted]?.deltaY).toBeLessThanOrEqual(8 * speed + 1);

      await vi.advanceTimersByTimeAsync(10_000);
      const glided = page.wheels
        .slice(lifted)
        .reduce((sum, wheel) => sum + wheel.deltaY, 0);
      // The whole of a swipe's decay: about 500 ms of it, at half size.
      expect(glided).toBeGreaterThan(220 * speed);
      expect(glided).toBeLessThan(250 * speed);
      expect(page.glides).toEqual([true, false]);
    },
  );

  it.each([
    { after: "a finger that rested before lifting", speed: 1, restMs: 60 },
    { after: "a finger slower than 0.3 px/ms", speed: 0.25, restMs: 10 },
  ])("is none after $after", async ({ speed, restMs }) => {
    const page = new DragPage();
    await page.flick(speed, restMs);
    const lifted = page.wheels.length;

    await vi.advanceTimersByTimeAsync(1_000);

    expect(page.cancels).toHaveLength(1);
    expect(page.wheels).toHaveLength(lifted);
    expect(page.glides).toEqual([]);
  });

  it.each([
    {
      cause: "a new page",
      end: (page: DragPage) => page.drag.navigationStarted(),
    },
    { cause: "a reset", end: (page: DragPage) => page.drag.reset() },
    { cause: "a renewed connection", end: (page: DragPage) => page.renew() },
    {
      cause: "touch being turned off",
      end: (page: DragPage) => {
        page.touchApplied = false;
      },
    },
    {
      cause: "a new finger",
      end: async (page: DragPage) => {
        await page.start(200);
      },
    },
  ])("ends once on $cause", async ({ end }) => {
    const page = new DragPage();
    await page.flick(1, 10);
    await vi.advanceTimersByTimeAsync(50);

    await end(page);
    const ended = page.wheels.length;
    await vi.advanceTimersByTimeAsync(2_000);

    expect(page.wheels).toHaveLength(ended);
    expect(page.glides).toEqual([true, false]);
  });

  it("ends once when the page no longer moves, and the next tap is a tap", async () => {
    const page = new DragPage();
    await page.flick(1, 10);
    await vi.advanceTimersByTimeAsync(50);
    page.follows = false;
    await vi.advanceTimersByTimeAsync(300);
    const ended = page.wheels.length;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(page.wheels).toHaveLength(ended);
    expect(page.glides).toEqual([true, false]);

    await page.start(200);
    const lift = await page.lift();

    expect(lift.stoppedGlide).toBe(false);
    expect(page.sentTypes().at(-1)).toBe("touchEnd");
  });

  it("is stopped by a finger whose lift clicks nothing", async () => {
    const page = new DragPage();
    await page.flick(1, 10);
    await vi.advanceTimersByTimeAsync(50);

    await page.start(200);
    const lift = await page.lift();

    expect(lift.stoppedGlide).toBe(true);
    expect(page.sentTypes().at(-1)).toBe("touchCancel");
  });

  it("counts as asked about a finger on a zoomed page, not one that stops the glide on an unzoomed one", async () => {
    const page = new DragPage();
    await page.start(300);
    await page.move(280);
    expect(page.drag.hasFinger()).toBe(true);
    await page.lift();
    await page.flick(1, 10);
    await vi.advanceTimersByTimeAsync(50);

    page.viewport = {
      ...ZOOMED,
      scale: 1,
      clientWidth: 400,
      clientHeight: 600,
    };
    await page.start(200);
    expect(page.glides).toEqual([true, false]);
    await page.move(180);

    expect(page.drag.hasFinger()).toBe(false);
  });

  it("is stopped by a finger that drags on if it moves", async () => {
    const page = new DragPage();
    await page.flick(1, 10);
    await vi.advanceTimersByTimeAsync(50);

    await page.start(200);
    await page.move(180);

    expect(page.cancels).toHaveLength(2);
    expect(page.sentTypes().at(-1)).toBe("touchMove");
  });
});

describe("what follows a taken drag", () => {
  async function takenDrag(sessionId: string | undefined): Promise<DragPage> {
    const page = new DragPage();
    page.sessionId = sessionId;
    if (sessionId !== undefined) {
      page.rootFrameId = "embed-frame";
      page.frameIds.set(document, "embed-frame");
    }
    await page.start(300);
    await page.move(280);
    expect(page.cancels).toEqual([sessionId]);
    return page;
  }

  it("gives a second finger to the pinch on the tab's own page", async () => {
    const page = await takenDrag(undefined);
    const before = page.touches.length;

    await page.step("touchStart", [at(280), at(400)]);
    await page.step("touchMove", [at(250), at(430)]);

    expect(page.pinchHandOvers).toBe(1);
    expect(page.sentTypes().slice(before)).toEqual(["touchStart", "touchMove"]);
  });

  it("gives an embedded page a second finger and all that follows, and no more wheels or glide", async () => {
    const page = await takenDrag("embed");
    // A finger fast enough to glide, had the drag gone on.
    for (const y of [264, 248, 232]) {
      await vi.advanceTimersByTimeAsync(16);
      await page.move(y);
    }
    const before = page.touches.length;
    const wheels = page.wheels.length;

    await page.step("touchStart", [at(232), at(400)]);
    await page.step("touchMove", [at(216), at(430)]);
    await page.step("touchEnd", [at(216)]);
    await page.move(200);
    await page.lift();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(page.pinchHandOvers).toBe(0);
    expect(page.touches.slice(before)).toEqual([
      { type: "touchStart", places: [at(232), at(400)] },
      { type: "touchMove", places: [at(216), at(430)] },
      { type: "touchEnd", places: [at(216)] },
      { type: "touchMove", places: [at(200)] },
      { type: "touchEnd", places: [] },
    ]);
    expect(page.wheels).toHaveLength(wheels);
    expect(page.glides).toEqual([]);
  });

  it("sends a new embedded page nothing of a second finger until all fingers lift", async () => {
    const page = await takenDrag("embed");
    const before = page.touches.length;
    const wheels = page.wheels.length;

    page.drag.navigationStarted();
    await page.step("touchStart", [at(280), at(400)]);
    await page.step("touchMove", [at(250), at(430)]);
    await page.step("touchEnd", [at(250)]);
    await page.move(200);
    await page.lift();

    expect(page.pinchHandOvers).toBe(0);
    expect(page.touches).toHaveLength(before);
    expect(page.wheels).toHaveLength(wheels);

    await page.start(300);
    expect(page.touches).toHaveLength(before + 1);
  });

  it("does nothing with the finger on a new page until it lifts", async () => {
    const page = await takenDrag(undefined);
    const before = page.touches.length;
    const wheels = page.wheels.length;

    page.drag.navigationStarted();
    await page.move(240);
    await page.move(200);
    await page.lift();

    expect(page.touches).toHaveLength(before);
    expect(page.wheels).toHaveLength(wheels);
    expect(page.glides).toEqual([]);
  });
});

/** The finger on a page of another process, in a frame of the tab's page. */
function inOtherProcess(page: DragPage) {
  const inner = embed(document.body);
  cutOff(inner.view);
  page.sessionId = "embed";
  page.rootFrameId = "embed-frame";
  page.frameIds.set(inner.page, "embed-frame");
  page.under = child(inner.page.body);
  page.owners.set(2, inner.frame);
  page.outerFrames = [
    { sessionId: undefined, ownerNodeId: 2, rootFrameId: null },
  ];
  return inner;
}

function scriptsAdded(page: DragPage): number {
  return page.methods.filter(
    (method) => method === "Page.addScriptToEvaluateOnNewDocument",
  ).length;
}

function turnedDown(page: DragPage): number {
  return page.wheels.reduce((sum, wheel) => sum + wheel.deltaY, 0);
}

describe("an embedded page that is busy", () => {
  it.each([
    { landing: "its first landing", hasEarlierFinger: false },
    { landing: "a later landing", hasEarlierFinger: true },
  ])(
    "has its drag taken by a flick on $landing when it answers once in 35 ms",
    async ({ hasEarlierFinger }) => {
      const page = new DragPage();
      inOtherProcess(page);
      page.frameMs = 35;
      if (hasEarlierFinger) {
        const earlier = page.start(300);
        await vi.advanceTimersByTimeAsync(500);
        await earlier;
        await page.lift();
        page.touches.length = 0;
      }

      // The phone's steps are taken one at a time, in the order they came.
      let taken: Promise<unknown> = page.start(300);
      for (let move = 1; move <= 6; move += 1) {
        await vi.advanceTimersByTimeAsync(16);
        taken = taken.then(() => page.move(300 - 16 * move));
      }
      await vi.advanceTimersByTimeAsync(1_000);
      await taken;

      expect(page.cancels).toEqual(["embed"]);
      // The landing and the judged move.
      expect(page.heights()).toEqual([300, 268]);
      expect(page.wheels.every((wheel) => wheel.deltaY > 0)).toBe(true);
      // 96px of finger less the first 15, at half size: 40.5 in whole pixels.
      expect(turnedDown(page)).toBe(41);
    },
  );

  it("holds the wheels until it answers the cancel, then turns one with the whole way", async () => {
    const page = new DragPage();
    inOtherProcess(page);
    const cancel = Promise.withResolvers<void>();
    page.cancelAnswer = cancel.promise;
    await page.start(300);
    for (const y of [280, 250, 220]) await page.move(y);
    expect(page.cancels).toEqual(["embed"]);
    expect(page.wheels).toEqual([]);

    cancel.resolve();
    await vi.advanceTimersByTimeAsync(0);

    // 80px of finger less the first 15, at half size: 32.5 in whole pixels.
    expect(page.wheels.map((wheel) => wheel.deltaY)).toEqual([33]);
  });

  it("glides after a lift that comes before its answer to the cancel, and does not count that as standing still", async () => {
    const page = new DragPage();
    inOtherProcess(page);
    const cancel = Promise.withResolvers<void>();
    page.cancelAnswer = cancel.promise;
    await page.flick(1, 10);
    await vi.advanceTimersByTimeAsync(300);
    expect(page.wheels).toEqual([]);
    expect(page.glides).toEqual([true]);

    cancel.resolve();
    await vi.advanceTimersByTimeAsync(0);
    const held = turnedDown(page);
    await vi.advanceTimersByTimeAsync(50);

    expect(page.wheels.length).toBeGreaterThan(1);
    expect(turnedDown(page)).toBeGreaterThan(held);
    expect(page.glides).toEqual([true]);
  });

  it("holds the wheels for 1 s, no longer, when it never answers the cancel", async () => {
    const page = new DragPage();
    inOtherProcess(page);
    page.cancelAnswer = new Promise(() => {});
    await page.start(300);
    await page.move(280);
    await page.move(250);

    await vi.advanceTimersByTimeAsync(999);
    expect(page.wheels).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);

    expect(turnedDown(page)).toBe(18);
  });
});

describe("wheels the page has not let go of the finger for", () => {
  it("are dropped for a drag taken after them, which turns its own as soon as its page lets go", async () => {
    const page = new DragPage();
    inOtherProcess(page);
    page.cancelAnswer = new Promise(() => {});
    await page.start(300);
    await page.move(280);
    await page.move(250);
    // Rested, so that the lift starts no glide.
    await vi.advanceTimersByTimeAsync(60);
    await page.lift();
    expect(page.wheels).toEqual([]);

    // Elsewhere: drawn smaller, and with its wheels aimed at another place.
    page.guestScale = 0.25;
    page.viewport = { ...ZOOMED, clientWidth: 150, clientHeight: 250 };
    page.cancelAnswer = Promise.resolve();
    await page.start(300);
    await page.move(220);

    // 80px of finger less the first 15, at a quarter: 16.25 in whole pixels.
    const own = [{ x: 316, y: 516, deltaX: 0, deltaY: 16 }];
    expect(page.wheels).toEqual(own);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(page.wheels).toEqual(own);
  });

  it.each([
    { where: "an embedded page", isEmbedded: true },
    { where: "the tab's own page", isEmbedded: false },
  ])(
    "never go out once a second finger landed, in $where",
    async ({ isEmbedded }) => {
      const page = new DragPage();
      if (isEmbedded) inOtherProcess(page);
      const cancel = Promise.withResolvers<void>();
      page.cancelAnswer = cancel.promise;
      await page.start(300);
      // The tab's own page answers the move only after the cancel.
      const judged = await page.dispatch("touchMove", [at(250)]);
      const taking = judged.answered();
      await page.cancelAsked.promise;

      await page.step("touchStart", [at(250), at(400)]);
      cancel.resolve();
      await taking;
      await vi.advanceTimersByTimeAsync(1_000);

      expect(page.wheels).toEqual([]);
    },
  );

  it("still go out, the glide's with them, when the page lets go after a slow glide ended", async () => {
    const page = new DragPage();
    inOtherProcess(page);
    const cancel = Promise.withResolvers<void>();
    page.cancelAnswer = cancel.promise;
    await page.flick(0.32, 10);
    // Under the 1 s for which the wheels wait at most.
    await vi.advanceTimersByTimeAsync(860);
    expect(page.glides).toEqual([true, false]);
    expect(page.wheels).toEqual([]);

    cancel.resolve();
    await vi.advanceTimersByTimeAsync(0);

    // Half of 16px of drag past the first 15, and of 130px of glide.
    expect(turnedDown(page)).toBeGreaterThan(70);
    expect(turnedDown(page)).toBeLessThan(76);
  });

  it.each([
    {
      drag: "a slow lift",
      over: async (page: DragPage) => {
        await page.start(300);
        await page.move(280);
        await page.move(250);
        // Rested, so that the lift starts no glide.
        await vi.advanceTimersByTimeAsync(60);
        await page.lift();
        expect(page.glides).toEqual([]);
      },
    },
    {
      drag: "a glide that ended by itself",
      over: async (page: DragPage) => {
        await page.flick(0.32, 10);
        await vi.advanceTimersByTimeAsync(860);
        expect(page.glides).toEqual([true, false]);
      },
    },
  ])(
    "never go out once the computer clicked, after $drag",
    async ({ over }) => {
      const page = new DragPage();
      inOtherProcess(page);
      const cancel = Promise.withResolvers<void>();
      page.cancelAnswer = cancel.promise;
      await over(page);

      // What a click of the computer's does to a glide.
      page.drag.endGlide();
      cancel.resolve();
      await vi.advanceTimersByTimeAsync(0);

      expect(page.wheels).toEqual([]);
    },
  );

  it("still go out when the computer clicks while the finger is down", async () => {
    const page = new DragPage();
    inOtherProcess(page);
    const cancel = Promise.withResolvers<void>();
    page.cancelAnswer = cancel.promise;
    await page.start(300);
    await page.move(280);

    page.drag.endGlide();
    await page.move(250);
    cancel.resolve();
    await vi.advanceTimersByTimeAsync(0);

    // 50px of finger less the first 15, at half size: 17.5 in whole pixels.
    expect(turnedDown(page)).toBe(18);
  });
});

describe("the script that hears a page's fingers", () => {
  it("is waited for by a page's first landing only, and for 100 ms at most", async () => {
    const page = new DragPage();
    page.silent.add("script");
    const first = page.start(300);
    await vi.advanceTimersByTimeAsync(99);
    expect(page.sentTypes()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(page.sentTypes()).toEqual(["touchStart"]);
    await first;
    page.answer({ identifier: "1" });
    await page.lift();

    page.silent.add("world").add("resolve");
    const second = page.start(300);
    await vi.advanceTimersByTimeAsync(0);

    expect(page.sentTypes()).toEqual(["touchStart", "touchEnd", "touchStart"]);
    await second;
    expect(scriptsAdded(page)).toBe(1);
  });

  it("is put in again after a renewed connection", async () => {
    const page = new DragPage();
    await page.start(300);
    await page.lift();

    page.renew();
    await page.start(300);

    expect(scriptsAdded(page)).toBe(2);
  });

  it("is not put in again when the computer takes the tab back", async () => {
    const page = new DragPage();
    await page.start(300);
    await page.lift();

    page.drag.reset();
    await page.start(300);

    expect(scriptsAdded(page)).toBe(1);
  });

  it("is tried again by the next landing when the page did not take it", async () => {
    const page = new DragPage();
    page.refusesScript = true;
    await page.start(300);
    await page.lift();

    page.refusesScript = false;
    await page.start(300);
    await page.lift();
    await page.start(300);

    expect(scriptsAdded(page)).toBe(2);
  });
});

describe("what is asked about a taken drag", () => {
  it.each([
    { where: "ends short of", isCutOff: true, owner: "page" },
    { where: "ends in", isCutOff: false, owner: "tab" },
  ])(
    "gives a drag in a nested frame of an embedded page, whose way $where the session's frame, to the $owner",
    async (row) => {
      const page = new DragPage();
      const nested = embed(inOtherProcess(page).page.body);
      if (row.isCutOff) cutOff(nested.view);
      page.frameIds.set(nested.page, "nested-frame");
      page.under = child(nested.page.body);

      await expect(ownerOfDrag(page, UP)).resolves.toBe(row.owner);
    },
  );

  it.each([
    {
      root: "a closed",
      give: (page: DragPage, host: Element) => {
        host.attachShadow({ mode: "closed" });
        page.closedHosts.add(host);
      },
    },
    {
      root: "an open",
      give: (_page: DragPage, host: Element) => {
        host.attachShadow({ mode: "open" });
      },
    },
    {
      root: "a Chromium-own",
      give: (page: DragPage, host: Element) => {
        page.ownRootHosts.add(host);
      },
    },
  ])("leaves Chromium a drag under an element with $root root", async (row) => {
    const page = new DragPage();
    const host = child(document.body);
    row.give(page, host);
    page.under = child(host);

    await expect(ownerOfDrag(page, UP)).resolves.toBe("page");
    expect(page.asked).toEqual([undefined]);
  });

  it("has asked whether the page refused before Chromium answered for the move", async () => {
    const page = new DragPage();
    await page.start(300);

    await page.dispatch("touchMove", [at(280)]);
    await vi.advanceTimersByTimeAsync(0);

    expect(page.refusalQuestions).toBe(1);
  });
});
