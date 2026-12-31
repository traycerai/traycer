import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const ipc = vi.hoisted(() => ({
  invoke: vi.fn(() => Promise.resolve()),
  sendSync: vi.fn(),
  send: vi.fn(),
  on: vi.fn(),
  off: vi.fn(),
  removeListener: vi.fn(),
}));

vi.mock("electron", () => ({ ipcRenderer: ipc }));

import { BROWSER_GUEST_REGISTRATION_ATTRIBUTE } from "../../ipc-contracts/browser-guest-press-types";
import { RunnerHostInvoke } from "../../ipc-contracts/ipc-channels";
import { buildBrowserViewBridge } from "../browser-view-bridge";

type Pointer = "mouse" | "touch" | "pen";

const LEFT = 0;
const MIDDLE = 1;
const RIGHT = 2;
/** `MouseEvent.buttons` has these, in the order of `button`. */
const HELD = [1, 4, 2] as const;
const AT = { clientX: 30, clientY: 40 };

/** Main's clock and the page's as a press is heard, and how old it is then. */
const NOW = 1_000_000;
const PAGE_NOW = 5_000;
const AGE = 30;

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
  buildBrowserViewBridge();
  spy.mockRestore();
}

/** Dispatches an event of the person's. */
function fire<E extends Event>(target: Element, event: E): E {
  byThePerson.add(event);
  target.dispatchEvent(event);
  return event;
}

function init(button: number, buttons: number): MouseEventInit {
  return { bubbles: true, cancelable: true, button, buttons, ...AT };
}

function down(
  target: Element,
  button: number,
  pointerType: Pointer,
  buttons: number,
): { readonly pointer: Event; readonly mouse: Event } {
  const pointer = fire(
    target,
    new PointerEvent("pointerdown", {
      ...init(button, buttons),
      pointerType,
    }),
  );
  const mouse = fire(
    target,
    new MouseEvent("mousedown", init(button, buttons)),
  );
  return { pointer, mouse };
}

function up(target: Element, button: number, pointerType: Pointer): void {
  fire(
    target,
    new PointerEvent("pointerup", { ...init(button, 0), pointerType }),
  );
  fire(target, new MouseEvent("mouseup", init(button, 0)));
}

function follow(
  target: Element,
  type: "click" | "auxclick" | "dblclick" | "contextmenu",
  button: number,
  buttons: number,
): Event {
  // The mouse's own count their clicks; the menu key's counts none.
  const detail = type === "contextmenu" ? 0 : 1;
  return fire(
    target,
    new MouseEvent(type, { ...init(button, buttons), detail }),
  );
}

/** A whole left click of the mouse's. */
function leftClick(target: Element): void {
  down(target, LEFT, "mouse", HELD[LEFT]);
  up(target, LEFT, "mouse");
  follow(target, "click", LEFT, 0);
}

describe("a press the app's own page gets on a browser tab", () => {
  /** The events the app's listeners heard, in order. */
  let heard: string[] = [];
  let listeners = new AbortController();
  let guest: Element;
  let appButton: HTMLButtonElement;

  const reports = (): unknown[][] => ipc.invoke.mock.calls;

  beforeAll(() => {
    // Once, as the preload does: its listeners stay for the page's life.
    installPreload();
  });

  beforeEach(() => {
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    vi.spyOn(performance, "now").mockReturnValue(PAGE_NOW);
    const wrapper = document.createElement("div");
    wrapper.setAttribute(BROWSER_GUEST_REGISTRATION_ATTRIBUTE, "reg-1");
    guest = document.createElement("webview");
    wrapper.append(guest);
    appButton = document.createElement("button");
    document.body.replaceChildren(wrapper, appButton);
    // A press of the app's own with each button, so no test sees another's.
    for (const button of [LEFT, MIDDLE, RIGHT] as const) {
      down(appButton, button, "mouse", HELD[button]);
      up(appButton, button, "mouse");
    }
    ipc.invoke.mockClear();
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
    vi.restoreAllMocks();
  });

  it("keeps a press on a tab from the app, and reports which tab", () => {
    const onTab = vi.fn();
    for (const type of PRESS_EVENTS) guest.addEventListener(type, onTab);

    const { pointer, mouse } = down(guest, LEFT, "mouse", HELD[LEFT]);
    up(guest, LEFT, "mouse");
    follow(guest, "click", LEFT, 0);

    expect(heard).toEqual([]);
    expect(onTab).not.toHaveBeenCalled();
    // With the pointer's default stopped, no `mousedown` would follow it.
    expect(pointer.defaultPrevented).toBe(false);
    expect(mouse.defaultPrevented).toBe(true);
    expect(reports()).toEqual([
      [
        RunnerHostInvoke.browserViewGuestPressReport,
        {
          button: "left",
          pressedAt: NOW - AGE,
          x: 30,
          y: 40,
          registrationId: "reg-1",
        },
      ],
    ]);
  });

  it("lets a press on anything else pass, and reports it as the app's", () => {
    const { pointer, mouse } = down(appButton, LEFT, "mouse", HELD[LEFT]);
    up(appButton, LEFT, "mouse");
    follow(appButton, "click", LEFT, 0);

    expect(heard).toEqual([
      "pointerdown",
      "mousedown",
      "pointerup",
      "mouseup",
      "click",
    ]);
    expect([pointer.defaultPrevented, mouse.defaultPrevented]).toEqual([
      false,
      false,
    ]);
    expect(reports()).toEqual([
      [
        RunnerHostInvoke.browserViewGuestPressReport,
        {
          button: "left",
          pressedAt: NOW - AGE,
          x: 30,
          y: 40,
          registrationId: null,
        },
      ],
    ]);
  });

  it("lets the app hear the release of a drag of its own that ends over a tab", () => {
    down(appButton, LEFT, "mouse", HELD[LEFT]);
    heard = [];

    up(guest, LEFT, "mouse");

    expect(heard).toEqual(["pointerup", "mouseup"]);
  });

  it("keeps from the app the release of a press on a tab that ends over the app", () => {
    down(guest, LEFT, "mouse", HELD[LEFT]);

    up(appButton, LEFT, "mouse");

    expect(heard).toEqual([]);
  });

  it("keeps a right click's menu and release on a tab from the app", () => {
    down(guest, RIGHT, "mouse", HELD[RIGHT]);
    const menu = follow(guest, "contextmenu", RIGHT, HELD[RIGHT]);
    up(guest, RIGHT, "mouse");
    follow(guest, "auxclick", RIGHT, 0);

    expect(heard).toEqual([]);
    expect(menu.defaultPrevented).toBe(true);
    expect(reports()).toEqual([
      [
        RunnerHostInvoke.browserViewGuestPressReport,
        {
          button: "right",
          pressedAt: NOW - AGE,
          x: 30,
          y: 40,
          registrationId: "reg-1",
        },
      ],
    ]);
  });

  it("keeps a middle click on a tab from the app", () => {
    down(guest, MIDDLE, "mouse", HELD[MIDDLE]);
    up(guest, MIDDLE, "mouse");
    follow(guest, "auxclick", MIDDLE, 0);

    expect(heard).toEqual([]);
    expect(reports()).toEqual([
      [
        RunnerHostInvoke.browserViewGuestPressReport,
        {
          button: "middle",
          pressedAt: NOW - AGE,
          x: 30,
          y: 40,
          registrationId: "reg-1",
        },
      ],
    ]);
  });

  it("keeps a double click on a tab from the app, and passes the keyboard's menu key after it", () => {
    leftClick(guest);
    leftClick(guest);
    follow(guest, "dblclick", LEFT, 0);
    expect(heard).toEqual([]);

    // The menu key names the left button, with none down.
    const menu = follow(appButton, "contextmenu", LEFT, 0);

    expect(heard).toEqual(["contextmenu"]);
    expect(menu.defaultPrevented).toBe(false);
  });

  it("keeps a pen's press on a tab from the app, as it does the mouse's", () => {
    down(guest, LEFT, "pen", HELD[LEFT]);
    up(guest, LEFT, "pen");
    follow(guest, "click", LEFT, 0);

    expect(heard).toEqual([]);
    expect(reports()).toEqual([
      [
        RunnerHostInvoke.browserViewGuestPressReport,
        {
          button: "left",
          pressedAt: NOW - AGE,
          x: 30,
          y: 40,
          registrationId: "reg-1",
        },
      ],
    ]);
  });

  it.each([
    {
      what: "a finger's tap",
      pointerType: "touch",
      button: LEFT,
      buttons: HELD[LEFT],
    },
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
    "stops and reports nothing for $what on a tab",
    ({ pointerType, button, buttons }) => {
      const { pointer, mouse } = down(guest, button, pointerType, buttons);
      up(guest, button, pointerType);
      follow(guest, "click", button, 0);

      expect(heard).toEqual([
        "pointerdown",
        "mousedown",
        "pointerup",
        "mouseup",
        "click",
      ]);
      expect([pointer.defaultPrevented, mouse.defaultPrevented]).toEqual([
        false,
        false,
      ]);
      expect(reports()).toEqual([]);
    },
  );

  it("lets the app hear its own replay of a press on a tab's element, and reports nothing", () => {
    // As the app replays a focus into a tab, to close its menus: untrusted.
    for (const event of [
      new PointerEvent("pointerdown", {
        ...init(LEFT, HELD[LEFT]),
        pointerType: "mouse",
      }),
      new PointerEvent("pointerup", {
        ...init(LEFT, 0),
        pointerType: "mouse",
      }),
      new MouseEvent("click", { ...init(LEFT, 0), detail: 1 }),
    ])
      guest.dispatchEvent(event);

    expect(heard).toEqual(["pointerdown", "pointerup", "click"]);
    expect(reports()).toEqual([]);
  });

  it("reports a press at its `pointerdown`, once, when no `mousedown` follows", () => {
    // The app preventing a `pointerdown`'s default has Chromium send no more.
    appButton.addEventListener("pointerdown", (event) =>
      event.preventDefault(),
    );
    const pointer = fire(
      appButton,
      new PointerEvent("pointerdown", {
        ...init(LEFT, HELD[LEFT]),
        pointerType: "mouse",
      }),
    );
    expect(reports()).toHaveLength(1);

    fire(
      appButton,
      new PointerEvent("pointerup", {
        ...init(LEFT, 0),
        pointerType: "mouse",
      }),
    );

    expect(pointer.defaultPrevented).toBe(true);
    expect(reports()).toEqual([
      [
        RunnerHostInvoke.browserViewGuestPressReport,
        {
          button: "left",
          pressedAt: NOW - AGE,
          x: 30,
          y: 40,
          registrationId: null,
        },
      ],
    ]);
  });

  it("reports a second button pressed while the first is down, which has no `pointerdown`", () => {
    down(appButton, LEFT, "mouse", HELD[LEFT]);
    heard = [];

    const second = fire(
      guest,
      new MouseEvent("mousedown", init(RIGHT, HELD[LEFT] + HELD[RIGHT])),
    );

    expect(heard).toEqual([]);
    expect(second.defaultPrevented).toBe(true);
    expect(reports()).toEqual([
      [
        RunnerHostInvoke.browserViewGuestPressReport,
        {
          button: "left",
          pressedAt: NOW - AGE,
          x: 30,
          y: 40,
          registrationId: null,
        },
      ],
      [
        RunnerHostInvoke.browserViewGuestPressReport,
        {
          button: "right",
          pressedAt: NOW - AGE,
          x: 30,
          y: 40,
          registrationId: "reg-1",
        },
      ],
    ]);
  });

  it("lets the app hear a click from the keyboard after a press on a tab", () => {
    leftClick(guest);

    // A button worked from the keyboard: the person's own, counting no presses.
    fire(appButton, new MouseEvent("click", { ...init(LEFT, 0), detail: 0 }));

    expect(heard).toEqual(["click"]);
  });

  it.each(["touch", "pen"] as const)(
    "lets the app hear a %s tap of its own after a press on a tab",
    (pointerType) => {
      leftClick(guest);

      down(appButton, LEFT, pointerType, HELD[LEFT]);
      up(appButton, LEFT, pointerType);
      follow(appButton, "click", LEFT, 0);

      expect(heard).toEqual([
        "pointerdown",
        "mousedown",
        "pointerup",
        "mouseup",
        "click",
      ]);
    },
  );
});
