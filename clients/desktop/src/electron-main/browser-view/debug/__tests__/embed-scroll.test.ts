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

  it.each([
    { where: "on the tab's own page", sessionId: undefined, words: [] },
    {
      where: 'on a page that said "kept"',
      sessionId: PAGE,
      words: ["landed", "joined", "kept"],
    },
    {
      where: 'on a page that said "unseen"',
      sessionId: PAGE,
      words: ["landed", "joined", "unseen"],
    },
  ])(
    "passes no slop for two fingers $where, and tells their next move undivided",
    ({ sessionId, words }) => {
      const scroll = embedScroll("linux");
      scroll.begin(sessionId, null);
      scroll.tell("touchStart", [at(0, 100, 200), at(1, 200, 200)], 1, 2);
      report(scroll, words);
      const moved = [at(0, 100, 260), at(1, 200, 260)];

      expect(scroll.pass(moved, { share: 0.5, leader: 0 }, 1.02, 2)).toBeNull();
      expect(scroll.tell("touchMove", moved, 1.02, 2).points).toEqual(moved);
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

/** What the script finds in a page of the fakes above. */
const fakeDom = () => ({
  Element: FakeElement,
  ShadowRoot: FakeShadowRoot,
  getComputedStyle: (node: FakeElement) => node,
  document: {},
});

/** A document with `frames` frames in it, which ran the script `runs` times. */
function embeddedPage(frames: number, runs: number) {
  return pageOver(fakeDom(), frames, runs);
}

function pageOver<Dom extends { readonly document: object }>(
  dom: Dom,
  frames: number,
  runs: number,
) {
  const reports: string[] = [];
  const window = new Listeners();
  const turns: Array<() => void> = [];
  const draws: Array<() => void> = [];
  const tabPage = {};
  const context = {
    scheduler: {
      postTask: (run: () => void, { priority }: { priority: string }) => {
        if (priority !== "user-blocking")
          throw new Error("A busy page's own turns would go first.");
        turns.push(run);
      },
    },
    requestAnimationFrame: (run: () => void) => draws.push(run),
    parent: tabPage,
    top: tabPage,
    performance: { timeOrigin: 1000 },
    [BINDING]: (payload: string) => reports.push(payload),
    addEventListener: window.addEventListener,
    ...dom,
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
  /** The page draws a frame. */
  const draw = (): void => {
    for (const run of draws.splice(0)) run();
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
    context,
    reports,
    document: dom.document,
    emit,
    turn,
    draw,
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
const STILL = told("still");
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

  it("says with the sixth frame after Chromium took the finger that nothing scrolled", () => {
    const page = embeddedPage(0, 1);
    page.swipe([box(), page.document], UP);
    page.emit("pointercancel", {});

    for (let frame = 1; frame <= 5; frame += 1) page.draw();
    expect(page.reports).toEqual([LANDED, TAKEN_AT]);
    page.draw();

    expect(page.reports).toEqual([LANDED, TAKEN_AT, STILL]);
  });

  it.each([1, 6])(
    "says no such thing when a scroll comes with frame %i",
    (scrollsWith) => {
      const page = embeddedPage(0, 1);
      const scroller = box();
      page.swipe([scroller, page.document], UP);
      page.emit("pointercancel", {});

      for (let frame = 1; frame <= 6; frame += 1) {
        if (frame === scrollsWith) page.scroll(scroller, ON);
        page.draw();
      }

      expect(page.reports).toEqual([LANDED, TAKEN_AT, SCROLL]);
    },
  );

  it("says it of the finger that was taken, though another has landed since", () => {
    const page = embeddedPage(0, 1);
    page.swipe([box(), page.document], UP);
    page.emit("pointercancel", {});
    page.emit("touchend", {});
    page.emit("touchstart", {
      touches: page.finger(ON),
      timeStamp: 900,
      composedPath: () => [box()],
    });

    for (let frame = 1; frame <= 6; frame += 1) page.draw();

    expect(page.reports).toEqual([LANDED, TAKEN_AT, "landed 1000 900", STILL]);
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

/** An element of this document, or of one in a frame of it. */
const isElement = (value: unknown): value is Element =>
  typeof value === "object" &&
  value !== null &&
  "nodeType" in value &&
  value.nodeType === 1;

type PageDebugger = (
  method: string,
  params: Record<string, unknown>,
) => Promise<unknown>;

/**
 * The debugger of a page, which runs the app's page scripts for real among
 * `globals`. It tells of the shadow roots of `hidden`, by their host, which no
 * script is shown.
 */
function pageDebugger(
  under: Node,
  hidden: ReadonlyMap<Node, ShadowRoot>,
  globals: object,
): PageDebugger {
  const objects: unknown[] = [];
  const keep = (value: unknown) => ({
    objectId: String(objects.push(value) - 1),
  });
  /** The finger's node is 1, and the roots follow. */
  const nodes: readonly Node[] = [under, ...hidden.values()];
  /** What Chromium answers for a value of a list serialized one level deep. */
  const serialized = (value: unknown) => {
    if (typeof value === "string") return { type: "string", value };
    if (!isElement(value)) throw new Error("expected an element");
    const root = hidden.get(value);
    return {
      type: "node",
      value: {
        backendNodeId: 100,
        nodeType: 1,
        localName: value.localName,
        shadowRoot:
          root === undefined
            ? null
            : {
                type: "node",
                value: {
                  backendNodeId: nodes.indexOf(root) + 1,
                  mode: "closed",
                  nodeType: 11,
                },
              },
      },
    };
  };
  const call = (params: Record<string, unknown>): readonly unknown[] => {
    const run: unknown = runInNewContext(
      `(${String(params["functionDeclaration"])})`,
      globals,
    );
    const args = params["arguments"] ?? [];
    if (typeof run !== "function" || !Array.isArray(args))
      throw new Error("expected a function and its arguments");
    const value: unknown = Reflect.apply(
      run,
      objects[Number(params["objectId"])],
      args.map(
        ({ objectId }: { readonly objectId: string }) =>
          objects[Number(objectId)],
      ),
    );
    if (!Array.isArray(value)) throw new Error("expected a list");
    return value;
  };
  const answer = (method: string, params: Record<string, unknown>): unknown => {
    switch (method) {
      case "Page.createIsolatedWorld":
        return { executionContextId: 3 };
      case "DOM.resolveNode":
        return { object: keep(nodes[Number(params["backendNodeId"]) - 1]) };
      case "Runtime.callFunctionOn":
        return {
          result: {
            type: "object",
            deepSerializedValue: {
              type: "array",
              value: call(params).map(serialized),
            },
          },
        };
      default:
        return {};
    }
  };
  return (method, params) => Promise.resolve(answer(method, params));
}

/** The script of an embedded page, run over the test's own document. */
const realPage = () =>
  pageOver({ Element, ShadowRoot, getComputedStyle, document }, 0, 1);

/** A finger lands on the debugger's node 1, and the app learns the ways there. */
async function landedOver(ask: PageDebugger): Promise<EmbedScroll> {
  const scroll = new EmbedScroll(ask, "linux");
  scroll.begin(PAGE, { backendNodeId: 1, frameId: "frame" });
  scroll.tell("touchStart", [at(0, 100, 200)], 1, 2);
  report(scroll, ["landed 1000 0"]);
  await vi.advanceTimersByTimeAsync(0);
  return scroll;
}

/** The ways on which the app sends a finger's place ahead over that node. */
async function openWaysOver(arrange: () => Node): Promise<string[]> {
  const open: string[] = [];
  for (const [way, x, y] of [
    ["up", 0, -30],
    ["down", 0, 30],
    ["left", -30, 0],
    ["right", 30, 0],
  ] as const) {
    document.body.innerHTML = "";
    const scroll = await landedOver(
      pageDebugger(arrange(), new Map(), realPage().context),
    );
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
    scrollTop: { value: scrolledTo, writable: true },
    clientWidth: { value: 100 },
    scrollWidth: { configurable: true, value: 100 },
    scrollLeft: { value: 0 },
  });
  return element;
}

const child = (parent: Element): Element =>
  parent.appendChild(document.createElement("div"));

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
      arrange: () => child(scroller(document.body, "", 100)),
    },
    {
      where: "a list at its start",
      open: ["up"],
      arrange: () => child(scroller(document.body, "", 0)),
    },
    {
      where: "a list at its end",
      open: ["down"],
      arrange: () => child(scroller(document.body, "", 400)),
    },
    {
      where: "a contained list at its end, in a list with room",
      open: ["down"],
      arrange: () =>
        child(
          scroller(
            scroller(document.body, "", 100),
            "overscroll-behavior-y: contain",
            400,
          ),
        ),
    },
    {
      where: "a list turned by 180 degrees",
      open: [],
      arrange: () =>
        child(scroller(document.body, `transform: ${HALF_TURN}`, 100)),
    },
    {
      where: "a list in a turned box",
      open: [],
      arrange: () => {
        const turned = child(document.body);
        turned.setAttribute("style", `transform: ${HALF_TURN}`);
        return child(scroller(turned, "", 100));
      },
    },
    {
      where: "an `<iframe>` in a list",
      open: [],
      arrange: () =>
        scroller(document.body, "", 100).appendChild(
          document.createElement("iframe"),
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
        return slider;
      },
    },
    {
      where: "a box that only pans sideways, in a list",
      open: [],
      arrange: () => {
        const sideways = child(scroller(document.body, "", 100));
        sideways.setAttribute("style", "touch-action: pan-x");
        return sideways;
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
        return child(list);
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
        return child(scroller(inner.body, "", 100));
      },
    },
  ])("are $open over $where", async ({ arrange, open }) => {
    await expect(openWaysOver(arrange)).resolves.toEqual(open);
  });

  /** A closed root on `host`, with a list in its middle around what it holds. */
  function listInClosedRoot(host: Element) {
    const root = host.attachShadow({ mode: "closed" });
    const list = scroller(document.body, "", 100);
    root.appendChild(list);
    return { root, list };
  }

  const words = () => document.createTextNode("words");
  const slot = () => document.createElement("slot");

  /**
   * A finger goes up on `host`, the only one its events name, and the app looks
   * its node up. Then `list` scrolls.
   */
  async function scrolledIn(
    host: Element,
    list: Element,
    under: Node,
    hidden: ReadonlyMap<Node, ShadowRoot>,
  ) {
    const page = realPage();
    page.swipe([host, document.body, document], UP);
    const ask = vi.fn(pageDebugger(under, hidden, page.context));
    const scroll = await landedOver(ask);
    list.scrollTop += ON.y;
    list.dispatchEvent(new Event("scroll"));
    return {
      reports: page.reports,
      isOpen: scroll.shareAhead(0, -30, 30, 0) !== null,
      calls: ask.mock.calls.filter(
        ([method]) => method === "Runtime.callFunctionOn",
      ).length,
    };
  }

  it("finds the ways of a list inside a closed root, and hears it, by one call for a finger inside too", async () => {
    const host = child(document.body);
    const { list } = listInClosedRoot(host);

    await expect(
      scrolledIn(host, list, child(list), new Map()),
    ).resolves.toEqual({ reports: [LANDED, SCROLL], isOpen: true, calls: 1 });
  });

  it("finds the ways of a list inside a closed root, and hears it, by a second call for text slotted into it", async () => {
    const host = child(document.body);
    const { root, list } = listInClosedRoot(host);
    list.appendChild(slot());
    const under = host.appendChild(words());

    await expect(
      scrolledIn(host, list, under, new Map([[host, root]])),
    ).resolves.toEqual({ reports: [LANDED, SCROLL], isOpen: true, calls: 2 });
  });

  it("finds the ways of a list around text in an element with a root of Chromium's own", async () => {
    const host = child(scroller(document.body, "", 100));
    // A stand-in: no script can make such a root, and Chromium calls it closed too.
    Object.defineProperty(host, "localName", { value: "marquee" });
    const root = host.attachShadow({ mode: "closed" });
    root.appendChild(document.createElement("div")).appendChild(slot());
    const under = host.appendChild(words());

    const scroll = await landedOver(
      pageDebugger(under, new Map([[host, root]]), realPage().context),
    );

    expect(scroll.shareAhead(0, -30, 30, 0)).not.toBeNull();
  });

  it("finds the ways of a list inside a closed root by a third call when another closed root hands its slot on to it", async () => {
    const outer = child(document.body);
    const outerRoot = outer.attachShadow({ mode: "closed" });
    const inner = child(document.body);
    outerRoot.appendChild(inner).appendChild(slot());
    const { root: innerRoot, list } = listInClosedRoot(inner);
    list.appendChild(slot());
    const under = outer.appendChild(words());

    await expect(
      scrolledIn(
        outer,
        list,
        under,
        new Map([
          [outer, outerRoot],
          [inner, innerRoot],
        ]),
      ),
    ).resolves.toEqual({ reports: [LANDED, SCROLL], isOpen: true, calls: 3 });
  });

  it.each([
    {
      what: "has no slot for the finger's node",
      hasSlot: false,
      isGone: false,
    },
    { what: "can't be looked up", hasSlot: true, isGone: true },
  ])(
    "gives no ways over a list around a closed root that $what",
    async ({ hasSlot, isGone }) => {
      const host = child(scroller(document.body, "", 100));
      const root = host.attachShadow({ mode: "closed" });
      if (hasSlot) root.appendChild(slot());
      const under = host.appendChild(words());
      const ask = pageDebugger(
        under,
        new Map([[host, root]]),
        realPage().context,
      );

      const scroll = await landedOver((method, params) =>
        isGone && method === "DOM.resolveNode" && params["backendNodeId"] !== 1
          ? Promise.reject(new Error("No node with given id found"))
          : ask(method, params),
      );

      expect(scroll.shareAhead(0, -30, 30, 0)).toBeNull();
    },
  );

  it("lets a step past the slop wait for Chromium where the page tells its ways before the landing", async () => {
    const under = child(scroller(document.body, "", 100));
    const scroll = new EmbedScroll(
      pageDebugger(under, new Map(), realPage().context),
      "linux",
    );
    scroll.begin(PAGE, { backendNodeId: 1, frameId: "frame" });
    scroll.tell("touchStart", [at(0, 100, 200)], 1, 2);
    await vi.advanceTimersByTimeAsync(0);
    const askedAt = performance.now();

    expect(scroll.shareAhead(0, -30, 30, 0)).not.toBeNull();
    const waited = scroll
      .whenAnswered()
      .then(() => performance.now() - askedAt);
    // A busy page reports the finger only with its next frame.
    await vi.advanceTimersByTimeAsync(35);
    report(scroll, ["landed 1000 0", "taken 1000 0"]);

    await expect(waited).resolves.toBe(35);
    expect(scroll.tell("touchMove", [at(0, 100, 170)], 1.02, 2).points).toEqual(
      [at(0, 100, 185)],
    );
  });

  it("knows the ways over a plain list after three answers in a row, on which a step past the slop waits", async () => {
    const FRAME_MS = 35;
    const under = child(scroller(document.body, "", 400));
    const ask = pageDebugger(under, new Map(), realPage().context);
    // A busy page answers once a frame.
    const scroll = new EmbedScroll(async (method, params) => {
      const answer = await ask(method, params);
      await new Promise((resolve) => setTimeout(resolve, FRAME_MS));
      return answer;
    }, "linux");
    scroll.begin(PAGE, { backendNodeId: 1, frameId: "frame" });
    const askedAt = performance.now();

    // The list is at its end, so the step goes as soon as that is known.
    expect(scroll.shareAhead(0, -30, 30, 0)).not.toBeNull();
    const waited = scroll
      .whenAnswered()
      .then(() => performance.now() - askedAt);
    await vi.advanceTimersByTimeAsync(150);

    await expect(waited).resolves.toBe(3 * FRAME_MS);
  });

  const CREATED = "Runtime.executionContextCreated";
  const DESTROYED = "Runtime.executionContextDestroyed";
  const CLEARED = "Runtime.executionContextsCleared";
  /** What Chromium says of a new world. */
  const world = (id: number, name: string, frameId: string) => ({
    context: { id, name, auxData: { frameId, isDefault: name === "" } },
  });
  const scripts = (id: number) => world(id, "traycerEmbedScroll", "frame");

  /** A page whose script's worlds the app hears of, and what it is asked. */
  function toldPage(
    under: Node,
    hidden: ReadonlyMap<Node, ShadowRoot>,
    during: (method: string, count: number, scroll: EmbedScroll) => void,
  ) {
    const asked: string[] = [];
    const ask = pageDebugger(under, hidden, realPage().context);
    const scroll: EmbedScroll = new EmbedScroll(async (method, params) => {
      const on = params["executionContextId"];
      if (method !== "Runtime.releaseObjectGroup")
        asked.push(typeof on === "number" ? `${method} ${on}` : method);
      const answer = await ask(method, params);
      during(method, asked.length, scroll);
      return answer;
    }, "linux");
    const land = async () => {
      asked.length = 0;
      scroll.begin(PAGE, { backendNodeId: 1, frameId: "frame" });
      scroll.tell("touchStart", [at(0, 100, 200)], 1, 2);
      report(scroll, ["landed 1000 0"]);
      await vi.advanceTimersByTimeAsync(0);
      return scroll.shareAhead(0, -30, 30, 0) !== null;
    };
    return { scroll, asked, land };
  }
  const nothing = () => undefined;
  const ASKS = [
    "Page.createIsolatedWorld",
    "DOM.resolveNode 3",
    "Runtime.callFunctionOn",
  ];
  const knows = (id: number) => [
    `DOM.resolveNode ${id}`,
    "Runtime.callFunctionOn",
  ];

  it.each([
    { heard: "nothing", events: [], asked: ASKS },
    {
      heard: "that the script's world is there",
      events: [[CREATED, scripts(7)]],
      asked: knows(7),
    },
    {
      heard: "that it went away",
      events: [
        [CREATED, scripts(7)],
        [DESTROYED, { executionContextId: 7 }],
      ],
      asked: ASKS,
    },
    {
      heard: "that another world went away",
      events: [
        [CREATED, scripts(7)],
        [DESTROYED, { executionContextId: 6 }],
      ],
      asked: knows(7),
    },
    {
      heard: "of a new document in the frame",
      events: [
        [CREATED, scripts(7)],
        [DESTROYED, { executionContextId: 7 }],
        [CREATED, scripts(8)],
      ],
      asked: knows(8),
    },
    {
      heard: "that the page moved to another process",
      events: [
        [CREATED, scripts(7)],
        [CLEARED, {}],
        [CREATED, world(7, "", "frame")],
      ],
      asked: ASKS,
    },
    {
      heard: "of the script's world in another frame",
      events: [[CREATED, world(7, "traycerEmbedScroll", "other")]],
      asked: ASKS,
    },
  ] as const)(
    "are looked up in the script's own world once the app has heard $heard",
    async ({ events, asked }) => {
      const page = toldPage(
        child(scroller(document.body, "", 100)),
        new Map(),
        nothing,
      );
      for (const [method, params] of events)
        page.scroll.noteWorld(method, PAGE, params);

      await expect(page.land()).resolves.toBe(true);

      expect(page.asked).toEqual(asked);
    },
  );

  it.each([
    { left: "the page", leave: (scroll: EmbedScroll) => scroll.forget(PAGE) },
    { left: "every page", leave: (scroll: EmbedScroll) => scroll.forgetAll() },
  ])("are asked for anew once the debugger left $left", async ({ leave }) => {
    const page = toldPage(
      child(scroller(document.body, "", 100)),
      new Map(),
      nothing,
    );
    page.scroll.noteWorld(CREATED, PAGE, scripts(7));
    leave(page.scroll);

    await page.land();

    expect(page.asked).toEqual(ASKS);
  });

  it("asks for the world where it hears of it only after the landing, and not at the next one", async () => {
    const page = toldPage(
      child(scroller(document.body, "", 100)),
      new Map(),
      (method, _count, scroll) => {
        if (method === "Page.createIsolatedWorld")
          scroll.noteWorld(CREATED, PAGE, scripts(3));
      },
    );
    await expect(page.land()).resolves.toBe(true);
    expect(page.asked).toEqual(ASKS);

    await expect(page.land()).resolves.toBe(true);

    expect(page.asked).toEqual(knows(3));
  });

  it.each([
    { leaves: 1, asked: ["DOM.resolveNode 7"] },
    { leaves: 2, asked: knows(7) },
    { leaves: 3, asked: [...knows(7), "DOM.resolveNode 7"] },
    {
      leaves: 4,
      asked: [...knows(7), "DOM.resolveNode 7", "Runtime.callFunctionOn"],
    },
  ])(
    "are unsure, and no closed root is handed on, when the world leaves at answer $leaves",
    async ({ leaves, asked }) => {
      const host = child(scroller(document.body, "", 100));
      const root = host.attachShadow({ mode: "closed" });
      root.appendChild(slot());
      const page = toldPage(
        host.appendChild(words()),
        new Map([[host, root]]),
        (_method, count, scroll) => {
          if (count === leaves) scroll.noteWorld(CLEARED, PAGE, {});
        },
      );
      page.scroll.noteWorld(CREATED, PAGE, scripts(7));

      await expect(page.land()).resolves.toBe(false);

      expect(page.asked).toEqual(asked);
    },
  );
});
