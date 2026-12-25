import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopTouchPoint } from "../desktop-touch-frames";
import { EmbedScroll } from "../embed-scroll";

const PAGE = "session-embed";
const BINDING = "traycerEmbedScrollReport";
const HALF_TURN = "matrix(-1, 0, 0, -1, 0, 0)";

interface Sent {
  readonly method: string;
  readonly params: Record<string, unknown>;
  readonly sessionId: string;
}

function watcher(platform: NodeJS.Platform, answer: () => Promise<unknown>) {
  const sent: Sent[] = [];
  const scroll = new EmbedScroll((method, params, sessionId) => {
    sent.push({ method, params, sessionId });
    return answer();
  }, platform);
  return { scroll, sent };
}

function embedScroll(platform: NodeJS.Platform): EmbedScroll {
  return watcher(platform, () => Promise.resolve({})).scroll;
}

function report(scroll: EmbedScroll, payloads: readonly string[]): void {
  for (const payload of payloads)
    scroll.bindingCalled(PAGE, { name: BINDING, payload });
}

/** What a page tells of a finger it scrolls under, in order. */
const SCROLLED = ["landed", "taken", "scroll"];

const at = (id: number, x: number, y: number): DesktopTouchPoint => ({
  id,
  x,
  y,
});

/** A finger down and moved once in `PAGE`, before any report. */
function fingerDown(platform: NodeJS.Platform): EmbedScroll {
  const scroll = embedScroll(platform);
  scroll.begin(PAGE, null);
  scroll.tell("touchStart", [at(0, 100, 200)], 1, 2);
  scroll.tell("touchMove", [at(0, 110, 220)], 1.01, 2);
  return scroll;
}

/** The same finger, once Chromium scrolls the page under it. */
function scrolling(): EmbedScroll {
  const scroll = fingerDown("linux");
  report(scroll, SCROLLED);
  return scroll;
}

/** Where the finger's next move is told, at its true place (130, 260). */
function nextMove(scroll: EmbedScroll): readonly DesktopTouchPoint[] {
  return scroll.tell("touchMove", [at(0, 130, 260)], 1.02, 2).points;
}

describe("EmbedScroll", () => {
  it.each([
    { reported: [] },
    { reported: ["landed"] },
    { reported: ["landed", "scroll"] },
    { reported: ["landed", "taken"] },
    { reported: ["taken", "scroll"] },
  ])(
    "tells places and times as they are when the page has reported $reported",
    ({ reported }) => {
      const scroll = fingerDown("linux");
      report(scroll, reported);

      expect(
        scroll.tell("touchMove", [at(0, 130, 260)], 1.02, 2),
      ).toStrictEqual({ points: [at(0, 130, 260)], seconds: 1.02 });
    },
  );

  it("divides the way from the last place told truly, on both axes", () => {
    const scroll = scrolling();

    expect(nextMove(scroll)).toEqual([at(0, 120, 240)]);
    expect(scroll.tell("touchMove", [at(0, 150, 300)], 1.03, 2).points).toEqual(
      [at(0, 130, 260)],
    );
  });

  it.each([
    { from: "another page", sessionId: "session-other", name: BINDING },
    { from: "another binding", sessionId: PAGE, name: "traycerOtherReport" },
  ])("takes no report from $from", ({ sessionId, name }) => {
    const scroll = fingerDown("linux");

    for (const payload of SCROLLED)
      scroll.bindingCalled(sessionId, { name, payload });

    expect(nextMove(scroll)).toEqual([at(0, 130, 260)]);
  });

  it.each([
    { platform: "linux", density: 16, gap: 0.0025 },
    { platform: "win32", density: 16, gap: 0.0025 },
    { platform: "darwin", density: 16, gap: 0.005 },
  ] as const)(
    "tells a 10 ms gap of a scroll as $gap s on $platform at density $density, and jumps to the real time after 80 ms",
    ({ platform, density, gap }) => {
      const scroll = embedScroll(platform);
      scroll.begin(PAGE, null);
      const told = (seconds: number | null) =>
        scroll.tell("touchMove", [at(0, 0, 0)], seconds, density).seconds;
      told(0);
      report(scroll, SCROLLED);

      expect(told(0.08)).toBe(0.08);
      expect(told(0.09)).toBeCloseTo(0.08 + gap, 9);
      expect(told(null)).toBeNull();
      expect(told(0.1)).toBeCloseTo(0.08 + 2 * gap, 9);
      expect(told(2)).toBe(2);
      expect(told(2.01)).toBeCloseTo(2 + gap, 9);
    },
  );

  it("takes a rest of exactly 80 ms between two real times for a rest", () => {
    const scroll = embedScroll("linux");
    scroll.begin(PAGE, null);
    scroll.tell("touchMove", [at(0, 0, 0)], 1_700_000_000, 2);
    report(scroll, SCROLLED);

    // Their difference is a hair under 0.08 as a number.
    expect(
      scroll.tell("touchMove", [at(0, 0, 0)], 1_700_000_000.08, 2).seconds,
    ).toBe(1_700_000_000.08);
  });

  it.each([
    { reported: ["landed", "joined", "taken"], isPair: true },
    { reported: ["landed", "landed", "taken"], isPair: true },
    { reported: ["landed", "taken"], isPair: false },
    { reported: ["landed", "taken", "joined"], isPair: false },
    { reported: ["landed", "joined"], isPair: false },
    { reported: ["landed", "joined", "taken", "joined"], isPair: false },
  ])(
    "takes $reported for a pair of fingers taken: $isPair",
    ({ reported, isPair }) => {
      const scroll = embedScroll("linux");
      scroll.begin(PAGE, null);

      report(scroll, reported);

      expect(scroll.hasTakenPair()).toBe(isPair);
    },
  );

  it.each([
    { reported: ["landed", "joined", "kept"], isKept: true, isRefused: false },
    {
      reported: ["landed", "joined", "refused"],
      isKept: true,
      isRefused: true,
    },
    { reported: ["landed", "kept"], isKept: false, isRefused: false },
    { reported: ["landed", "refused"], isKept: false, isRefused: false },
    {
      reported: ["landed", "joined", "kept", "landed"],
      isKept: false,
      isRefused: false,
    },
    {
      reported: ["landed", "joined", "refused", "landed"],
      isKept: false,
      isRefused: false,
    },
    {
      reported: ["landed", "joined", "refused", "taken"],
      isKept: true,
      isRefused: false,
    },
    {
      reported: ["landed", "taken", "joined", "refused"],
      isKept: true,
      isRefused: false,
    },
    {
      reported: ["landed", "joined", "fingerKept"],
      isKept: false,
      isRefused: false,
    },
    {
      reported: ["landed", "fingerKept", "joined"],
      isKept: false,
      isRefused: false,
    },
    {
      reported: ["landed", "fingerKept", "joined", "kept"],
      isKept: true,
      isRefused: false,
    },
    {
      reported: ["landed 1000 0", "joined 1000 0", "kept"],
      isKept: true,
      isRefused: false,
    },
    {
      reported: ["landed 1000 0", "joined 999 0", "kept"],
      isKept: false,
      isRefused: false,
    },
  ])(
    "takes $reported for a pinch the page keeps: $isKept, and its style refuses: $isRefused",
    ({ reported, isKept, isRefused }) => {
      const scroll = embedScroll("linux");
      scroll.begin(PAGE, null);

      report(scroll, reported);

      expect(scroll.hasKept()).toBe(isKept);
      expect(scroll.hasRefused()).toBe(isRefused);
    },
  );

  it.each([
    {
      what: "the next gesture",
      forget: (scroll: EmbedScroll) => scroll.begin(PAGE, null),
    },
    {
      what: "fingers landing anew",
      forget: (scroll: EmbedScroll) => scroll.landAnew(),
    },
  ])("forgets the pair, and its fingers, at $what", ({ forget }) => {
    const scroll = embedScroll("linux");
    scroll.begin(PAGE, null);
    report(scroll, ["landed", "joined", "taken", "kept"]);

    forget(scroll);

    expect(scroll.hasTakenPair()).toBe(false);
    expect(scroll.hasKept()).toBe(false);
    report(scroll, ["landed", "taken"]);
    expect(scroll.hasTakenPair()).toBe(false);
    // The same page is still heard.
    expect(scroll.hasTaken()).toBe(true);
  });

  it.each([
    {
      what: "the next gesture",
      forget: (scroll: EmbedScroll) => scroll.begin(PAGE, null),
    },
    {
      what: "fingers landing anew",
      forget: (scroll: EmbedScroll) => scroll.landAnew(),
    },
  ])("forgets that the style refused the pinch at $what", ({ forget }) => {
    const scroll = embedScroll("linux");
    scroll.begin(PAGE, null);
    report(scroll, ["landed", "joined", "refused"]);

    forget(scroll);

    expect(scroll.hasRefused()).toBe(false);
  });

  it("tells a finger that lands during the scroll truly first, also one that lifted before", () => {
    const scroll = scrolling();
    const places = (
      type: "touchStart" | "touchMove" | "touchEnd",
      points: readonly DesktopTouchPoint[],
    ) => scroll.tell(type, points, null, 2).points;

    expect(places("touchStart", [at(0, 130, 260), at(1, 300, 400)])).toEqual([
      at(0, 120, 240),
      at(1, 300, 400),
    ]);
    expect(places("touchMove", [at(0, 150, 300), at(1, 320, 440)])).toEqual([
      at(0, 130, 260),
      at(1, 310, 420),
    ]);

    places("touchEnd", [at(1, 320, 440)]);
    expect(places("touchStart", [at(0, 150, 300), at(1, 500, 600)])).toEqual([
      at(0, 130, 260),
      at(1, 500, 600),
    ]);
  });

  it("forgets the scroll, and that the finger landed, at the next gesture", () => {
    const scroll = scrolling();

    scroll.begin(PAGE, null);
    scroll.tell("touchStart", [at(0, 110, 220)], 1.015, 2);
    report(scroll, ["taken", "scroll"]);

    expect(nextMove(scroll)).toEqual([at(0, 130, 260)]);
  });

  it("changes nothing for a gesture in the tab's own page, whatever the embedded page reports", () => {
    const scroll = scrolling();

    scroll.begin(undefined, null);
    scroll.tell("touchStart", [at(0, 110, 220)], 1.015, 2);
    report(scroll, SCROLLED);

    expect(scroll.tell("touchMove", [at(0, 130, 260)], 1.02, 2)).toStrictEqual({
      points: [at(0, 130, 260)],
      seconds: 1.02,
    });
  });

  it("puts places and clock back for a refused step", () => {
    const scroll = scrolling();
    scroll.tell("touchStart", [at(0, 110, 220), at(1, 300, 400)], 1.01, 2);
    const undo = scroll.undo();

    scroll.tell("touchEnd", [at(1, 300, 400)], 1.07, 2);
    undo();

    // 100 ms after the last step taken, though 40 ms after the refused one.
    expect(scroll.tell("touchMove", [at(1, 340, 440)], 1.11, 2)).toStrictEqual({
      points: [at(1, 320, 420)],
      seconds: 1.11,
    });
  });

  it("gives each embedded page its binding and script once, and again once forgotten", () => {
    const { scroll, sent } = watcher("linux", () => Promise.resolve({}));
    const given = () =>
      sent.map(({ method, sessionId }) => `${sessionId} ${method}`);
    const both = (sessionId: string) => [
      `${sessionId} Runtime.addBinding`,
      `${sessionId} Page.addScriptToEvaluateOnNewDocument`,
    ];

    scroll.watch("a");
    scroll.watch("b");
    scroll.watch("a");
    expect(given()).toEqual([...both("a"), ...both("b")]);
    const [binding, script] = sent;
    expect(binding?.params).toEqual({
      name: BINDING,
      executionContextName: script?.params["worldName"],
    });
    expect(script?.params["runImmediately"]).toBe(true);

    sent.length = 0;
    scroll.forget("a");
    scroll.watch("a");
    scroll.watch("b");
    expect(given()).toEqual(both("a"));

    sent.length = 0;
    scroll.forgetAll();
    scroll.watch("a");
    scroll.watch("b");
    expect(given()).toEqual([...both("a"), ...both("b")]);
  });

  it("gives an embedded page its script again after a refused send", async () => {
    const refusal = Promise.withResolvers<never>();
    const { scroll, sent } = watcher("linux", () => refusal.promise);
    scroll.watch(PAGE);

    refusal.reject(new Error("Target closed."));
    // Awaited after `watch` took the same promise, so its handling ran first.
    await expect(refusal.promise).rejects.toThrow("Target closed.");
    scroll.watch(PAGE);

    expect(sent).toHaveLength(4);
  });

  describe("an embedded page scrolling around the gesture's own", () => {
    const AROUND = "session-around";

    function aroundScroll(platform: NodeJS.Platform): EmbedScroll {
      const scroll = embedScroll(platform);
      scroll.begin(PAGE, null);
      scroll.watchAround(new Set([AROUND]));
      scroll.tell("touchStart", [at(0, 100, 200)], 1, 16);
      return scroll;
    }

    it.each([
      {
        when: "B reports stamped taken and then A reports unstamped scroll",
        events: [
          [PAGE, "landed 1000 500"],
          [PAGE, "taken 1000 500"],
          [AROUND, "scroll"],
        ],
        expected: true,
      },
      {
        when: "A reports scroll after B landed and before B reports taken",
        events: [
          [PAGE, "landed 1000 500"],
          [AROUND, "scroll"],
          [PAGE, "taken 1000 500"],
        ],
        expected: true,
      },
      {
        when: "A reports scroll before B has landed",
        events: [
          [AROUND, "scroll"],
          [PAGE, "landed 1000 500"],
          [PAGE, "taken 1000 500"],
        ],
        expected: false,
      },
      {
        when: "B has not reported taken yet",
        events: [
          [PAGE, "landed 1000 500"],
          [AROUND, "scroll"],
        ],
        expected: false,
      },
      {
        when: "B's taken report carries another gesture's stamp",
        events: [
          [PAGE, "landed 1000 500"],
          [PAGE, "taken 1000 999"],
          [AROUND, "scroll"],
        ],
        expected: false,
      },
      {
        when: "A has not reported scroll",
        events: [
          [PAGE, "landed 1000 500"],
          [PAGE, "taken 1000 500"],
        ],
        expected: false,
      },
      {
        when: "A reports taken instead of scroll",
        events: [
          [PAGE, "landed 1000 500"],
          [PAGE, "taken 1000 500"],
          [AROUND, "taken"],
        ],
        expected: false,
      },
      {
        when: "a session that is not around reports scroll",
        events: [
          [PAGE, "landed 1000 500"],
          [PAGE, "taken 1000 500"],
          ["session-other", "scroll"],
        ],
        expected: false,
      },
      {
        when: "B itself reports scroll afterwards",
        events: [
          [PAGE, "landed 1000 500"],
          [PAGE, "taken 1000 500"],
          [AROUND, "scroll"],
          [PAGE, "scroll 1000 500"],
        ],
        expected: false,
      },
    ] as const)(
      "isScrollingAround() is $expected when $when",
      ({ events, expected }) => {
        const scroll = aroundScroll("linux");

        for (const [sessionId, payload] of events)
          scroll.bindingCalled(sessionId, { name: BINDING, payload });

        expect(scroll.isScrollingAround()).toBe(expected);
      },
    );

    it("isScrollingAround() is true only while exactly one finger is down", () => {
      const scroll = embedScroll("linux");
      scroll.begin(PAGE, null);
      scroll.watchAround(new Set([AROUND]));
      report(scroll, ["landed 1000 500", "taken 1000 500"]);
      scroll.bindingCalled(AROUND, { name: BINDING, payload: "scroll" });
      expect(scroll.isScrollingAround()).toBe(false);

      scroll.tell("touchStart", [at(0, 100, 200)], 1, 16);
      expect(scroll.isScrollingAround()).toBe(true);

      scroll.tell("touchStart", [at(0, 100, 200), at(1, 180, 200)], 1.01, 16);
      expect(scroll.isScrollingAround()).toBe(false);

      scroll.tell("touchEnd", [at(1, 180, 200)], 1.02, 16);
      expect(scroll.isScrollingAround()).toBe(true);

      scroll.tell("touchEnd", [at(0, 100, 200)], 1.03, 16);
      expect(scroll.isScrollingAround()).toBe(false);
    });

    it.each([
      {
        what: "the next gesture",
        forget: (scroll: EmbedScroll) => scroll.begin(PAGE, null),
      },
      {
        what: "landAnew()",
        forget: (scroll: EmbedScroll) => scroll.landAnew(),
      },
    ])("forgets the scroll around at $what", ({ forget }) => {
      const scroll = aroundScroll("linux");
      report(scroll, ["landed 1000 500", "taken 1000 500"]);
      scroll.bindingCalled(AROUND, { name: BINDING, payload: "scroll" });
      expect(scroll.isScrollingAround()).toBe(true);

      forget(scroll);
      scroll.tell("touchStart", [at(0, 100, 200)], 2, 16);
      report(scroll, ["landed 1000 1500", "taken 1000 1500"]);

      expect(scroll.isScrollingAround()).toBe(false);
    });

    it("gives each page around its script once and listens only to the latest set", () => {
      const { scroll, sent } = watcher("linux", () => Promise.resolve({}));
      scroll.begin(PAGE, null);
      scroll.watchAround(new Set(["a", "b"]));
      scroll.watchAround(new Set(["b", "c"]));
      scroll.tell("touchStart", [at(0, 100, 200)], 1, 16);

      expect(
        sent
          .filter(({ method }) => method === "Runtime.addBinding")
          .map(({ sessionId }) => sessionId),
      ).toEqual(["a", "b", "c"]);

      report(scroll, ["landed 1000 500", "taken 1000 500"]);
      scroll.bindingCalled("a", { name: BINDING, payload: "scroll" });
      expect(scroll.isScrollingAround()).toBe(false);
      scroll.bindingCalled("c", { name: BINDING, payload: "scroll" });
      expect(scroll.isScrollingAround()).toBe(true);
    });

    it("runs the clock closer together for one finger while A scrolls, not for two, and leaves places untouched", () => {
      const scroll = aroundScroll("linux");
      report(scroll, ["landed 1000 500", "taken 1000 500"]);
      scroll.bindingCalled(AROUND, { name: BINDING, payload: "scroll" });

      expect(
        scroll.tell("touchMove", [at(0, 120, 240)], 1.08, 16),
      ).toStrictEqual({ points: [at(0, 120, 240)], seconds: 1.08 });
      const loneStep = scroll.tell("touchMove", [at(0, 152, 304)], 1.09, 16);
      expect(loneStep.points).toEqual([at(0, 152, 304)]);
      expect(loneStep.seconds).toBeCloseTo(1.0825, 9);

      scroll.tell("touchStart", [at(0, 152, 304), at(1, 200, 304)], 1.1, 16);
      const pairStep = scroll.tell(
        "touchMove",
        [at(0, 172, 324), at(1, 220, 324)],
        1.11,
        16,
      );
      expect(pairStep).toStrictEqual({
        points: [at(0, 172, 324), at(1, 220, 324)],
        seconds: 1.11,
      });
    });
  });
});

/** The script an embedded page is given. */
function pageScript(): string {
  const { scroll, sent } = watcher("linux", () => Promise.resolve({}));
  scroll.watch(PAGE);
  const source = sent.find(
    ({ method }) => method === "Page.addScriptToEvaluateOnNewDocument",
  )?.params["source"];
  if (typeof source !== "string") throw new Error("expected the page script");
  return source;
}

interface Place {
  readonly x: number;
  readonly y: number;
}

interface PageEvent {
  readonly isTrusted: boolean;
  readonly pointerType: string;
  readonly touches: ReadonlyArray<{
    readonly clientX: number;
    readonly clientY: number;
  }>;
  readonly target: unknown;
  readonly timeStamp: number;
  /** Set by a listener of the page's own. */
  defaultPrevented: boolean;
  readonly composedPath: () => readonly unknown[];
}

const EVENT: PageEvent = {
  isTrusted: true,
  pointerType: "touch",
  touches: [],
  target: null,
  timeStamp: 500,
  defaultPrevented: false,
  composedPath: () => [],
};

class Listeners {
  private readonly byType = new Map<
    string,
    Array<(event: PageEvent) => void>
  >();

  readonly addEventListener = (
    type: string,
    listener: (event: PageEvent) => void,
  ): void => {
    this.byType.set(type, [...(this.byType.get(type) ?? []), listener]);
  };

  emit(type: string, event: PageEvent): void {
    for (const listener of this.byType.get(type) ?? []) listener(event);
  }
}

class FakeShadowRoot extends Listeners {
  host: object | null = null;
  slots: readonly object[] = [];

  querySelectorAll(): readonly object[] {
    return this.slots;
  }
}

class FakeElement {
  scrollLeft = 100;
  scrollTop = 100;
  overflowX = "auto";
  overflowY = "auto";
  touchAction = "auto";
  parentNode: object | null = null;

  constructor(private readonly holdsFrame: boolean) {}

  querySelector(selector: string): object | null {
    return this.holdsFrame && selector === "iframe, frame" ? {} : null;
  }
}

const box = () => new FakeElement(false);

function boxIn(parentNode: object): FakeElement {
  const element = box();
  element.parentNode = parentNode;
  return element;
}

class FakeSlot extends FakeElement {
  constructor(private readonly assigned: readonly object[]) {
    super(false);
  }

  assignedNodes(): readonly object[] {
    return this.assigned;
  }
}

function boxWithTouchAction(touchAction: string): FakeElement {
  const element = box();
  element.touchAction = touchAction;
  return element;
}

/** A document with `frames` frames in it, which ran the script `runs` times. */
function embeddedPage(frames: number, runs: number) {
  const reports: string[] = [];
  const window = new Listeners();
  const document = {};
  const turns: Array<() => void> = [];
  class FakeMessageChannel {
    readonly port1 = { onmessage: (): void => undefined };
    readonly port2 = {
      postMessage: (): void => {
        turns.push(() => this.port1.onmessage());
      },
    };
  }
  const tabPage = {};
  const context = {
    MessageChannel: FakeMessageChannel,
    parent: tabPage,
    top: tabPage,
    performance: { timeOrigin: 1000 },
    [BINDING]: (payload: string) => reports.push(payload),
    addEventListener: window.addEventListener,
    Element: FakeElement,
    getComputedStyle: (node: FakeElement) => node,
    ShadowRoot: FakeShadowRoot,
    document,
    length: frames,
    scrollX: 100,
    scrollY: 100,
  };
  const source = pageScript();
  for (let run = 0; run < runs; run += 1) runInNewContext(source, context);
  const emit = (type: string, event: Partial<PageEvent>): PageEvent => {
    const emitted = { ...EVENT, ...event };
    window.emit(type, emitted);
    return emitted;
  };
  /** The turn after an event, in which the script reads what became of it. */
  const turn = (): void => {
    for (const run of turns.splice(0)) run();
  };
  const finger = ({ x, y }: Place) => [{ clientX: 200 + x, clientY: 200 + y }];
  /** A finger lands on `path` and goes `way`. */
  const swipe = (path: readonly unknown[], way: Place): void => {
    emit("touchstart", {
      touches: finger({ x: 0, y: 0 }),
      composedPath: () => path,
    });
    emit("touchmove", { touches: finger(way) });
  };
  /** A second finger lands on `path`, and the page may refuse it. */
  const join = (path: readonly unknown[], defaultPrevented: boolean): void => {
    emit("touchstart", {
      touches: [...finger(UP), ...finger(ON)],
      composedPath: () => path,
      defaultPrevented,
    });
  };
  /** `node` scrolls by `by`, and says so. */
  const scroll = (node: unknown, by: Place): void => {
    if (node instanceof FakeElement) {
      node.scrollLeft += by.x;
      node.scrollTop += by.y;
    } else {
      context.scrollX += by.x;
      context.scrollY += by.y;
    }
    emit("scroll", { target: node });
  };
  /** From now on the page is a frame inside the embedded page. */
  const nest = (): void => {
    context.parent = {};
  };
  /** What the app tells the script of the finger's node, once it looked. */
  const lookedUp = (
    under: object,
    closedRoots: readonly FakeShadowRoot[],
  ): void => {
    const hear: unknown = runInNewContext("traycerEmbedScroll", context);
    if (typeof hear !== "function") throw new Error("expected a function");
    Reflect.apply(hear, undefined, [under, closedRoots]);
  };
  return {
    reports,
    document,
    emit,
    turn,
    finger,
    swipe,
    join,
    scroll,
    nest,
    lookedUp,
  };
}

/** A report of the finger that landed at the events' time. */
const told = (what: string) => `${what} 1000 500`;
const LANDED = told("landed");
const TAKEN_AT = told("taken");
const SCROLL = told("scroll");
const JOINED = told("joined");

const UP = { x: 0, y: -50 };
/** Where a scroll under a finger going up goes. */
const ON = { x: 0, y: 20 };

describe("the script of an embedded page", () => {
  it("reports scroll without a stamp from a page around the finger's own", () => {
    const aroundPage = embeddedPage(1, 1);

    aroundPage.scroll(aroundPage.document, ON);

    expect(aroundPage.reports).toEqual(["scroll"]);
  });

  // A finger going up mostly moves along y, one going left along x.
  it.each([
    {
      what: "a box, against a finger going up, that hides only sideways",
      way: UP,
      by: ON,
      hidden: "overflowX",
    },
    {
      what: "a box, against a finger going left, that hides only up and down",
      way: { x: -50, y: 10 },
      by: { x: 20, y: 0 },
      hidden: "overflowY",
    },
  ] as const)("reports a scroll of $what", ({ way, by, hidden }) => {
    const page = embeddedPage(0, 1);
    const scroller = box();
    scroller[hidden] = "hidden";
    page.swipe([scroller, page.document], way);

    page.scroll(scroller, by);

    expect(page.reports).toEqual([LANDED, SCROLL]);
  });

  it("reports a scroll of its document against the finger", () => {
    const page = embeddedPage(0, 1);
    page.swipe([box(), page.document], UP);

    page.scroll(page.document, ON);

    expect(page.reports).toEqual([LANDED, SCROLL]);
  });

  it.each([
    {
      what: "that moves with the finger",
      way: UP,
      by: { x: 0, y: -20 },
      hidden: null,
    },
    {
      what: "that goes sideways under a finger going up",
      way: { x: -10, y: -50 },
      by: { x: 20, y: 0 },
      hidden: null,
    },
    {
      what: "that hides what overflows up and down",
      way: UP,
      by: ON,
      hidden: "overflowY",
    },
    {
      what: "that hides what overflows sideways",
      way: { x: -50, y: 10 },
      by: { x: 20, y: 0 },
      hidden: "overflowX",
    },
  ] as const)("reports no scroll of a box $what", ({ way, by, hidden }) => {
    const page = embeddedPage(0, 1);
    const scroller = box();
    if (hidden !== null) scroller[hidden] = "hidden";
    page.swipe([scroller, page.document], way);

    page.scroll(scroller, by);

    expect(page.reports).toEqual([LANDED]);
  });

  it("reports no scroll of a box beside the finger", () => {
    const page = embeddedPage(1, 1);
    page.swipe([box(), page.document], UP);

    page.scroll(new FakeElement(true), ON);

    expect(page.reports).toEqual([LANDED]);
  });

  it.each([
    { what: "its document with a frame in it", frames: 1, holds: null, n: 1 },
    { what: "its document without frames", frames: 0, holds: null, n: 0 },
    { what: "a box that contains a frame", frames: 1, holds: true, n: 1 },
    { what: "a box that contains none", frames: 1, holds: false, n: 0 },
  ])(
    "without a finger of its own, reports $n scrolls of $what",
    ({ frames, holds, n }) => {
      const page = embeddedPage(frames, 1);

      page.scroll(holds === null ? page.document : new FakeElement(holds), ON);

      expect(page.reports).toHaveLength(n);
    },
  );

  it("reports a second finger as joined, and keeps to the first one's way", () => {
    const page = embeddedPage(0, 1);
    const scroller = box();
    page.swipe([scroller], UP);
    page.emit("touchstart", {
      touches: [...page.finger(UP), ...page.finger(ON)],
      composedPath: () => [box()],
    });

    page.scroll(scroller, ON);

    expect(page.reports).toEqual([LANDED, JOINED, SCROLL]);
  });

  it.each([
    { touchAction: "none", word: "refused" },
    { touchAction: "pan-x", word: "refused" },
    { touchAction: "pan-y", word: "refused" },
    { touchAction: "pan-x pan-y", word: "refused" },
    { touchAction: "auto", word: null },
    { touchAction: "manipulation", word: null },
    { touchAction: "pinch-zoom", word: null },
    { touchAction: "pan-y pinch-zoom", word: null },
  ])(
    "says at a second finger whether touch-action: $touchAction keeps the pinch from Chromium: $word",
    ({ touchAction, word }) => {
      const page = embeddedPage(0, 1);
      page.swipe([box()], UP);

      page.join([box(), boxWithTouchAction(touchAction)], false);
      page.turn();

      expect(page.reports).toEqual(
        word === null ? [LANDED, JOINED] : [LANDED, JOINED, word],
      );
    },
  );

  it("says that the pinch is kept when only the first finger's element refuses it", () => {
    const page = embeddedPage(0, 1);
    page.swipe([boxWithTouchAction("none")], UP);

    page.join([box()], false);

    expect(page.reports).toEqual([LANDED, JOINED, "refused"]);
  });

  it.each([
    { touchAction: "auto", word: "unseen" },
    { touchAction: "none", word: "refused" },
  ])(
    "says $word in a frame inside the embedded page, which can't see the style around it, over its own touch-action: $touchAction",
    ({ touchAction, word }) => {
      const page = embeddedPage(0, 1);
      page.nest();
      page.swipe([box()], UP);

      page.join([boxWithTouchAction(touchAction)], false);

      expect(page.reports).toEqual([LANDED, JOINED, word]);
    },
  );

  it("says that the pinch is kept once the page has refused the second finger", () => {
    const page = embeddedPage(0, 1);
    page.swipe([box()], UP);

    page.join([box()], true);
    expect(page.reports).toEqual([LANDED, JOINED]);
    page.turn();

    expect(page.reports).toEqual([LANDED, JOINED, "kept"]);
  });

  it("says that the pinch is kept when the page refused only the first finger, and not in the next touch", () => {
    const page = embeddedPage(0, 1);
    const pinch = (defaultPrevented: boolean): void => {
      page.emit("touchstart", {
        touches: page.finger(ON),
        composedPath: () => [box()],
        defaultPrevented,
      });
      page.join([box()], false);
      page.turn();
      page.emit("touchend", {});
    };

    pinch(true);
    expect(page.reports).toEqual([LANDED, JOINED, "kept", told("fingerKept")]);
    pinch(false);

    expect(page.reports.slice(4)).toEqual([LANDED, JOINED]);
  });

  it("says nothing of the gesture before, whose refused move it looks at only after the next landing", () => {
    const page = embeddedPage(0, 1);
    const pinch = (): void => {
      page.swipe([box()], UP);
      page.join([box()], false);
    };
    pinch();
    page.turn();
    page.emit("touchmove", {
      touches: [...page.finger(UP), ...page.finger(ON)],
      defaultPrevented: true,
    });
    page.emit("touchend", { touches: [] });

    pinch();
    page.turn();

    expect(page.reports).toEqual([LANDED, JOINED, LANDED, JOINED]);
  });

  it("says again at a third finger that the page refused the second", () => {
    const page = embeddedPage(0, 1);
    page.swipe([box()], UP);

    page.join([box()], true);
    page.turn();
    page.join([box()], false);
    page.turn();

    expect(page.reports).toEqual([LANDED, JOINED, "kept", JOINED, "kept"]);
  });

  it("says once for each landing that the page refused a move of two fingers, and once that it refused one of a lone finger", () => {
    const page = embeddedPage(0, 1);
    const move = (count: number): void => {
      page.emit("touchmove", {
        touches: [...page.finger(UP), ...page.finger(ON)].slice(0, count),
        defaultPrevented: true,
      });
      page.turn();
    };
    page.swipe([box()], UP);
    move(1);
    expect(page.reports).toEqual([LANDED, told("fingerKept")]);

    for (let landing = 0; landing < 2; landing += 1) {
      page.join([box()], false);
      move(2);
      move(2);
    }

    const once = [JOINED, "kept"];
    expect(page.reports).toEqual([
      LANDED,
      told("fingerKept"),
      ...once,
      ...once,
    ]);
  });

  it.each([
    { second: "nothing refuses", refused: false, pinch: [] },
    { second: "the page refuses too", refused: true, pinch: ["kept"] },
  ])(
    "after a refused move of the lone finger, reports $pinch for the pinch of a second one that $second",
    ({ refused, pinch }) => {
      const page = embeddedPage(0, 1);
      page.emit("touchstart", { touches: page.finger({ x: 0, y: 0 }) });
      page.emit("touchmove", {
        touches: page.finger(UP),
        defaultPrevented: true,
      });
      page.turn();

      page.join([box()], refused);
      page.turn();

      expect(page.reports).toEqual([
        LANDED,
        told("fingerKept"),
        JOINED,
        ...pinch,
      ]);
    },
  );

  it.each(["touchend", "touchcancel"])(
    "has its finger until a %s leaves none",
    (type) => {
      const page = embeddedPage(0, 1);
      const [first, second] = [box(), box()];
      page.swipe([first, second], UP);

      page.emit(type, { touches: page.finger(UP) });
      page.scroll(first, ON);
      page.emit("scrollend", {});
      page.emit(type, { touches: [] });
      page.scroll(second, ON);

      expect(page.reports).toEqual([LANDED, SCROLL]);
    },
  );

  it("takes only real touch events", () => {
    const page = embeddedPage(0, 1);
    const scroller = box();
    page.emit("touchstart", {
      isTrusted: false,
      touches: page.finger(UP),
      composedPath: () => [scroller],
    });
    page.emit("pointercancel", { isTrusted: false });
    page.emit("pointercancel", { pointerType: "mouse" });
    expect(page.reports).toEqual([]);

    page.swipe([scroller], UP);
    page.emit("touchmove", {
      isTrusted: false,
      touches: page.finger({ x: 0, y: 50 }),
    });
    page.emit("touchend", { isTrusted: false });
    page.emit("touchcancel", { isTrusted: false });
    page.scroll(scroller, ON);
    page.emit("pointercancel", {});

    expect(page.reports).toEqual([LANDED, SCROLL, TAKEN_AT]);
  });

  it("reports a scroll once, and again after it ended, a finger was taken or one landed", () => {
    const page = embeddedPage(0, 1);
    const scroller = box();
    page.swipe([scroller], UP);

    page.scroll(scroller, ON);
    page.scroll(scroller, ON);
    page.emit("scrollend", {});
    page.scroll(scroller, ON);
    page.emit("pointercancel", {});
    page.scroll(scroller, ON);
    page.emit("touchend", {});
    page.swipe([scroller], UP);
    page.scroll(scroller, ON);

    expect(page.reports).toEqual([
      LANDED,
      SCROLL,
      SCROLL,
      TAKEN_AT,
      SCROLL,
      LANDED,
      SCROLL,
    ]);
  });

  // Either the way it had when taken or the latest one.
  it.each([
    {
      what: "went when it was taken, though a later move puts it back",
      taken: UP,
      latest: { x: 0, y: 0 },
    },
    {
      what: "turned to after it was taken",
      taken: { x: 0, y: 50 },
      latest: UP,
    },
  ])("reports a scroll against the way a finger $what", ({ taken, latest }) => {
    const page = embeddedPage(0, 1);
    const scroller = box();
    page.swipe([scroller, page.document], taken);
    page.emit("pointercancel", {});
    page.emit("touchmove", { touches: page.finger(latest) });

    page.scroll(scroller, ON);

    expect(page.reports).toEqual([LANDED, TAKEN_AT, SCROLL]);
  });

  it("hears a scroll inside a shadow root the finger went down in", () => {
    const page = embeddedPage(0, 1);
    const scroller = box();
    const root = new FakeShadowRoot();
    page.swipe([scroller, root, box(), page.document], UP);

    scroller.scrollTop += ON.y;
    root.emit("scroll", { ...EVENT, target: scroller });

    expect(page.reports).toEqual([LANDED, SCROLL]);
  });

  /**
   * A closed root around a finger: no event path names what is in it, and no
   * scroll in it is heard outside.
   */
  function closedRoot() {
    const host = box();
    const root = new FakeShadowRoot();
    root.host = host;
    return { host, root };
  }

  /** A finger on a box in the root itself. */
  function onOwnContent() {
    const { host, root } = closedRoot();
    const list = boxIn(root);
    return { host, root, list, under: boxIn(list), closedRoots: [] };
  }

  /** A finger on text of the host, which a list in the root shows. */
  function onSlottedText() {
    const { host, root } = closedRoot();
    const list = boxIn(root);
    const under = { parentNode: host };
    const slot = new FakeSlot([under]);
    slot.parentNode = list;
    root.slots = [slot];
    return { host, root, list, under, closedRoots: [root] };
  }

  it.each([
    { on: "content of the root", arrange: onOwnContent },
    { on: "text slotted into a list in the root", arrange: onSlottedText },
  ])(
    "hears a scroll inside a closed root under a finger on $on, once it was told the node",
    ({ arrange }) => {
      const scrolledUnder = (isLookedUp: boolean): string[] => {
        const page = embeddedPage(0, 1);
        const { host, root, list, under, closedRoots } = arrange();
        page.swipe([host, page.document], UP);
        if (isLookedUp) page.lookedUp(under, closedRoots);
        list.scrollTop += ON.y;
        root.emit("scroll", { ...EVENT, target: list });
        return page.reports;
      };

      expect(scrolledUnder(false)).toEqual([LANDED]);
      expect(scrolledUnder(true)).toEqual([LANDED, SCROLL]);
    },
  );

  it("counts no scroll in a closed root for the finger after the one there lifted", () => {
    const page = embeddedPage(0, 1);
    const { host, root, list, under, closedRoots } = onSlottedText();
    page.swipe([host, page.document], UP);
    page.lookedUp(under, closedRoots);
    page.emit("touchend", { touches: [] });
    page.swipe([box(), page.document], UP);

    list.scrollTop += ON.y;
    root.emit("scroll", { ...EVENT, target: list });

    expect(page.reports).toEqual([LANDED, LANDED]);
  });

  it("listens once when it runs twice in a document", () => {
    const page = embeddedPage(0, 2);

    page.swipe([], UP);
    page.emit("pointercancel", {});

    expect(page.reports).toEqual([LANDED, TAKEN_AT]);
  });

  it.each([
    {
      when: "at the landing",
      on: "touchstart",
      reports: [LANDED, told("fingerKept")],
    },
    {
      when: "at a move",
      on: "touchmove",
      reports: [LANDED, told("fingerKept")],
    },
    { when: "never", on: null, reports: [LANDED] },
  ])(
    "reports the finger as kept when a page listener prevented it $when",
    ({ on, reports }) => {
      const page = embeddedPage(0, 1);
      const events = [
        page.emit("touchstart", { touches: page.finger({ x: 0, y: 0 }) }),
        page.emit("touchmove", { touches: page.finger(UP) }),
      ];
      for (const [index, type] of ["touchstart", "touchmove"].entries()) {
        const event = events[index];
        if (event !== undefined) event.defaultPrevented = type === on;
      }

      page.turn();

      expect(page.reports).toEqual(reports);
    },
  );
});

/** A finger's node, and what becomes of the page once it was looked up. */
interface Looked {
  readonly under: Node;
  readonly listed: () => void;
}

/** A shadow root no script is shown, of which the debugger tells. */
interface HiddenRoot {
  readonly type: "closed" | "user-agent";
  readonly root: object;
}

/**
 * The debugger of a page, which runs the app's page scripts for real. It tells
 * of the shadow roots of `hidden`, by their host, and notes in `handed` what the
 * embedded page's script is given.
 */
function pageDebugger(
  looked: Looked,
  hidden: ReadonlyMap<object, HiddenRoot>,
  handed: unknown[][],
) {
  const objects: unknown[] = [];
  const keep = (value: unknown) => ({
    objectId: String(objects.push(value) - 1),
  });
  const object = (id: unknown): unknown => objects[Number(id)];
  /** The finger's node is 1, and the roots follow. */
  const roots = () => [...hidden.values()].map(({ root }) => root);
  const traycerEmbedScroll = (
    _under: unknown,
    closedRoots: readonly unknown[],
  ): void => {
    handed.push([...closedRoots]);
  };
  const answer = (method: string, params: Record<string, unknown>): unknown => {
    switch (method) {
      case "Page.createIsolatedWorld":
        return { executionContextId: 3 };
      case "DOM.resolveNode": {
        const id = Number(params["backendNodeId"]);
        return { object: keep(id === 1 ? looked.under : roots()[id - 2]) };
      }
      case "Runtime.callFunctionOn": {
        const run: unknown = runInNewContext(
          `(${String(params["functionDeclaration"])})`,
          { traycerEmbedScroll },
        );
        if (typeof run !== "function") throw new Error("expected a function");
        const args = params["arguments"];
        if (!Array.isArray(args))
          return { result: keep(Reflect.apply(run, looked.under, [])) };
        const values = args.map(
          (argument: {
            readonly value: unknown;
            readonly objectId: string | undefined;
          }) =>
            argument.objectId === undefined
              ? argument.value
              : object(argument.objectId),
        );
        const value: unknown = Reflect.apply(run, looked.under, values);
        return { result: { value } };
      }
      case "Runtime.getProperties": {
        const hosts = object(params["objectId"]);
        if (!Array.isArray(hosts)) throw new Error("expected a list");
        looked.listed();
        return {
          result: hosts.map((host: unknown, index) => ({
            name: String(index),
            value: keep(host),
          })),
        };
      }
      case "DOM.describeNode": {
        const element = object(params["objectId"]);
        const shadowRoots = [...hidden].flatMap(([host, { type }], index) =>
          host === element
            ? [{ backendNodeId: index + 2, shadowRootType: type }]
            : [],
        );
        // Of a root element the debugger also names the frame.
        return {
          node: {
            ...(shadowRoots.length === 0 ? {} : { shadowRoots }),
            ...(element === document.documentElement
              ? { frameId: "sub-frame" }
              : {}),
          },
        };
      }
      default:
        return {};
    }
  };
  return (method: string, params: Record<string, unknown>) =>
    Promise.resolve(answer(method, params));
}

/** A finger lands on the looked up node, and the app learns the ways there. */
async function landedOver(
  looked: Looked,
  hidden: ReadonlyMap<object, HiddenRoot>,
  handed: unknown[][],
): Promise<EmbedScroll> {
  const scroll = new EmbedScroll(pageDebugger(looked, hidden, handed), "linux");
  scroll.begin(PAGE, { backendNodeId: 1, frameId: "frame" });
  scroll.tell("touchStart", [at(0, 100, 200)], 1, 2);
  report(scroll, ["landed 1000 0"]);
  await vi.advanceTimersByTimeAsync(0);
  return scroll;
}

/** The ways on which the app sends a finger's place ahead over that node. */
async function openWaysOver(
  arrange: (hidden: Map<object, HiddenRoot>) => Looked,
): Promise<string[]> {
  const open: string[] = [];
  for (const [way, x, y] of [
    ["up", 0, -30],
    ["down", 0, 30],
    ["left", -30, 0],
    ["right", 30, 0],
  ] as const) {
    document.body.innerHTML = "";
    const hidden = new Map<object, HiddenRoot>();
    const scroll = await landedOver(arrange(hidden), hidden, []);
    if (scroll.shareAhead(x, y, 30, 0) !== null) open.push(way);
  }
  return open;
}

/** A `<div>` in `parent` with 400px more than its 100px, up and down. */
function scroller(parent: Element, style: string, scrolledTo: number): Element {
  const element = parent.appendChild(document.createElement("div"));
  element.setAttribute("style", `overflow-y: auto; ${style}`);
  Object.defineProperties(element, {
    clientHeight: { value: 100 },
    scrollHeight: { value: 500 },
    scrollTop: { value: scrolledTo },
    clientWidth: { value: 100 },
    scrollWidth: { configurable: true, value: 100 },
    scrollLeft: { value: 0 },
  });
  return element;
}

const child = (parent: Element): Element =>
  parent.appendChild(document.createElement("div"));

/** The finger's node, in a page that stays as it is. */
const still = (under: Node): Looked => ({ under, listed: () => undefined });

describe("the ways an embedded page is asked about", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it.each([
    {
      where: "a list in its middle",
      open: ["up", "down"],
      arrange: () => still(child(scroller(document.body, "", 100))),
    },
    {
      where: "a list at its start",
      open: ["up"],
      arrange: () => still(child(scroller(document.body, "", 0))),
    },
    {
      where: "a list at its end",
      open: ["down"],
      arrange: () => still(child(scroller(document.body, "", 400))),
    },
    {
      where: "a contained list at its end, in a list with room",
      open: ["down"],
      arrange: () =>
        still(
          child(
            scroller(
              scroller(document.body, "", 100),
              "overscroll-behavior-y: contain",
              400,
            ),
          ),
        ),
    },
    {
      where: "a list turned by 180 degrees",
      open: [],
      arrange: () =>
        still(child(scroller(document.body, `transform: ${HALF_TURN}`, 100))),
    },
    {
      where: "a list in a turned box",
      open: [],
      arrange: () => {
        const turned = child(document.body);
        turned.setAttribute("style", `transform: ${HALF_TURN}`);
        return still(child(scroller(turned, "", 100)));
      },
    },
    {
      where: "text slotted into a closed root in a list",
      open: [],
      arrange: (hidden: Map<object, HiddenRoot>) => {
        const host = child(scroller(document.body, "", 100));
        const root = host.attachShadow({ mode: "closed" });
        root.appendChild(document.createElement("slot"));
        hidden.set(host, { type: "closed", root });
        return still(host.appendChild(document.createTextNode("words")));
      },
    },
    {
      where: "an `<iframe>` in a list",
      open: [],
      arrange: () =>
        still(
          scroller(document.body, "", 100).appendChild(
            document.createElement("iframe"),
          ),
        ),
    },
    {
      where: "a slider in a list",
      open: [],
      arrange: () => {
        const slider = scroller(document.body, "", 100).appendChild(
          document.createElement("input"),
        );
        slider.type = "range";
        return still(slider);
      },
    },
    {
      where: "a box that only pans sideways, in a list",
      open: [],
      arrange: () => {
        const sideways = child(scroller(document.body, "", 100));
        sideways.setAttribute("style", "touch-action: pan-x");
        return still(sideways);
      },
    },
    {
      where: "a list, once a box was put on the way after it was looked up",
      open: [],
      arrange: () => {
        const list = scroller(document.body, "", 100);
        const under = child(list);
        return { under, listed: () => child(list).appendChild(under) };
      },
    },
    {
      where: "an `rtl` list with room both ways",
      open: ["up", "down"],
      arrange: () => {
        const list = scroller(
          document.body,
          "overflow-x: auto; direction: rtl",
          100,
        );
        Object.defineProperty(list, "scrollWidth", { value: 500 });
        return still(child(list));
      },
    },
    {
      // As a frame of `sub.b.test` in a page of `b.test`: neither the node's
      // frame nor the session's outermost is where its script's walk ends.
      where: "a list in a frame, the walk ending short of the session's frame",
      open: ["up", "down"],
      arrange: () => {
        const inner = document.body.appendChild(
          document.createElement("iframe"),
        ).contentDocument;
        if (inner === null) throw new Error("expected a frame page");
        return still(child(scroller(inner.body, "", 100)));
      },
    },
  ])("are $open over $where", async ({ arrange, open }) => {
    await expect(openWaysOver(arrange)).resolves.toEqual(open);
  });

  it.each([
    { type: "closed", isHanded: true },
    { type: "user-agent", isHanded: false },
  ] as const)(
    "hands the page's script a $type root around the finger: $isHanded",
    async ({ type, isHanded }) => {
      const host = child(document.body);
      // A stand-in: no script can make a root of Chromium's own.
      const root = host.attachShadow({ mode: "closed" });
      const under = host.appendChild(document.createTextNode("words"));
      const handed: unknown[][] = [];

      await landedOver(still(under), new Map([[host, { type, root }]]), handed);

      expect(handed).toEqual([isHanded ? [root] : []]);
    },
  );
});
