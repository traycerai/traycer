import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const ipc = vi.hoisted(() => ({ send: vi.fn(), on: vi.fn() }));

vi.mock("electron", () => ({ ipcRenderer: ipc }));

import { GUEST_FRAME_PRESS_CHANNEL } from "../../ipc-contracts/guest-frame-press-channel";
import {
  GUEST_EMBED_ANSWER_CHANNEL,
  GUEST_EMBED_QUESTION_CHANNEL,
  type GuestEmbedAgain,
  type GuestEmbedPlace,
} from "../../ipc-contracts/guest-embed-channel";
import {
  GUEST_FRAMES_KEY,
  type GuestFrames,
} from "../../ipc-contracts/guest-frames";
import {
  findAt,
  layOutFrame,
  transformFrame,
  zoomPage,
  type InverseMatrix,
} from "../../ipc-contracts/__tests__/guest-frame-layout";
import {
  answerEmbedQuestions,
  claimFramePresses,
  offerGuestFrames,
} from "../guest-frame-presses";

type Pointer = "mouse" | "touch" | "pen";

const LEFT = 0;
const MIDDLE = 1;
const RIGHT = 2;
/** `MouseEvent.buttons` has these, in the order of `button`. */
const HELD = [1, 4, 2] as const;

/** Main's clock and the page's as a press is heard, and how old it is then. */
const NOW = 1_000_000;
const PAGE_NOW = 5_000;
const AGE = 30;

/** On the content of a frame laid out by `layOutFrame`. */
const INSIDE = { clientX: 200, clientY: 150 };

const PRESS_EVENTS = [
  "pointerdown",
  "mousedown",
  "pointerup",
  "mouseup",
  "click",
  "auxclick",
  "dblclick",
  "contextmenu",
] as const;

interface At {
  readonly clientX: number;
  readonly clientY: number;
}

/** The events dispatched here that stand for the person's own. */
const byThePerson = new WeakSet<Event>();

/**
 * `event` as the browser would mark the person's, made `AGE` ago. jsdom marks
 * every dispatched event untrusted and lets nobody redefine that on the event
 * itself, and stamps it by another clock than a browser does.
 */
function asTrusted(event: Event): Event {
  return new Proxy(event, {
    get(target, key) {
      if (key === "isTrusted") return true;
      if (key === "timeStamp") return PAGE_NOW - AGE;
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/**
 * Has every listener the preload adds to the window hear the person's events as
 * trusted ones.
 */
function installPreload(): void {
  const add = window.addEventListener.bind(window);
  const spy = vi
    .spyOn(window, "addEventListener")
    .mockImplementation((type, listener, options) => {
      if (typeof listener !== "function")
        throw new Error("The preload was to listen with a function.");
      add(
        type,
        (event) => listener(byThePerson.has(event) ? asTrusted(event) : event),
        options,
      );
    });
  claimFramePresses();
  spy.mockRestore();
}

/** Dispatches an event of the person's. */
function fire<E extends Event>(target: Element, event: E): E {
  byThePerson.add(event);
  target.dispatchEvent(event);
  return event;
}

function init(button: number, buttons: number, at: At): MouseEventInit {
  return {
    bubbles: true,
    cancelable: true,
    composed: true,
    button,
    buttons,
    ...at,
  };
}

function down(
  target: Element,
  button: number,
  pointerType: Pointer,
  buttons: number,
  at: At,
): { readonly pointer: Event; readonly mouse: Event } {
  const pointer = fire(
    target,
    new PointerEvent("pointerdown", {
      ...init(button, buttons, at),
      pointerType,
    }),
  );
  const mouse = fire(
    target,
    new MouseEvent("mousedown", { ...init(button, buttons, at), detail: 1 }),
  );
  return { pointer, mouse };
}

function up(
  target: Element,
  button: number,
  pointerType: Pointer,
  at: At,
): void {
  fire(
    target,
    new PointerEvent("pointerup", { ...init(button, 0, at), pointerType }),
  );
  fire(target, new MouseEvent("mouseup", init(button, 0, at)));
}

function follow(
  target: Element,
  type: "click" | "auxclick" | "dblclick" | "contextmenu",
  button: number,
  buttons: number,
  at: At,
): Event {
  return fire(
    target,
    new MouseEvent(type, { ...init(button, buttons, at), detail: 1 }),
  );
}

/** Turned a quarter clockwise, into a box 200 wide and 300 high. */
const TURNED = {
  box: new DOMRect(100, 50, 200, 300),
  matrix: [0, 1, -50, -1, 0, 300, 0, 0],
} as const;

/** An iframe in `parent`, drawn at `scale`. */
function frameIn(
  parent: Element | ShadowRoot,
  scale: number,
): HTMLIFrameElement {
  const frame = document.createElement("iframe");
  parent.append(frame);
  layOutFrame(frame, scale);
  return frame;
}

function isGuestFrames(value: unknown): value is GuestFrames {
  return (
    typeof value === "object" &&
    value !== null &&
    "question" in value &&
    typeof value.question === "string" &&
    "isFrameAt" in value &&
    typeof value.isFrameAt === "function"
  );
}

/** What the preload offers main, as main's scripts find it. */
function guestFrames(): GuestFrames {
  const offered: unknown = Reflect.get(globalThis, GUEST_FRAMES_KEY);
  if (!isGuestFrames(offered))
    throw new Error("The preload offered main nothing.");
  return offered;
}

describe("a press the tab's page gets on an embedded page", () => {
  /** The events the page's listeners heard, in order. */
  let heard: string[] = [];
  let listeners = new AbortController();
  let frame: HTMLIFrameElement;
  let plain: Element;

  const reports = (): unknown[][] => ipc.send.mock.calls;

  const report = (
    button: "left" | "middle" | "right",
    x: number,
    y: number,
  ): unknown[] => [
    GUEST_FRAME_PRESS_CHANNEL,
    { button, pressedAt: NOW - AGE, x, y },
  ];

  beforeAll(() => {
    // Once, as the preload does: its listeners stay for the page's life.
    installPreload();
    offerGuestFrames();
  });

  beforeEach(() => {
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    vi.spyOn(performance, "now").mockReturnValue(PAGE_NOW);
    plain = document.createElement("div");
    document.body.replaceChildren(plain);
    frame = frameIn(document.body, 1);
    // A press of the page's own with each button, so no test sees another's.
    for (const button of [LEFT, MIDDLE, RIGHT] as const) {
      down(plain, button, "mouse", HELD[button], INSIDE);
      up(plain, button, "mouse", INSIDE);
    }
    ipc.send.mockClear();
    heard = [];
    listeners = new AbortController();
    // Added after the preload's, on the window itself and further in.
    for (const type of PRESS_EVENTS) {
      window.addEventListener(type, () => heard.push(type), {
        capture: true,
        signal: listeners.signal,
      });
    }
  });

  afterEach(() => {
    listeners.abort();
    Reflect.deleteProperty(document, "elementFromPoint");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each([
    { what: "the mouse", pointerType: "mouse" },
    { what: "a pen", pointerType: "pen" },
  ] as const)(
    "keeps a press of $what on the frame's content, and what follows it, from the page, and reports it once",
    ({ pointerType }) => {
      const onFrame = vi.fn();
      for (const type of PRESS_EVENTS) frame.addEventListener(type, onFrame);

      const { pointer, mouse } = down(
        frame,
        LEFT,
        pointerType,
        HELD[LEFT],
        INSIDE,
      );
      up(frame, LEFT, pointerType, INSIDE);
      follow(frame, "click", LEFT, 0, INSIDE);
      follow(frame, "dblclick", LEFT, 0, INSIDE);

      expect(heard).toEqual([]);
      expect(onFrame).not.toHaveBeenCalled();
      // With the pointer's default stopped, no `mousedown` would follow it.
      expect(pointer.defaultPrevented).toBe(false);
      expect(mouse.defaultPrevented).toBe(true);
      expect(reports()).toEqual([report("left", 200, 150)]);
    },
  );

  it.each([
    { what: "a right click", button: RIGHT, name: "right" },
    { what: "a middle click", button: MIDDLE, name: "middle" },
  ] as const)(
    "keeps $what on the frame's content, its menu and its release from the page",
    ({ button, name }) => {
      down(frame, button, "mouse", HELD[button], INSIDE);
      const menu = follow(frame, "contextmenu", button, HELD[button], INSIDE);
      up(frame, button, "mouse", INSIDE);
      follow(frame, "auxclick", button, 0, INSIDE);

      expect(heard).toEqual([]);
      expect(menu.defaultPrevented).toBe(true);
      expect(reports()).toEqual([report(name, 200, 150)]);
    },
  );

  it("keeps a press on a frame in an open shadow root from the page", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const inShadow = frameIn(host.attachShadow({ mode: "open" }), 1);

    down(inShadow, LEFT, "mouse", HELD[LEFT], INSIDE);
    up(inShadow, LEFT, "mouse", INSIDE);

    expect(heard).toEqual([]);
    expect(reports()).toEqual([report("left", 200, 150)]);
  });

  it.each([
    { where: "the first point of its content", clientX: 115, clientY: 65 },
    { where: "the last point of its content", clientX: 384, clientY: 234 },
  ])("counts $where as the embedded page's", ({ clientX, clientY }) => {
    down(frame, LEFT, "mouse", HELD[LEFT], { clientX, clientY });

    expect(heard).toEqual([]);
    expect(reports()).toEqual([report("left", clientX, clientY)]);
  });

  it.each([
    { where: "its left border", clientX: 102, clientY: 150 },
    { where: "its left padding", clientX: 114, clientY: 150 },
    { where: "its top padding", clientX: 200, clientY: 64 },
    { where: "its right padding", clientX: 385, clientY: 150 },
    { where: "its bottom padding", clientX: 200, clientY: 235 },
  ])("leaves a press on $where to the page", ({ clientX, clientY }) => {
    const at = { clientX, clientY };

    const { mouse } = down(frame, LEFT, "mouse", HELD[LEFT], at);
    up(frame, LEFT, "mouse", at);
    follow(frame, "click", LEFT, 0, at);

    expect(heard).toEqual([
      "pointerdown",
      "mousedown",
      "pointerup",
      "mouseup",
      "click",
    ]);
    expect(mouse.defaultPrevented).toBe(false);
    expect(reports()).toEqual([]);
  });

  it("finds the content of a frame that a transform draws at half its size", () => {
    const small = frameIn(document.body, 0.5);
    // Inside its content as drawn: 16 of the frame's own from its left edge.
    down(small, LEFT, "mouse", HELD[LEFT], { clientX: 108, clientY: 80 });
    expect(heard).toEqual([]);
    up(small, LEFT, "mouse", { clientX: 108, clientY: 80 });

    // On its right padding as drawn, though inside the box at full size.
    down(small, LEFT, "mouse", HELD[LEFT], { clientX: 245, clientY: 80 });

    expect(heard).toEqual(["pointerdown", "mousedown"]);
    expect(reports()).toEqual([report("left", 108, 80)]);
  });

  it("counts the content of a turned frame as the embedded page's, and its border as the page's around it", () => {
    transformFrame(frame, TURNED.box, TURNED.matrix);

    // 2 of the frame's own pixels below its top edge, which is at the right.
    down(frame, LEFT, "mouse", HELD[LEFT], { clientX: 298, clientY: 200 });
    up(frame, LEFT, "mouse", { clientX: 298, clientY: 200 });
    expect(heard).toEqual(["pointerdown", "mousedown", "pointerup", "mouseup"]);
    expect(reports()).toEqual([]);
    heard = [];

    down(frame, LEFT, "mouse", HELD[LEFT], { clientX: 284, clientY: 200 });

    expect(heard).toEqual([]);
    expect(reports()).toEqual([report("left", 284, 200)]);
  });

  it("tells the content of a frame from its border on a page the desktop has zoomed", () => {
    zoomPage(1.25);

    // On its right padding.
    down(frame, LEFT, "mouse", HELD[LEFT], { clientX: 390, clientY: 150 });
    up(frame, LEFT, "mouse", { clientX: 390, clientY: 150 });
    expect(heard).toEqual(["pointerdown", "mousedown", "pointerup", "mouseup"]);
    expect(reports()).toEqual([]);
    heard = [];

    // Just inside its content's first corner.
    down(frame, LEFT, "mouse", HELD[LEFT], { clientX: 120, clientY: 70 });

    expect(heard).toEqual([]);
    expect(reports()).toEqual([report("left", 120, 70)]);
  });

  it.each([
    { what: "a finger's tap", pointerType: "touch", button: LEFT, buttons: 1 },
    {
      what: "a press with no button",
      pointerType: "mouse",
      button: LEFT,
      buttons: 0,
    },
    { what: "the back button", pointerType: "mouse", button: 3, buttons: 8 },
    {
      what: "the forward button",
      pointerType: "mouse",
      button: 4,
      buttons: 16,
    },
  ] as const)(
    "leaves $what on the frame to the page",
    ({ pointerType, button, buttons }) => {
      down(frame, button, pointerType, buttons, INSIDE);
      up(frame, button, pointerType, INSIDE);
      follow(frame, "click", button, 0, INSIDE);

      expect(heard).toEqual([
        "pointerdown",
        "mousedown",
        "pointerup",
        "mouseup",
        "click",
      ]);
      expect(reports()).toEqual([]);
    },
  );

  it("leaves a press on another element to the page", () => {
    down(plain, LEFT, "mouse", HELD[LEFT], INSIDE);
    up(plain, LEFT, "mouse", INSIDE);
    follow(plain, "click", LEFT, 0, INSIDE);

    expect(heard).toEqual([
      "pointerdown",
      "mousedown",
      "pointerup",
      "mouseup",
      "click",
    ]);
    expect(reports()).toEqual([]);
  });

  it("leaves a press the page makes itself on the frame to the page", () => {
    for (const event of [
      new PointerEvent("pointerdown", {
        ...init(LEFT, HELD[LEFT], INSIDE),
        pointerType: "mouse",
      }),
      new MouseEvent("mousedown", init(LEFT, HELD[LEFT], INSIDE)),
      new MouseEvent("click", { ...init(LEFT, 0, INSIDE), detail: 1 }),
    ])
      frame.dispatchEvent(event);

    expect(heard).toEqual(["pointerdown", "mousedown", "click"]);
    expect(reports()).toEqual([]);
  });

  it("leaves a second button pressed over the frame, while the first is down, to the page", () => {
    down(plain, LEFT, "mouse", HELD[LEFT], INSIDE);

    // It has no `pointerdown`, and goes where the first one went.
    const second = fire(
      frame,
      new MouseEvent(
        "mousedown",
        init(RIGHT, HELD[LEFT] + HELD[RIGHT], INSIDE),
      ),
    );

    expect(heard).toEqual(["pointerdown", "mousedown", "mousedown"]);
    expect(second.defaultPrevented).toBe(false);
    expect(reports()).toEqual([]);
  });

  it("keeps a right press that joins a left one on the frame from the page, and reports it", () => {
    down(frame, LEFT, "mouse", HELD[LEFT], INSIDE);
    const both = HELD[LEFT] + HELD[RIGHT];

    // It has no `pointerdown`.
    const second = fire(
      frame,
      new MouseEvent("mousedown", {
        ...init(RIGHT, both, INSIDE),
        detail: 1,
      }),
    );
    const menu = follow(frame, "contextmenu", RIGHT, both, INSIDE);
    fire(frame, new MouseEvent("mouseup", init(RIGHT, HELD[LEFT], INSIDE)));
    follow(frame, "auxclick", RIGHT, HELD[LEFT], INSIDE);

    expect(heard).toEqual([]);
    expect(second.defaultPrevented).toBe(true);
    expect(menu.defaultPrevented).toBe(true);
    expect(reports()).toEqual([
      report("left", 200, 150),
      report("right", 200, 150),
    ]);
  });

  it.each([
    {
      where: "off the frame",
      on: (): Element => plain,
      heardAfter: ["pointerdown", "mousedown"],
      reported: 0,
    },
    {
      where: "on the frame",
      on: (): Element => frame,
      heardAfter: [],
      reported: 1,
    },
  ])(
    "judges a right press alone $where by its own place, after a left press on the frame whose release was never heard",
    ({ on, heardAfter, reported }) => {
      down(frame, LEFT, "mouse", HELD[LEFT], INSIDE);
      ipc.send.mockClear();

      down(on(), RIGHT, "mouse", HELD[RIGHT], INSIDE);

      expect(heard).toEqual(heardAfter);
      expect(reports()).toHaveLength(reported);
    },
  );

  it("lets the page hear the release of a drag of its own that ends over the frame", () => {
    down(plain, LEFT, "mouse", HELD[LEFT], INSIDE);
    heard = [];

    up(frame, LEFT, "mouse", INSIDE);

    expect(heard).toEqual(["pointerup", "mouseup"]);
  });

  it("reports the point as the window draws a pinch-zoomed page", () => {
    vi.stubGlobal("visualViewport", {
      scale: 2,
      offsetLeft: 30,
      offsetTop: 20,
    });

    down(frame, LEFT, "mouse", HELD[LEFT], INSIDE);

    expect(reports()).toEqual([report("left", 340, 260)]);
  });

  /**
   * Cancels the preload's question, as a listener in a closed root does, and
   * returns the points it asked about.
   */
  function cancelTheQuestion(): unknown[] {
    const asked: unknown[] = [];
    window.addEventListener(
      guestFrames().question,
      (event) => {
        if (event instanceof CustomEvent) asked.push(event.detail);
        event.preventDefault();
      },
      { signal: listeners.signal },
    );
    return asked;
  }

  it("claims a press on another element when the question about its point is cancelled", () => {
    vi.stubGlobal("visualViewport", {
      scale: 2,
      offsetLeft: 30,
      offsetTop: 20,
    });
    const asked = cancelTheQuestion();

    const { mouse } = down(plain, LEFT, "mouse", HELD[LEFT], INSIDE);

    expect(heard).toEqual([]);
    expect(mouse.defaultPrevented).toBe(true);
    // Asked in the page's own pixels, and reported as the window draws it.
    expect(asked).toEqual([{ x: 200, y: 150 }]);
    expect(reports()).toEqual([report("left", 340, 260)]);
  });

  it("asks nothing about a press on a frame element's border", () => {
    const asked = cancelTheQuestion();

    down(frame, LEFT, "mouse", HELD[LEFT], { clientX: 102, clientY: 150 });

    expect(asked).toEqual([]);
  });

  it.each(["iframe", "frame"])(
    "tells main that an %s in an open shadow root holds an embedded page",
    (name) => {
      const host = document.createElement("div");
      document.body.append(host);
      const shadow = host.attachShadow({ mode: "open" });
      const inShadow = document.createElement(name);
      shadow.append(inShadow);
      layOutFrame(inShadow, 1);
      findAt(document, host, 200, 150);
      findAt(shadow, inShadow, 200, 150);

      expect(guestFrames().isFrameAt(200, 150)).toBe(true);
    },
  );

  it("tells main what the question says about an element that is no frame", () => {
    findAt(document, plain, 200, 150);
    expect(guestFrames().isFrameAt(200, 150)).toBe(false);

    cancelTheQuestion();

    expect(guestFrames().isFrameAt(200, 150)).toBe(true);
  });

  it("looks where main's point is on a pinch-zoomed page", () => {
    vi.stubGlobal("visualViewport", {
      scale: 2,
      offsetLeft: 30,
      offsetTop: 20,
    });
    findAt(document, frame, 200, 150);

    expect(guestFrames().isFrameAt(340, 260)).toBe(true);
  });
});

describe("what the preload tells main a finger would land on", () => {
  /** The page as the person's zoom has it, moved inside its layout. */
  const VIEW = { offsetLeft: 100, offsetTop: 40, scale: 2 };
  /** In the visual viewport; on the frame only with its offset counted. */
  const AT = { x: 50, y: 50 };

  /** The one iframe of the page, laid out unscaled. */
  const UNSCALED: GuestEmbedPlace = {
    index: 0,
    count: 1,
    origin: { x: -15, y: -25 },
    perX: { x: 1, y: 0 },
    perY: { x: 0, y: 1 },
    pageScale: 2,
  };

  /** The same iframe drawn at half its size. */
  const HALVED: GuestEmbedPlace = {
    ...UNSCALED,
    origin: { x: -15, y: -35 },
    perX: { x: 2, y: 0 },
    perY: { x: 0, y: 2 },
  };

  const near = (x: number, y: number) => ({
    x: expect.closeTo(x, 6),
    y: expect.closeTo(y, 6),
  });

  let ask: (event: unknown, question: unknown) => void;

  /**
   * Has the window list the iframes of its document, those in shadow roots left
   * out, as a browser does. jsdom's list holds other objects than the iframes'
   * `contentWindow`.
   */
  function listFramesInWindow(): void {
    const frames = [...document.querySelectorAll("iframe")];
    vi.stubGlobal("length", frames.length);
    frames.forEach((frame, at) =>
      vi.stubGlobal(String(at), frame.contentWindow),
    );
  }

  beforeAll(() => {
    answerEmbedQuestions();
    const listened = ipc.on.mock.calls.find(
      ([channel]) => channel === GUEST_EMBED_QUESTION_CHANNEL,
    );
    ask = listened?.[1];
  });

  afterEach(() => {
    Reflect.deleteProperty(document, "elementFromPoint");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each([
    {
      what: "an iframe it can read",
      isReadable: true,
      hasNestedEmbed: false,
      isEmbed: false,
    },
    {
      what: "an iframe it cannot read",
      isReadable: false,
      hasNestedEmbed: false,
      isEmbed: true,
    },
    // Nothing in the iframe's document tells the preload of that page: a frame
    // in a closed shadow root is listed for main alone.
    {
      what: "an iframe it can read that holds another site's page",
      isReadable: true,
      hasNestedEmbed: true,
      isEmbed: true,
    },
  ])("says that $what is an embed: $isEmbed", (row) => {
    const { isReadable, hasNestedEmbed, isEmbed } = row;
    document.body.replaceChildren();
    const frame = frameIn(document.body, 1);
    if (!isReadable)
      Object.defineProperty(frame, "contentDocument", { value: null });
    findAt(document, frame, AT.x + VIEW.offsetLeft, AT.y + VIEW.offsetTop);
    vi.stubGlobal("visualViewport", VIEW);
    listFramesInWindow();
    ipc.send.mockClear();

    ask({}, { id: "question-1", hasNestedEmbed, again: null, ...AT });

    expect(ipc.send.mock.calls).toEqual([
      [
        GUEST_EMBED_ANSWER_CHANNEL,
        { id: "question-1", isEmbed, place: isEmbed ? UNSCALED : null },
      ],
    ]);
  });

  it.each([true, false])(
    "says that a point beside every iframe is no embed, with a nested page: %s",
    (hasNestedEmbed) => {
      const plain = document.createElement("div");
      document.body.replaceChildren(plain);
      frameIn(document.body, 1);
      findAt(document, plain, AT.x + VIEW.offsetLeft, AT.y + VIEW.offsetTop);
      vi.stubGlobal("visualViewport", VIEW);
      ipc.send.mockClear();

      ask({}, { id: "question-1", hasNestedEmbed, again: null, ...AT });

      expect(ipc.send.mock.calls).toEqual([
        [
          GUEST_EMBED_ANSWER_CHANNEL,
          { id: "question-1", isEmbed: false, place: null },
        ],
      ]);
    },
  );

  /** An iframe the preload cannot read, under the point. */
  function unreadableUnderPoint(
    parent: Element | ShadowRoot,
    scale: number,
  ): HTMLElement {
    const frame = frameIn(parent, scale);
    Object.defineProperty(frame, "contentDocument", { value: null });
    findAt(document, frame, AT.x + VIEW.offsetLeft, AT.y + VIEW.offsetTop);
    vi.stubGlobal("visualViewport", VIEW);
    return frame;
  }

  /** What the preload answers to the question `id`. */
  function answerTo(id: string, again: GuestEmbedAgain | null): unknown {
    listFramesInWindow();
    ipc.send.mockClear();
    ask({}, { id, hasNestedEmbed: false, again, ...AT });
    return ipc.send.mock.calls[0]?.[1];
  }

  it("tells where the content of an iframe it cannot read is drawn, and which of the window's frames it is", () => {
    document.body.replaceChildren();
    frameIn(document.body, 1);
    unreadableUnderPoint(document.body, 0.5);
    frameIn(document.body, 1);

    expect(answerTo("question-1", null)).toEqual({
      id: "question-1",
      isEmbed: true,
      place: {
        ...HALVED,
        index: 1,
        count: 3,
      },
    });
  });

  it.each<{
    readonly how: string;
    readonly box: DOMRect;
    readonly matrix: InverseMatrix;
    readonly origin: readonly [number, number];
    readonly perX: readonly [number, number];
    readonly perY: readonly [number, number];
  }>([
    {
      how: "turned",
      ...TURNED,
      origin: [-25, 185],
      perX: [0, -1],
      perY: [1, 0],
    },
    {
      how: "mirrored",
      box: new DOMRect(100, 50, 300, 200),
      matrix: [-1, 0, 400, 0, 1, -50, 0, 0],
      origin: [285, -25],
      perX: [-1, 0],
      perY: [0, 1],
    },
    {
      how: "slanted",
      box: new DOMRect(100, 50, 400, 200),
      matrix: [1, -0.5, -75, 0, 1, -50, 0, 0],
      origin: [-10, -25],
      perX: [1, 0],
      perY: [-0.5, 1],
    },
  ])(
    "gives the place of an iframe that is $how, also from later on",
    ({ box, matrix, origin, perX, perY }) => {
      document.body.replaceChildren();
      const frame = unreadableUnderPoint(document.body, 1);
      transformFrame(frame, box, matrix);
      const placed = {
        isEmbed: true,
        place: {
          ...UNSCALED,
          origin: near(...origin),
          perX: near(...perX),
          perY: near(...perY),
        },
      };

      expect(answerTo("question-1", null)).toEqual({
        id: "question-1",
        ...placed,
      });
      expect(
        answerTo("question-2", { id: "question-1", mayHaveScrolled: false }),
      ).toEqual({ id: "question-2", ...placed });
    },
  );

  it("tells the same place on a page the desktop has zoomed", () => {
    document.body.replaceChildren();
    unreadableUnderPoint(document.body, 1);
    zoomPage(1.25);

    expect(answerTo("question-1", null)).toMatchObject({
      place: {
        ...UNSCALED,
        origin: near(-15, -25),
        perX: near(1, 0),
        perY: near(0, 1),
      },
    });
  });

  it("takes the border, the padding and the CSS zoom off the place", () => {
    document.body.replaceChildren();
    // Zoomed to twice its size: its box grows, its own pixels do not.
    const frame = unreadableUnderPoint(document.body, 2);
    Object.defineProperty(frame, "currentCSSZoom", { value: 2 });

    expect(answerTo("question-1", null)).toMatchObject({
      place: {
        origin: { x: -15, y: -20 },
        perX: { x: 0.5, y: 0 },
        perY: { x: 0, y: 0.5 },
      },
    });
  });

  it.each<{
    readonly how: string;
    readonly box: DOMRect;
    readonly matrix: InverseMatrix;
  }>([
    {
      how: "in perspective",
      box: new DOMRect(100, 50, 300, 200),
      matrix: [1, 0, -100, 0, 1, -50, 0.001, 0],
    },
    {
      how: "drawn with no width",
      box: new DOMRect(100, 50, 0, 200),
      matrix: [1, 0, -100, 0, 1, -50, 0, 0],
    },
    {
      how: "drawn with no height",
      box: new DOMRect(100, 50, 300, 0),
      matrix: [1, 0, -100, 0, 1, -50, 0, 0],
    },
  ])("gives no place for an iframe that is $how", ({ box, matrix }) => {
    document.body.replaceChildren();
    const frame = unreadableUnderPoint(document.body, 1);
    answerTo("question-1", null);

    transformFrame(frame, box, matrix);

    expect(
      answerTo("question-2", { id: "question-1", mayHaveScrolled: false }),
    ).toEqual({ id: "question-2", isEmbed: true, place: null });
  });

  it("lets the page hear nothing of how it finds a place, even with the names it used before", () => {
    document.body.replaceChildren();
    const frame = unreadableUnderPoint(document.body, 1);
    const sent = vi.spyOn(frame, "dispatchEvent");
    answerTo("question-1", null);
    const before = sent.mock.calls.map(([event]) => event);
    expect(before.length).toBeGreaterThan(0);
    const heard = vi.fn();
    const listeners = new AbortController();
    for (const { type } of before)
      for (const capture of [true, false])
        window.addEventListener(type, heard, {
          capture,
          signal: listeners.signal,
        });
    sent.mockClear();

    answerTo("question-2", null);

    listeners.abort();
    const events = sent.mock.calls.map(([event]) => event);
    expect(events.length).toBeGreaterThan(0);
    expect(heard).not.toHaveBeenCalled();
    expect(events.filter(({ bubbles }) => bubbles)).toEqual([]);
  });

  it("gives no place for an iframe in a shadow root, which the window does not list", () => {
    const host = document.createElement("div");
    document.body.replaceChildren(host);
    const shadow = host.attachShadow({ mode: "open" });
    const frame = unreadableUnderPoint(shadow, 1);
    findAt(document, host, AT.x + VIEW.offsetLeft, AT.y + VIEW.offsetTop);
    findAt(shadow, frame, AT.x + VIEW.offsetLeft, AT.y + VIEW.offsetTop);

    expect(answerTo("question-1", null)).toEqual({
      id: "question-1",
      isEmbed: true,
      place: null,
    });
  });

  it("tells where the iframe of an earlier question is now, though the point is on something else", () => {
    const plain = document.createElement("div");
    document.body.replaceChildren(plain);
    const frame = unreadableUnderPoint(document.body, 1);
    answerTo("question-1", null);

    layOutFrame(frame, 0.5);
    findAt(document, plain, AT.x + VIEW.offsetLeft, AT.y + VIEW.offsetTop);

    expect(
      answerTo("question-2", { id: "question-1", mayHaveScrolled: false }),
    ).toEqual({
      id: "question-2",
      isEmbed: true,
      place: HALVED,
    });
  });

  it("tells where the iframe is only two frames later when asked again after a finger may have scrolled the page", () => {
    document.body.replaceChildren();
    const frame = unreadableUnderPoint(document.body, 1);
    answerTo("question-1", null);
    const drawn: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (draw: FrameRequestCallback) =>
      drawn.push(draw),
    );
    const drawFrame = (): void => {
      for (const draw of drawn.splice(0)) draw(0);
    };

    answerTo("question-2", { id: "question-1", mayHaveScrolled: true });
    expect(ipc.send).not.toHaveBeenCalled();
    layOutFrame(frame, 0.5);
    drawFrame();
    expect(ipc.send).not.toHaveBeenCalled();
    drawFrame();

    expect(ipc.send.mock.calls).toEqual([
      [
        GUEST_EMBED_ANSWER_CHANNEL,
        {
          id: "question-2",
          isEmbed: true,
          place: HALVED,
        },
      ],
    ]);
  });

  it("gives no place when asked again for an iframe that moved on a page zoomed in", () => {
    document.body.replaceChildren();
    const frame = unreadableUnderPoint(document.body, 1);
    vi.stubGlobal("visualViewport", { ...VIEW, width: 200 });
    vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(
      400,
    );
    answerTo("question-1", null);

    expect(
      answerTo("question-2", { id: "question-1", mayHaveScrolled: false }),
    ).toEqual({
      id: "question-2",
      isEmbed: true,
      place: UNSCALED,
    });

    layOutFrame(frame, 0.5);

    expect(
      answerTo("question-3", { id: "question-1", mayHaveScrolled: false }),
    ).toEqual({
      id: "question-3",
      isEmbed: true,
      place: null,
    });
  });

  /** The frame's content corner, `degrees` turned and `scale` as large. */
  function drawFrom(
    frame: HTMLElement,
    corner: { readonly x: number; readonly y: number },
    scale: number,
    degrees: number,
  ): void {
    const cos = Math.cos((degrees * Math.PI) / 180);
    const sin = Math.sin((degrees * Math.PI) / 180);
    // The content begins 15 of the frame's own pixels inside its border box.
    const drawn = [-15, 285].flatMap((x) =>
      [-15, 185].map((y) => ({
        x: corner.x + scale * (x * cos - y * sin),
        y: corner.y + scale * (x * sin + y * cos),
      })),
    );
    const left = Math.min(...drawn.map(({ x }) => x));
    const top = Math.min(...drawn.map(({ y }) => y));
    transformFrame(
      frame,
      new DOMRect(
        left,
        top,
        Math.max(...drawn.map(({ x }) => x)) - left,
        Math.max(...drawn.map(({ y }) => y)) - top,
      ),
      [
        cos / scale,
        sin / scale,
        15 - (cos * corner.x + sin * corner.y) / scale,
        -sin / scale,
        cos / scale,
        15 - (cos * corner.y - sin * corner.x) / scale,
        0,
        0,
      ],
    );
  }

  const CORNER = { x: 35, y: 40 };

  /**
   * An iframe under the point of a page zoomed in, its content from `CORNER`,
   * turned by `degrees`. The visual viewport is at the window's corner.
   */
  function askedOnZoomedPage(degrees: number): HTMLElement {
    document.body.replaceChildren();
    const frame = unreadableUnderPoint(document.body, 1);
    drawFrom(frame, CORNER, 1, degrees);
    findAt(document, frame, AT.x, AT.y);
    vi.stubGlobal("visualViewport", {
      offsetLeft: 0,
      offsetTop: 0,
      scale: 2,
      width: 200,
    });
    vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(
      400,
    );
    answerTo("question-1", null);
    return frame;
  }

  it.each([
    {
      how: "that only grew, upright",
      before: 0,
      degrees: 0,
      scale: 1.5,
      origin: near(-70 / 3, -80 / 3),
      perX: near(2 / 3, 0),
      perY: near(0, 2 / 3),
    },
    {
      how: "that only grew, turned",
      before: 30,
      degrees: 30,
      scale: 1.5,
      origin: near(
        -(35 * Math.sqrt(3) + 40) / 3,
        -(40 * Math.sqrt(3) - 35) / 3,
      ),
      perX: near(Math.sqrt(3) / 3, -1 / 3),
      perY: near(1 / 3, Math.sqrt(3) / 3),
    },
    {
      how: "that only turned",
      before: 0,
      degrees: 30,
      scale: 1,
      origin: near(
        -(35 * Math.sqrt(3) + 40) / 2,
        -(40 * Math.sqrt(3) - 35) / 2,
      ),
      perX: near(Math.sqrt(3) / 2, -1 / 2),
      perY: near(1 / 2, Math.sqrt(3) / 2),
    },
  ])(
    "tells the new place when asked again for an iframe $how, on a page zoomed in",
    ({ before, degrees, scale, origin, perX, perY }) => {
      const frame = askedOnZoomedPage(before);

      drawFrom(frame, CORNER, scale, degrees);

      expect(
        answerTo("question-2", { id: "question-1", mayHaveScrolled: false }),
      ).toEqual({
        id: "question-2",
        isEmbed: true,
        place: {
          ...UNSCALED,
          origin,
          perX,
          perY,
        },
      });
    },
  );

  it.each([
    { way: "sideways", x: 20, y: 0 },
    { way: "down", x: 0, y: 20 },
  ])(
    "gives no place when asked again for an iframe that moved $way only on a page zoomed in",
    ({ x, y }) => {
      const frame = askedOnZoomedPage(0);

      drawFrom(frame, { x: CORNER.x + x, y: CORNER.y + y }, 1, 0);

      expect(
        answerTo("question-2", { id: "question-1", mayHaveScrolled: false }),
      ).toEqual({ id: "question-2", isEmbed: true, place: null });
    },
  );

  it("gives no place when asked again for an iframe that moved and grew at once on a page zoomed in", () => {
    const frame = askedOnZoomedPage(0);

    // Grown about the window's corner, which leaves `origin` as it was.
    drawFrom(frame, { x: CORNER.x * 1.5, y: CORNER.y * 1.5 }, 1.5, 0);

    expect(
      answerTo("question-2", { id: "question-1", mayHaveScrolled: false }),
    ).toEqual({ id: "question-2", isEmbed: true, place: null });
  });

  it("gives no place when asked again for a question that is not its last first one", () => {
    document.body.replaceChildren();
    unreadableUnderPoint(document.body, 1);
    answerTo("question-1", null);

    expect(
      answerTo("question-3", { id: "question-2", mayHaveScrolled: false }),
    ).toEqual({
      id: "question-3",
      isEmbed: true,
      place: null,
    });
  });
});
