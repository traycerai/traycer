import { runInNewContext } from "node:vm";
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

/**
 * The class on a fake page: `under` is the element below the finger, and the
 * page script the class sends runs on it for real. The window draws the page at
 * `guestScale`, so Chromium's slop plus 2 is 32 of the phone's pixels.
 */
class DragPage {
  under: Element = document.body.appendChild(document.createElement("div"));
  /** The elements that embed the finger's page, by backend node id. */
  readonly owners = new Map<number, Element>();
  outerFrames: readonly DesktopOuterFrame[] = [];
  sessionId: string | undefined = undefined;
  viewport: DesktopTouchViewportMetrics = ZOOMED;
  guestScale = 0.5;
  touchApplied = true;
  refusedAtStart = false;
  refusedAtMove = false;
  /** Whether the page scrolls by what a wheel asks. */
  follows = true;
  /** Questions the page leaves open, until `answer` is called. */
  readonly silent = new Set<"owner" | "refusal">();
  answer: (value: unknown) => void = () => {};

  readonly touches: SentTouch[] = [];
  readonly wheels: Wheel[] = [];
  readonly cancels: Array<string | undefined> = [];
  readonly glides: boolean[] = [];
  readonly methods: string[] = [];
  readonly asked: Array<string | undefined> = [];
  pinchHandOvers = 0;
  script = "";
  renew: () => void = () => {};

  private scrolled: Place = { x: 0, y: 0 };
  private contacts = 0;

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
    outerFrames: () => this.outerFrames,
    cancelTouch: (sessionId) => {
      this.cancels.push(sessionId);
      return Promise.resolve();
    },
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
    const taken = await this.drag.beforeTouchDispatch(input, plan);
    const hasNoFinger =
      plan.previousContactCount === 0 && plan.nextContactCount === 0;
    if (!taken.suppressRawTouch && !hasNoFinger) this.send(taken.input);
    this.contacts = plan.nextContactCount;
    await this.drag.afterTouchDispatched(
      input,
      plan,
      Date.now() / 1000,
      this.guestScale,
      1,
      1,
    );
    await vi.advanceTimersByTimeAsync(0);
    return taken;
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
      previousContactCount: previous,
      nextContactCount: isLift ? input.touchPoints.length : next,
      isPlain: false,
      commit: () => {},
      rollback: () => {},
    };
  }

  private respond(
    method: string,
    params: Record<string, unknown>,
    sessionId: string | undefined,
  ): Promise<unknown> {
    this.methods.push(method);
    switch (method) {
      case "DOM.getNodeForLocation":
        return Promise.resolve({ frameId: "frame", backendNodeId: 1 });
      case "Page.createIsolatedWorld":
        return Promise.resolve({ executionContextId: 3 });
      case "DOM.resolveNode":
        this.asked.push(sessionId);
        return Promise.resolve({
          object: { objectId: String(params["backendNodeId"]) },
        });
      case "Runtime.callFunctionOn":
        if (this.silent.has("owner")) return this.leaveOpen();
        return Promise.resolve({ result: { value: this.judgeOwner(params) } });
      case "Runtime.evaluate":
        if (!String(params["expression"]).includes(".turn().then"))
          return Promise.resolve({});
        if (this.silent.has("refusal")) return this.leaveOpen();
        return Promise.resolve({ result: { value: this.refusedAtMove } });
      case "Input.dispatchMouseEvent":
        this.wheel(params);
        return Promise.resolve({});
      default:
        return Promise.resolve({});
    }
  }

  private leaveOpen(): Promise<unknown> {
    return new Promise((resolve) => {
      this.answer = resolve;
    });
  }

  private judgeOwner(params: Record<string, unknown>): unknown {
    this.script = String(params["functionDeclaration"]);
    const id = Number(params["objectId"]);
    const element = id === 1 ? this.under : this.owners.get(id);
    const args = params["arguments"];
    if (element === undefined || !Array.isArray(args))
      throw new Error(`No element or arguments for node ${id}`);
    const judge: unknown = runInNewContext(`(${this.script})`, {
      traycerZoomedDrag: { refused: this.refusedAtStart },
    });
    if (typeof judge !== "function") throw new Error("expected a function");
    const values: unknown[] = args.map(
      (argument: { readonly value: unknown }) => argument.value,
    );
    return Reflect.apply(judge, element, values);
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
  return page.cancels.length === 0 ? "page" : "tab";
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
    {
      list: "in its middle, dragged more sideways than up",
      scrolledTo: 200,
      way: { x: -20, y: -15 },
      owner: "tab",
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
    {
      where: "a range input",
      owner: "page",
      under: () => {
        const input = document.createElement("input");
        input.type = "range";
        return document.body.appendChild(input);
      },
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
    page.silent.add("owner");
    await page.start(300);
    const moved = page.move(280);
    await vi.advanceTimersByTimeAsync(100);
    await moved;

    page.answer({ result: { value: "top" } });
    await page.move(260);

    expect(page.heights()).toEqual([300, 280, 260]);
    expect(page.cancels).toEqual([]);
    expect(page.wheels).toEqual([]);
  });

  it("leaves the page the finger when it does not say in 100 ms whether it refused, whatever it says later", async () => {
    const page = new DragPage();
    page.silent.add("refusal");
    await page.start(300);
    const moved = page.move(280);
    await vi.advanceTimersByTimeAsync(100);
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
    await vi.advanceTimersByTimeAsync(100);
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

  it.each([
    {
      when: "it was held long before it moved",
      prepare: () => {},
      holdMs: LONG_PRESS_DELAY_MS,
    },
    {
      when: "the page is not zoomed",
      prepare: (page: DragPage) => {
        page.viewport = { ...ZOOMED, layoutWidth: 200, layoutHeight: 300 };
      },
      holdMs: 0,
    },
    {
      when: "the page is drawn at full size",
      prepare: (page: DragPage) => {
        page.guestScale = 1;
      },
      holdMs: 0,
    },
  ])("stays raw when $when", async (row) => {
    const page = new DragPage();
    row.prepare(page);
    await page.start(300);
    await vi.advanceTimersByTimeAsync(row.holdMs);
    await page.move(280);
    await page.move(260);

    expect(page.heights()).toEqual([300, 280, 260]);
    expect(page.methods).not.toContain("Runtime.callFunctionOn");
    expect(page.cancels).toEqual([]);
    expect(page.wheels).toEqual([]);
  });

  /** A finger three embedded pages deep, each of another process. */
  function threeDeep(page: DragPage, middleStyle: string): void {
    const first = embed(document.body);
    const second = embed(scroller(first.page.body, middleStyle, 0));
    cutOff(first.view);
    cutOff(second.view);
    page.sessionId = "second";
    page.under = child(second.page.body);
    page.owners.set(2, second.frame);
    page.owners.set(3, first.frame);
    page.outerFrames = [
      { sessionId: "first", ownerNodeId: 2 },
      { sessionId: undefined, ownerNodeId: 3 },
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
      asked: ["second", "first"],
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
