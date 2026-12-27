import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from "vitest";
import type { BrowserViewAgentFocusSignal } from "@traycer-clients/shared/platform/browser-view";
import { FakeBrowserViewBridge } from "../../__tests__/fake-browser-view-bridge";
import { startAgentFocusGuard } from "../agent-focus-guard";
import { defineElectronWebview } from "./electron-webview-definition";

const registrationId = "r1";
const beginSignal = (
  bracketId: string,
): Extract<BrowserViewAgentFocusSignal, { kind: "begin" }> => ({
  kind: "begin",
  bracketId,
  registrationId,
  agentRegistrationIds: [registrationId],
});

function focusMethod(): typeof HTMLElement.prototype.focus {
  return Reflect.get(HTMLElement.prototype, "focus");
}

interface TrustedFocusEvent {
  readonly event: Event;
  stopCalls(): number;
}

interface ObservedFocusEvent {
  readonly target: EventTarget | null;
  readonly type: string;
  readonly trusted: boolean;
}

function trustedFocusEvent(
  type: string,
  target: EventTarget,
): TrustedFocusEvent {
  return focusEvent(type, target, null);
}

function trustedPersonFocusEvent(
  type: string,
  target: EventTarget,
): TrustedFocusEvent {
  return focusEvent(type, target, {});
}

function focusEvent(
  type: string,
  target: EventTarget,
  sourceCapabilities: object | null,
): TrustedFocusEvent {
  let stopCalls = 0;
  const event = new Proxy(new Event(type), {
    get: (nativeEvent, property) => {
      if (property === "isTrusted") return true;
      if (property === "target") return target;
      if (property === "sourceCapabilities" && sourceCapabilities !== null) {
        return sourceCapabilities;
      }
      if (property === "stopImmediatePropagation") {
        return () => {
          stopCalls += 1;
        };
      }
      const value: unknown = Reflect.get(nativeEvent, property);
      if (typeof value !== "function") return value;
      return (...args: unknown[]): unknown =>
        Reflect.apply(value, nativeEvent, args);
    },
  });
  return { event, stopCalls: () => stopCalls };
}

function whenBracketOpens(
  bridge: FakeBrowserViewBridge,
  bracketId: string,
): Promise<void> {
  const reportAgentFocus = bridge.reportAgentFocus.bind(bridge);
  return new Promise((resolve) => {
    const spy = vi
      .spyOn(bridge, "reportAgentFocus")
      .mockImplementation((report) => {
        const result = reportAgentFocus(report);
        if (report.kind === "bracketOpened" && report.bracketId === bracketId) {
          spy.mockRestore();
          resolve();
        }
        return result;
      });
  });
}

function passToAppWhenNotStopped(
  guardHandler: EventListener,
  event: TrustedFocusEvent,
  appListener: EventListener,
): void {
  guardHandler(event.event);
  if (event.stopCalls() === 0) appListener(event.event);
}

describe("startAgentFocusGuard", () => {
  let dispose: (() => void) | null = null;
  let activeElementDescriptor: PropertyDescriptor | undefined;
  let activeElementWasOverridden = false;
  // jsdom does not implement window.focus(), which a reclaim calls.
  let windowFocus!: MockInstance<typeof window.focus>;
  beforeEach(() => {
    windowFocus = vi.spyOn(window, "focus").mockImplementation(() => undefined);
  });
  afterEach(() => {
    windowFocus.mockRestore();
    dispose?.();
    dispose = null;
    vi.restoreAllMocks();
    if (activeElementWasOverridden) {
      if (activeElementDescriptor === undefined) {
        Reflect.deleteProperty(document, "activeElement");
      } else {
        Object.defineProperty(
          document,
          "activeElement",
          activeElementDescriptor,
        );
      }
    }
    activeElementDescriptor = undefined;
    activeElementWasOverridden = false;
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  function setActiveElement(element: Element | null): void {
    if (!activeElementWasOverridden) {
      activeElementDescriptor = Object.getOwnPropertyDescriptor(
        document,
        "activeElement",
      );
      activeElementWasOverridden = true;
    }
    Object.defineProperty(document, "activeElement", {
      configurable: true,
      value: element,
    });
  }

  function setup() {
    const input = document.createElement("input");
    const tile = document.createElement("div");
    tile.dataset.browserGuestRegistration = registrationId;
    tile.dataset.browserGuestState = "presented";
    const webview = document.createElement("webview");
    webview.tabIndex = 0;
    tile.append(webview);
    document.body.append(input, tile);
    input.focus();
    const originalFocus = focusMethod();
    const bridge = new FakeBrowserViewBridge(undefined);
    dispose = startAgentFocusGuard(bridge);
    expect(bridge.agentFocusReports[0]).toEqual({ kind: "guardStarted" });
    return { input, tile, webview, originalFocus, bridge };
  }

  function setupWithGuardHandlers() {
    const guardHandlers = new Map<string, EventListener>();
    const addEventListener = window.addEventListener;
    const addEventListenerSpy = vi
      .spyOn(window, "addEventListener")
      .mockImplementation((type, listener, options) => {
        if (
          options === true &&
          typeof listener === "function" &&
          (type === "blur" ||
            type === "focus" ||
            type === "focusin" ||
            type === "focusout")
        ) {
          guardHandlers.set(type, listener);
        }
        Reflect.apply(addEventListener, window, [type, listener, options]);
      });
    const fixture = setup();
    addEventListenerSpy.mockRestore();
    return { ...fixture, guardHandlers };
  }

  it("hides trusted focus events inside a bracket and restores through end → settle", () => {
    const { input, webview, originalFocus, bridge } = setup();
    const observed: Array<{ type: string; trusted: boolean }> = [];
    const observe = (event: Event): void => {
      observed.push({ type: event.type, trusted: event.isTrusted });
    };
    for (const type of ["blur", "focus", "focusin", "focusout"] as const) {
      window.addEventListener(type, observe, true);
    }
    try {
      bridge.emitAgentFocusSignal(beginSignal("b1"));
      expect(bridge.agentFocusReports).toEqual([
        { kind: "guardStarted" },
        { kind: "bracketOpened", bracketId: "b1" },
      ]);
      Reflect.apply(originalFocus, webview, []);
      expect(observed.filter((event) => event.trusted)).toEqual([]);
      bridge.emitAgentFocusSignal({
        kind: "end",
        bracketId: "b1",
      });
      expect(document.activeElement).toBe(input);
      expect(observed.filter((event) => !event.trusted)).toEqual([]);
    } finally {
      for (const type of ["blur", "focus", "focusin", "focusout"] as const) {
        window.removeEventListener(type, observe, true);
      }
    }
  });

  // jsdom does not model Chromium's remote-frame focus changes or window blur.

  it("reports a held begin before opening it after compositionend", async () => {
    const { bridge } = setup();
    document.dispatchEvent(
      new CompositionEvent("compositionstart", { bubbles: true }),
    );
    bridge.emitAgentFocusSignal(beginSignal("b3"));
    expect(bridge.agentFocusReports).toEqual([
      { kind: "guardStarted" },
      { kind: "bracketHeld", bracketId: "b3" },
    ]);
    const opened = whenBracketOpens(bridge, "b3");
    document.dispatchEvent(
      new CompositionEvent("compositionend", { bubbles: true }),
    );
    await opened;
    expect(bridge.agentFocusReports).toEqual([
      { kind: "guardStarted" },
      { kind: "bracketHeld", bracketId: "b3" },
      { kind: "bracketOpened", bracketId: "b3" },
    ]);
  });

  it("does not open a held bracket after the guard stops", async () => {
    const { bridge } = setup();
    document.dispatchEvent(
      new CompositionEvent("compositionstart", { bubbles: true }),
    );
    bridge.emitAgentFocusSignal(beginSignal("b-stop"));
    expect(bridge.agentFocusReports).toEqual([
      { kind: "guardStarted" },
      { kind: "bracketHeld", bracketId: "b-stop" },
    ]);
    dispose?.();
    dispose = null;
    document.dispatchEvent(
      new CompositionEvent("compositionend", { bubbles: true }),
    );
    await Promise.resolve();
    expect(
      bridge.agentFocusReports.some(
        (report) => report.kind === "bracketOpened",
      ),
    ).toBe(false);
    expect(bridge.agentFocusReports.at(-1)).toEqual({ kind: "guardStopped" });
  });

  it("reports the agent's move back into a tile the person already left", async () => {
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    try {
      const { input, webview, bridge, guardHandlers } =
        setupWithGuardHandlers();
      setActiveElement(webview);
      const focus = vi.spyOn(input, "focus").mockImplementation(() => {
        setActiveElement(input);
      });
      bridge.emitAgentFocusSignal({ kind: "personPress", registrationId });
      bridge.emitAgentFocusSignal(beginSignal("b-left"));
      expect(bridge.agentFocusReports).toContainEqual({
        kind: "bracketOpened",
        bracketId: "b-left",
      });
      expect(
        bridge.agentFocusReports.some(
          (report) => report.kind === "tileTookFocus",
        ),
      ).toBe(false);
      const focusin = guardHandlers.get("focusin");
      if (focusin === undefined)
        throw new Error("missing guard focusin listener");
      focusin(trustedPersonFocusEvent("focusin", input).event);
      const blur = guardHandlers.get("blur");
      if (blur === undefined) throw new Error("missing guard blur listener");
      blur(trustedFocusEvent("blur", window).event);
      expect(bridge.agentFocusReports).toContainEqual({
        kind: "tileTookFocus",
        registrationId,
      });
      await Promise.resolve();
      expect(focus).toHaveBeenCalledTimes(1);
    } finally {
      hasFocus.mockRestore();
    }
  });

  /**
   * A tile whose `<webview>` focuses as Electron's does: a `focus()` of its
   * own moves focus into the guest, and while the window has focus the page's
   * window blur fires inside the call.
   */
  function setupElectronWebview(windowFocused: boolean) {
    const hasFocus = vi
      .spyOn(document, "hasFocus")
      .mockReturnValue(windowFocused);
    const guard: { blur: EventListener | undefined } = { blur: undefined };
    class ElectronWebview extends HTMLElement {
      focus(): void {
        setActiveElement(this);
        if (windowFocused) {
          guard.blur?.(trustedFocusEvent("blur", window).event);
        }
        this.dispatchEvent(new Event("focus"));
      }
    }
    defineElectronWebview(ElectronWebview);
    const fixture = setupWithGuardHandlers();
    guard.blur = fixture.guardHandlers.get("blur");
    Object.setPrototypeOf(fixture.webview, ElectronWebview.prototype);
    return { ...fixture, hasFocus };
  }

  it("marks Electron webview focus as the person's before its synchronous blur", () => {
    const { webview, bridge } = setupElectronWebview(true);
    bridge.emitAgentFocusSignal(beginSignal("b-app-focus"));
    let reportPrecededFocus = false;
    webview.addEventListener("focus", () => {
      reportPrecededFocus = bridge.agentFocusReports.some(
        (report) =>
          report.kind === "appFocusesTile" &&
          report.registrationId === registrationId,
      );
    });

    webview.focus();

    expect(reportPrecededFocus).toBe(true);
    expect(
      bridge.agentFocusReports.some(
        (report) => report.kind === "tileTookFocus",
      ),
    ).toBe(false);
    bridge.emitAgentFocusSignal({ kind: "end", bracketId: "b-app-focus" });
    expect(document.activeElement).toBe(webview);
  });

  it("counts no focus moved into a page off screen as the person's, and takes it back for the agent's input", async () => {
    const { input, tile, webview, bridge } = setupElectronWebview(true);
    tile.dataset.browserGuestState = "retained";
    const putBack = vi.spyOn(input, "focus").mockImplementation(() => {
      setActiveElement(input);
    });
    bridge.emitAgentFocusSignal(beginSignal("b-parked"));

    webview.focus();

    expect(
      bridge.agentFocusReports.some(
        (report) => report.kind === "appFocusesTile",
      ),
    ).toBe(false);
    expect(bridge.agentFocusReports).toContainEqual({
      kind: "tileTookFocus",
      registrationId,
    });
    await Promise.resolve();
    expect(putBack).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(input);
  });

  it("keeps app-restored agent-tile focus when reclaim arrives after its window blur", () => {
    const { webview, bridge } = setupElectronWebview(true);
    bridge.emitAgentFocusSignal(beginSignal("b-reclaim-app-focus"));
    const blur = vi.spyOn(webview, "blur");
    webview.focus();

    bridge.emitAgentFocusSignal({ kind: "reclaim", reclaimId: "r-app-focus" });

    expect(document.activeElement).toBe(webview);
    expect(blur).not.toHaveBeenCalled();
    expect(
      bridge.agentFocusReports.some(
        (report) =>
          report.kind === "reclaimStarting" &&
          report.reclaimId === "r-app-focus",
      ),
    ).toBe(false);
    expect(bridge.agentFocusReports.at(-1)).toEqual({
      kind: "reclaimed",
      reclaimId: "r-app-focus",
      appFocused: true,
    });

    bridge.emitAgentFocusSignal({
      kind: "end",
      bracketId: "b-reclaim-app-focus",
    });
    bridge.emitAgentFocusSignal({ kind: "end", bracketId: "r-app-focus" });
    expect(document.activeElement).toBe(webview);
  });

  it("keeps app-focused agent-tile focus when reclaim arrives without a window blur", () => {
    const { webview, bridge } = setupElectronWebview(false);
    bridge.emitAgentFocusSignal(beginSignal("b-reclaim-app-focus-no-blur"));
    const blur = vi.spyOn(webview, "blur");
    webview.focus();

    bridge.emitAgentFocusSignal({
      kind: "reclaim",
      reclaimId: "r-app-focus-no-blur",
    });

    expect(document.activeElement).toBe(webview);
    expect(blur).not.toHaveBeenCalled();
    expect(bridge.agentFocusReports).not.toContainEqual({
      kind: "reclaimStarting",
      reclaimId: "r-app-focus-no-blur",
    });
    expect(bridge.agentFocusReports.at(-1)).toEqual({
      kind: "reclaimed",
      reclaimId: "r-app-focus-no-blur",
      appFocused: true,
    });

    bridge.emitAgentFocusSignal({
      kind: "end",
      bracketId: "b-reclaim-app-focus-no-blur",
    });
    bridge.emitAgentFocusSignal({
      kind: "end",
      bracketId: "r-app-focus-no-blur",
    });
    expect(document.activeElement).toBe(webview);
  });

  it("keeps person-focused agent-tile focus when reclaim arrives after the window blur", () => {
    const { webview, bridge, guardHandlers } = setupElectronWebview(true);
    bridge.emitAgentFocusSignal(beginSignal("b-reclaim-person-focus"));
    bridge.emitAgentFocusSignal({ kind: "personPress", registrationId });
    setActiveElement(webview);
    const blurHandler = guardHandlers.get("blur");
    if (blurHandler === undefined) {
      throw new Error("missing guard blur listener");
    }
    blurHandler(trustedFocusEvent("blur", window).event);
    const blur = vi.spyOn(webview, "blur");

    bridge.emitAgentFocusSignal({
      kind: "reclaim",
      reclaimId: "r-person-focus",
    });

    expect(document.activeElement).toBe(webview);
    expect(blur).not.toHaveBeenCalled();
    expect(bridge.agentFocusReports).not.toContainEqual({
      kind: "reclaimStarting",
      reclaimId: "r-person-focus",
    });
    expect(bridge.agentFocusReports.at(-1)).toEqual({
      kind: "reclaimed",
      reclaimId: "r-person-focus",
      appFocused: true,
    });

    bridge.emitAgentFocusSignal({
      kind: "end",
      bracketId: "b-reclaim-person-focus",
    });
    bridge.emitAgentFocusSignal({ kind: "end", bracketId: "r-person-focus" });
    expect(document.activeElement).toBe(webview);
  });

  it("takes focus back after a trusted webview blur", () => {
    const { webview, bridge, guardHandlers } = setupElectronWebview(true);
    bridge.emitAgentFocusSignal(beginSignal("b-reclaim-after-blur"));
    webview.focus();
    const blur = vi.spyOn(webview, "blur");
    const blurHandler = guardHandlers.get("blur");
    if (blurHandler === undefined) {
      throw new Error("missing guard blur listener");
    }
    blurHandler(trustedFocusEvent("blur", webview).event);

    bridge.emitAgentFocusSignal({
      kind: "reclaim",
      reclaimId: "r-after-webview-blur",
    });

    expect(bridge.agentFocusReports).toContainEqual({
      kind: "reclaimStarting",
      reclaimId: "r-after-webview-blur",
    });
    expect(blur).toHaveBeenCalledOnce();
  });

  /** The document as it parses: Electron defines `<webview>` once it has. */
  function parseDocument(): () => void {
    const readyState = vi
      .spyOn(document, "readyState", "get")
      .mockReturnValue("loading");
    return () => {
      readyState.mockReturnValue("interactive");
      document.dispatchEvent(new Event("DOMContentLoaded"));
    };
  }

  it("counts the webview's own focus as app code's once the document that defines it has parsed", () => {
    const parsed = parseDocument();
    class ElectronWebview extends HTMLElement {
      focus(): void {}
    }
    const { webview, bridge } = setup();
    defineElectronWebview(ElectronWebview);
    parsed();
    Object.setPrototypeOf(webview, ElectronWebview.prototype);
    bridge.emitAgentFocusSignal(beginSignal("b-parsed"));

    webview.focus();

    expect(bridge.agentFocusReports).toContainEqual({
      kind: "appFocusesTile",
      registrationId,
    });
  });

  it("leaves the webview's own focus alone when the guard stops before the document defines it", () => {
    const parsed = parseDocument();
    class ElectronWebview extends HTMLElement {
      focus(): void {}
    }
    const ownFocus: unknown = Reflect.get(ElectronWebview.prototype, "focus");
    setup();
    dispose?.();
    dispose = null;
    defineElectronWebview(ElectronWebview);
    parsed();
    expect(Reflect.get(ElectronWebview.prototype, "focus")).toBe(ownFocus);
  });

  it("leaves app code's focus in a tile when the window returns after its bracket", () => {
    const { input, webview, bridge, guardHandlers, hasFocus } =
      setupElectronWebview(false);
    const putBack = vi.spyOn(input, "focus");
    bridge.emitAgentFocusSignal(beginSignal("b-behind"));
    webview.focus();
    bridge.emitAgentFocusSignal({ kind: "end", bracketId: "b-behind" });
    hasFocus.mockReturnValue(true);
    const focusWindow = guardHandlers.get("focus");
    if (focusWindow === undefined) {
      throw new Error("missing guard focus listener");
    }
    focusWindow(trustedFocusEvent("focus", window).event);
    expect(putBack).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(webview);
  });

  it("does not leave a bracket open when end arrives before a composition-held begin", async () => {
    vi.useFakeTimers();
    try {
      const { webview, originalFocus, bridge } = setup();
      document.dispatchEvent(
        new CompositionEvent("compositionstart", { bubbles: true }),
      );
      bridge.emitAgentFocusSignal(beginSignal("b4"));
      bridge.emitAgentFocusSignal({
        kind: "end",
        bracketId: "b4",
      });
      expect(bridge.agentFocusReports).toEqual([
        { kind: "guardStarted" },
        { kind: "bracketHeld", bracketId: "b4" },
      ]);
      document.dispatchEvent(
        new CompositionEvent("compositionend", { bubbles: true }),
      );
      await vi.runAllTimersAsync();
      expect(bridge.agentFocusReports).toEqual([
        { kind: "guardStarted" },
        { kind: "bracketHeld", bracketId: "b4" },
      ]);
      let focusReachedApp = false;
      webview.addEventListener("focus", () => {
        focusReachedApp = true;
      });
      Reflect.apply(originalFocus, webview, []);
      expect(focusReachedApp).toBe(true);
      bridge.emitAgentFocusSignal(beginSignal("b5"));
      expect(bridge.agentFocusReports).toEqual([
        { kind: "guardStarted" },
        { kind: "bracketHeld", bracketId: "b4" },
        { kind: "bracketOpened", bracketId: "b5" },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("restores HTMLElement.prototype.focus on dispose", () => {
    const { originalFocus, bridge } = setup();
    expect(focusMethod()).not.toBe(originalFocus);
    dispose?.();
    dispose = null;
    expect(focusMethod()).toBe(originalFocus);
    expect(bridge.agentFocusReports.at(-1)).toEqual({ kind: "guardStopped" });
  });

  it("reports one synthetic focus sequence after a parked restore and holds back Chromium's repeat", () => {
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const { input, webview, originalFocus, bridge, guardHandlers } =
      setupWithGuardHandlers();
    const activeElementDescriptor = Object.getOwnPropertyDescriptor(
      document,
      "activeElement",
    );
    const listeners = new Map<string, (event: Event) => void>();
    let restoreElementFocus: (() => void) | null = null;
    try {
      const trustedFocusHandler = guardHandlers.get("focus");
      if (trustedFocusHandler === undefined) {
        throw new Error("missing guard focus listener");
      }
      // The guard reads only trusted window events, which jsdom cannot make.
      trustedFocusHandler(trustedFocusEvent("blur", window).event);
      bridge.emitAgentFocusSignal(beginSignal("b8"));
      Reflect.apply(originalFocus, webview, []);
      Object.defineProperty(document, "activeElement", {
        configurable: true,
        value: document.body,
      });
      hasFocus.mockReturnValue(false);
      bridge.emitAgentFocusSignal({ kind: "end", bracketId: "b8" });
      trustedFocusHandler(trustedFocusEvent("blur", window).event);

      const focusElement = vi.spyOn(input, "focus").mockImplementation(() => {
        // activeElement is pinned above, so the restore's move is set here.
        Object.defineProperty(document, "activeElement", {
          configurable: true,
          value: input,
        });
      });
      restoreElementFocus = () => focusElement.mockRestore();
      hasFocus.mockReturnValue(true);
      const observed: ObservedFocusEvent[] = [];
      const appListener = (event: Event): void => {
        observed.push({
          target: event.target,
          type: event.type,
          trusted: event.isTrusted,
        });
      };
      for (const type of ["focus", "focusin"] as const) {
        listeners.set(type, appListener);
        window.addEventListener(type, appListener, true);
      }
      passToAppWhenNotStopped(
        trustedFocusHandler,
        trustedFocusEvent("focus", window),
        appListener,
      );

      expect(document.activeElement).toBe(input);
      expect(
        observed.map((event) => {
          let target = "other";
          if (event.target instanceof Window) target = "window";
          else if (event.target === input) target = "input";
          return { target, type: event.type, trusted: event.trusted };
        }),
      ).toEqual([
        { target: "window", type: "focus", trusted: false },
        { target: "input", type: "focus", trusted: false },
        { target: "input", type: "focusin", trusted: false },
      ]);

      const focusInHandler = guardHandlers.get("focusin");
      if (focusInHandler === undefined) {
        throw new Error("missing guard focusin listener");
      }
      const repeatedFocus = trustedFocusEvent("focus", input);
      passToAppWhenNotStopped(trustedFocusHandler, repeatedFocus, appListener);
      const repeatedFocusIn = trustedFocusEvent("focusin", input);
      passToAppWhenNotStopped(focusInHandler, repeatedFocusIn, appListener);

      expect(repeatedFocus.stopCalls()).toBe(1);
      expect(repeatedFocusIn.stopCalls()).toBe(1);
      expect(observed).toHaveLength(3);
    } finally {
      for (const [type, listener] of listeners) {
        window.removeEventListener(type, listener, true);
      }
      restoreElementFocus?.();
      hasFocus.mockRestore();
      if (activeElementDescriptor === undefined) {
        Reflect.deleteProperty(document, "activeElement");
      } else {
        Object.defineProperty(
          document,
          "activeElement",
          activeElementDescriptor,
        );
      }
    }
  });

  it.each([
    "missing",
    "returned",
    "background",
    "moved",
    "stopped",
    "field",
    "queued before field",
    "one field still open",
    "field ended",
    "person pressed the tile",
  ] as const)(
    "checks the restored element’s frame before paint (%s)",
    async (state) => {
      vi.useFakeTimers({
        toFake: ["requestAnimationFrame", "cancelAnimationFrame"],
      });
      const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
      const { input, webview, bridge, guardHandlers } =
        setupWithGuardHandlers();
      const move = vi.spyOn(input, "focus").mockImplementation(() => {
        setActiveElement(input);
      });
      vi.spyOn(input, "matches").mockReturnValue(state === "returned");
      const field = { ...beginSignal("edit"), holdsGuestFocus: true } as const;
      bridge.emitAgentFocusSignal(
        state === "field" ? field : beginSignal("paint"),
      );
      setActiveElement(webview);
      guardHandlers.get("blur")?.(trustedFocusEvent("blur", window).event);
      await Promise.resolve();
      expect(document.activeElement).toBe(input);
      if (state === "queued before field") bridge.emitAgentFocusSignal(field);
      if (state === "one field still open" || state === "field ended") {
        bridge.emitAgentFocusSignal(field);
        if (state === "one field still open") {
          bridge.emitAgentFocusSignal({ ...field, bracketId: "another" });
        }
        bridge.emitAgentFocusSignal({ kind: "end", bracketId: "edit" });
      }
      if (state === "person pressed the tile") {
        bridge.emitAgentFocusSignal({ kind: "personPress", registrationId });
      }
      if (state === "background") hasFocus.mockReturnValue(false);
      if (state === "moved") setActiveElement(document.createElement("button"));
      if (state === "stopped") {
        dispose?.();
        dispose = null;
      }
      vi.advanceTimersToNextFrame();
      expect(windowFocus).toHaveBeenCalledTimes(
        state === "missing" || state === "field ended" ? 1 : 0,
      );
      expect(move).toHaveBeenCalledTimes(1);
    },
  );

  it("suppresses Chromium's focus replay after an agent bracket", async () => {
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { input, webview, bridge, guardHandlers } = setupWithGuardHandlers();
    const focusHandler = guardHandlers.get("focus");
    const focusInHandler = guardHandlers.get("focusin");
    const blurHandler = guardHandlers.get("blur");
    if (
      focusHandler === undefined ||
      focusInHandler === undefined ||
      blurHandler === undefined
    ) {
      throw new Error("missing guard focus listeners");
    }
    const focusElement = vi.spyOn(input, "focus").mockImplementation(() => {
      setActiveElement(input);
    });
    const observed: ObservedFocusEvent[] = [];
    const appListener = (event: Event): void => {
      observed.push({
        target: event.target,
        type: event.type,
        trusted: event.isTrusted,
      });
    };
    for (const type of ["focus", "focusin"] as const) {
      window.addEventListener(type, appListener, true);
    }

    try {
      bridge.emitAgentFocusSignal(beginSignal("focus-replay"));
      setActiveElement(webview);
      const windowBlur = trustedFocusEvent("blur", window);
      passToAppWhenNotStopped(blurHandler, windowBlur, appListener);
      await Promise.resolve();
      bridge.emitAgentFocusSignal({ kind: "end", bracketId: "focus-replay" });
      expect(document.activeElement).toBe(input);
      expect(observed).toEqual([]);

      const repeatedFocus = trustedFocusEvent("focus", input);
      passToAppWhenNotStopped(focusHandler, repeatedFocus, appListener);
      const repeatedFocusIn = trustedFocusEvent("focusin", input);
      passToAppWhenNotStopped(focusInHandler, repeatedFocusIn, appListener);
      const repeatedWindowFocus = trustedFocusEvent("focus", window);
      passToAppWhenNotStopped(focusHandler, repeatedWindowFocus, appListener);

      expect(repeatedFocus.stopCalls()).toBe(1);
      expect(repeatedFocusIn.stopCalls()).toBe(1);
      expect(repeatedWindowFocus.stopCalls()).toBe(1);
      expect(observed).toEqual([]);
    } finally {
      for (const type of ["focus", "focusin"] as const) {
        window.removeEventListener(type, appListener, true);
      }
      focusElement.mockRestore();
      hasFocus.mockRestore();
    }
  });

  it("lets a different element's trusted focus and focusin reach app code", () => {
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    setup();
    const other = document.createElement("input");
    document.body.append(other);
    const observed: ObservedFocusEvent[] = [];
    const appListener = (event: Event): void => {
      if (event.target !== other) return;
      observed.push({
        target: event.target,
        type: event.type,
        trusted: event.isTrusted,
      });
    };
    window.addEventListener("focus", appListener, true);
    window.addEventListener("focusin", appListener, true);

    try {
      other.focus();

      expect(observed).toEqual([
        { target: other, type: "focus", trusted: true },
        { target: other, type: "focusin", trusted: true },
      ]);
    } finally {
      window.removeEventListener("focus", appListener, true);
      window.removeEventListener("focusin", appListener, true);
      hasFocus.mockRestore();
    }
  });

  it("lets window focus reach app code after a trusted window blur", () => {
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { guardHandlers } = setupWithGuardHandlers();
    const blurHandler = guardHandlers.get("blur");
    const focusHandler = guardHandlers.get("focus");
    if (blurHandler === undefined || focusHandler === undefined) {
      throw new Error("missing guard window listeners");
    }
    const observed: string[] = [];
    const appListener = (event: Event): void => {
      observed.push(event.type);
    };

    const blur = trustedFocusEvent("blur", window);
    passToAppWhenNotStopped(blurHandler, blur, appListener);
    const focus = trustedFocusEvent("focus", window);
    passToAppWhenNotStopped(focusHandler, focus, appListener);

    expect(blur.stopCalls()).toBe(0);
    expect(focus.stopCalls()).toBe(0);
    expect(observed).toEqual(["blur", "focus"]);
    hasFocus.mockRestore();
  });

  it("reports the input that has focus after blur handlers run", () => {
    const { input: a, bridge } = setup();
    const b = document.createElement("input");
    const c = document.createElement("input");
    document.body.append(b, c);
    bridge.emitAgentFocusSignal(beginSignal("b5"));
    expect(bridge.agentFocusReports).toEqual([
      { kind: "guardStarted" },
      { kind: "bracketOpened", bracketId: "b5" },
    ]);

    a.addEventListener("blur", () => c.focus(), { once: true });
    const focusedInputs: HTMLInputElement[] = [];
    window.addEventListener(
      "focus",
      (event) => {
        if (event.target instanceof HTMLInputElement) {
          focusedInputs.push(event.target);
        }
      },
      true,
    );
    b.focus();
    bridge.emitAgentFocusSignal({
      kind: "end",
      bracketId: "b5",
    });

    expect(document.activeElement).toBe(c);
    expect(focusedInputs).toEqual([c]);
  });

  it("does not send focusin after a synthetic focus handler moves focus", () => {
    const { bridge, originalFocus } = setup();
    const b = document.createElement("input");
    const c = document.createElement("input");
    document.body.append(b, c);
    bridge.emitAgentFocusSignal(beginSignal("b6"));
    b.addEventListener("focus", () => c.focus(), { once: true });
    const focusinTargets: EventTarget[] = [];
    window.addEventListener(
      "focusin",
      (event) => {
        if (event.target === b) focusinTargets.push(event.target);
      },
      true,
    );
    Reflect.apply(originalFocus, b, []);
    bridge.emitAgentFocusSignal({
      kind: "end",
      bracketId: "b6",
    });

    expect(document.activeElement).toBe(c);
    expect(focusinTargets).toEqual([]);
  });

  it("gives focusout a null relatedTarget when a blur handler moves focus", () => {
    const { input: a, bridge, originalFocus } = setup();
    const b = document.createElement("input");
    const c = document.createElement("input");
    document.body.append(b, c);
    bridge.emitAgentFocusSignal(beginSignal("b7"));
    let relatedTarget: EventTarget | null | undefined;
    a.addEventListener("blur", () => c.focus(), { once: true });
    a.addEventListener("focusout", (event) => {
      relatedTarget = event.relatedTarget;
    });
    Reflect.apply(originalFocus, b, []);
    bridge.emitAgentFocusSignal({
      kind: "end",
      bracketId: "b7",
    });

    expect(relatedTarget).toBeNull();
  });

  it("refocuses intent before acknowledging reclaim inside a bracket", () => {
    const { input, webview, bridge } = setup();
    bridge.emitAgentFocusSignal(beginSignal("reclaim-bracket"));
    expect(bridge.agentFocusReports.at(-1)).toEqual({
      kind: "bracketOpened",
      bracketId: "reclaim-bracket",
    });
    setActiveElement(webview);
    const focusElement = vi.spyOn(input, "focus").mockImplementation(() => {
      Object.defineProperty(document, "activeElement", {
        configurable: true,
        value: input,
      });
    });
    const focusAtReclaimed: Array<Element | null> = [];
    vi.spyOn(bridge, "reportAgentFocus").mockImplementation((report) => {
      if (report.kind === "reclaimed")
        focusAtReclaimed.push(document.activeElement);
      return Promise.resolve();
    });
    const observed: Event[] = [];
    const listener = (event: Event): void => {
      observed.push(event);
    };
    window.addEventListener("focus", listener, true);
    window.addEventListener("focusin", listener, true);

    bridge.emitAgentFocusSignal({ kind: "reclaim", reclaimId: "r1" });

    expect(focusAtReclaimed).toEqual([input]);
    expect(observed).toEqual([]);
    window.removeEventListener("focus", listener, true);
    window.removeEventListener("focusin", listener, true);
    focusElement.mockRestore();
  });

  it("blurs the registered tile when reclaim has no intent element", () => {
    const { webview, bridge } = setup();
    dispose?.();
    setActiveElement(null);
    dispose = startAgentFocusGuard(bridge);
    bridge.emitAgentFocusSignal(beginSignal("no-intent"));
    expect(bridge.agentFocusReports.at(-1)).toEqual({
      kind: "bracketOpened",
      bracketId: "no-intent",
    });
    bridge.emitAgentFocusSignal({ kind: "end", bracketId: "no-intent" });
    setActiveElement(webview);
    vi.spyOn(webview, "blur").mockImplementation(() => {
      setActiveElement(document.body);
    });

    bridge.emitAgentFocusSignal({ kind: "reclaim", reclaimId: "r2" });

    expect(document.activeElement).toBe(document.body);
    expect(bridge.agentFocusReports.at(-1)).toEqual({
      kind: "reclaimed",
      reclaimId: "r2",
      appFocused: false,
    });
  });

  it("reports the net focus change once for a reclaim outside a bracket", () => {
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const { input, webview, bridge } = setup();
    bridge.emitAgentFocusSignal(beginSignal("outside-reclaim"));
    bridge.emitAgentFocusSignal({
      kind: "end",
      bracketId: "outside-reclaim",
    });
    const focusElement = vi.spyOn(input, "focus").mockImplementation(() => {
      setActiveElement(input);
    });
    setActiveElement(webview);
    hasFocus.mockReturnValue(true);
    const observed: Array<{ target: string; type: string }> = [];
    const listener = (event: Event): void => {
      let target = "other";
      if (event.target instanceof Window) target = "window";
      else if (event.target === input) target = "input";
      observed.push({ target, type: event.type });
    };
    window.addEventListener("focus", listener, true);
    window.addEventListener("focusin", listener, true);

    bridge.emitAgentFocusSignal({ kind: "reclaim", reclaimId: "r3" });

    expect(document.activeElement).toBe(input);
    expect(observed).toEqual([]);
    expect(bridge.agentFocusReports.at(-1)).toEqual({
      kind: "reclaimed",
      reclaimId: "r3",
      appFocused: false,
    });
    bridge.emitAgentFocusSignal({ kind: "end", bracketId: "r3" });
    expect(observed).toEqual([
      { target: "window", type: "focus" },
      { target: "input", type: "focus" },
      { target: "input", type: "focusin" },
    ]);
    window.removeEventListener("focus", listener, true);
    window.removeEventListener("focusin", listener, true);
    focusElement.mockRestore();
    hasFocus.mockRestore();
  });

  it("focuses the page before acknowledging reclaim with the intent active", () => {
    const { input, bridge } = setup();
    const order: string[] = [];
    windowFocus.mockImplementation(() => {
      order.push("window.focus");
    });
    const blurSpy = vi.spyOn(input, "blur");
    const observed: ObservedFocusEvent[] = [];
    const appListener = (event: Event): void => {
      observed.push({
        target: event.target,
        type: event.type,
        trusted: event.isTrusted,
      });
    };
    for (const type of ["blur", "focus", "focusin", "focusout"] as const) {
      window.addEventListener(type, appListener, true);
    }
    const reportAgentFocus = vi
      .spyOn(bridge, "reportAgentFocus")
      .mockImplementation((report) => {
        if (report.kind === "reclaimed") order.push("reclaimed");
        return Promise.resolve();
      });

    try {
      bridge.emitAgentFocusSignal({ kind: "reclaim", reclaimId: "r6" });

      expect(document.activeElement).toBe(input);
      expect(order).toEqual(["window.focus", "reclaimed"]);
      expect(blurSpy).not.toHaveBeenCalled();
      expect(observed).toEqual([]);
    } finally {
      for (const type of ["blur", "focus", "focusin", "focusout"] as const) {
        window.removeEventListener(type, appListener, true);
      }
      reportAgentFocus.mockRestore();
      blurSpy.mockRestore();
    }
  });

  it("lets app focus through when a removed input is focused again", () => {
    const { input } = setup();
    const observed: ObservedFocusEvent[] = [];
    const appListener = (event: Event): void => {
      if (event.target !== input) return;
      observed.push({
        target: event.target,
        type: event.type,
        trusted: event.isTrusted,
      });
    };
    window.addEventListener("focus", appListener, true);
    window.addEventListener("focusin", appListener, true);

    try {
      input.remove();
      const activeAfterRemoval = document.activeElement;
      document.body.append(input);
      input.focus();

      expect(activeAfterRemoval).toBe(document.body);
      expect(observed).toEqual([
        { target: input, type: "focus", trusted: true },
        { target: input, type: "focusin", trusted: true },
      ]);
    } finally {
      window.removeEventListener("focus", appListener, true);
      window.removeEventListener("focusin", appListener, true);
    }
  });

  it("blurs the agent tile when intent cannot take focus during reclaim", () => {
    const { input, webview, bridge } = setup();
    bridge.emitAgentFocusSignal(beginSignal("reclaim-refocus-fails"));
    expect(bridge.agentFocusReports.at(-1)).toEqual({
      kind: "bracketOpened",
      bracketId: "reclaim-refocus-fails",
    });
    setActiveElement(webview);
    vi.spyOn(input, "focus").mockImplementation(() => {
      setActiveElement(webview);
    });
    vi.spyOn(webview, "blur").mockImplementation(() => {
      setActiveElement(document.body);
    });
    const activeAtReclaimed: Array<Element | null> = [];
    vi.spyOn(bridge, "reportAgentFocus").mockImplementation((report) => {
      if (report.kind === "reclaimed") {
        activeAtReclaimed.push(document.activeElement);
      }
      return Promise.resolve();
    });

    bridge.emitAgentFocusSignal({ kind: "reclaim", reclaimId: "r4" });

    expect(activeAtReclaimed).toEqual([document.body]);
  });

  it("blurs the element last heard when focus moves to another element inside a bracket", () => {
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { input: earlier, webview, bridge, originalFocus } = setup();
    const next = document.createElement("input");
    document.body.append(next);
    bridge.emitAgentFocusSignal(beginSignal("hear-move"));
    Reflect.apply(originalFocus, webview, []);
    const heard: Array<{ type: string; relatedTarget: EventTarget | null }> =
      [];
    earlier.addEventListener("blur", (event) => {
      heard.push({ type: event.type, relatedTarget: event.relatedTarget });
    });
    earlier.addEventListener("focusout", (event) => {
      heard.push({ type: event.type, relatedTarget: event.relatedTarget });
    });
    next.focus();

    expect(heard).toEqual([
      { type: "blur", relatedTarget: next },
      { type: "focusout", relatedTarget: next },
    ]);
    hasFocus.mockRestore();
  });

  it("stops a focus inside a bracket when its blur handler moves focus", () => {
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { input: earlier, webview, bridge, originalFocus } = setup();
    const next = document.createElement("input");
    const elsewhere = document.createElement("input");
    document.body.append(next, elsewhere);
    bridge.emitAgentFocusSignal(beginSignal("hear-blur-moves"));
    Reflect.apply(originalFocus, webview, []);
    const heard: Array<{ type: string; relatedTarget: EventTarget | null }> =
      [];
    earlier.addEventListener("blur", (event) => {
      if (event.isTrusted) return;
      heard.push({ type: event.type, relatedTarget: event.relatedTarget });
      elsewhere.focus();
    });
    earlier.addEventListener("focusout", (event) => {
      if (event.isTrusted) return;
      heard.push({ type: event.type, relatedTarget: event.relatedTarget });
    });
    const trustedOnNext: string[] = [];
    window.addEventListener(
      "focus",
      (event) => {
        if (event.isTrusted && event.target === next)
          trustedOnNext.push(event.type);
      },
      true,
    );
    const heardElsewhere: string[] = [];
    elsewhere.addEventListener("focus", () => {
      heardElsewhere.push("focus");
    });
    next.focus();
    bridge.emitAgentFocusSignal({ kind: "end", bracketId: "hear-blur-moves" });

    expect(heard).toEqual([
      { type: "blur", relatedTarget: next },
      { type: "focusout", relatedTarget: null },
    ]);
    expect(trustedOnNext).toEqual([]);
    expect(heardElsewhere).toEqual(["focus"]);
    expect(document.activeElement).toBe(elsewhere);
    hasFocus.mockRestore();
  });

  it("runs the nested focus once when a held blur leaves and returns to the target", () => {
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { input: earlier, webview, bridge, originalFocus } = setup();
    const next = document.createElement("input");
    const elsewhere = document.createElement("input");
    document.body.append(next, elsewhere);
    bridge.emitAgentFocusSignal(beginSignal("hear-blur-returns"));
    Reflect.apply(originalFocus, webview, []);
    const heard: Array<{ type: string; relatedTarget: EventTarget | null }> =
      [];
    earlier.addEventListener("blur", (event) => {
      if (event.isTrusted) return;
      heard.push({ type: event.type, relatedTarget: event.relatedTarget });
      elsewhere.focus();
      next.focus();
    });
    earlier.addEventListener("focusout", (event) => {
      if (event.isTrusted) return;
      heard.push({ type: event.type, relatedTarget: event.relatedTarget });
    });
    const nextFocusRuns: string[] = [];
    next.addEventListener("focus", () => {
      nextFocusRuns.push("focus");
    });
    next.focus();
    bridge.emitAgentFocusSignal({
      kind: "end",
      bracketId: "hear-blur-returns",
    });

    expect(heard).toEqual([
      { type: "blur", relatedTarget: next },
      { type: "focusout", relatedTarget: null },
    ]);
    expect(nextFocusRuns).toEqual(["focus"]);
    expect(document.activeElement).toBe(next);
    hasFocus.mockRestore();
  });

  it("stops a focus inside a bracket when its focusout handler moves focus", () => {
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { input: earlier, webview, bridge, originalFocus } = setup();
    const next = document.createElement("input");
    const elsewhere = document.createElement("input");
    document.body.append(next, elsewhere);
    bridge.emitAgentFocusSignal(beginSignal("hear-focusout-moves"));
    Reflect.apply(originalFocus, webview, []);
    const heard: Array<{ type: string; relatedTarget: EventTarget | null }> =
      [];
    earlier.addEventListener("focusout", (event) => {
      if (event.isTrusted) return;
      heard.push({ type: event.type, relatedTarget: event.relatedTarget });
      elsewhere.focus();
    });
    const trustedOnNext: string[] = [];
    window.addEventListener(
      "focus",
      (event) => {
        if (event.isTrusted && event.target === next)
          trustedOnNext.push(event.type);
      },
      true,
    );
    const heardElsewhere: string[] = [];
    elsewhere.addEventListener("focus", () => {
      heardElsewhere.push("focus");
    });
    next.focus();
    bridge.emitAgentFocusSignal({
      kind: "end",
      bracketId: "hear-focusout-moves",
    });

    expect(heard).toEqual([{ type: "focusout", relatedTarget: next }]);
    expect(trustedOnNext).toEqual([]);
    expect(heardElsewhere).toEqual(["focus"]);
    expect(document.activeElement).toBe(elsewhere);
    hasFocus.mockRestore();
  });

  it("does not stop a trusted focus on an agent tile after the synthetic blur", () => {
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const {
      input: earlier,
      webview,
      bridge,
      guardHandlers,
    } = setupWithGuardHandlers();
    bridge.emitAgentFocusSignal(beginSignal("hear-agent-tile"));
    const focusHandler = guardHandlers.get("focus");
    if (focusHandler === undefined) {
      throw new Error("missing guard focus listener");
    }
    setActiveElement(webview);
    const heard: Array<{ type: string; relatedTarget: EventTarget | null }> =
      [];
    earlier.addEventListener("blur", (event) => {
      if (event.isTrusted) return;
      heard.push({ type: event.type, relatedTarget: event.relatedTarget });
    });
    earlier.addEventListener("focusout", (event) => {
      if (event.isTrusted) return;
      heard.push({ type: event.type, relatedTarget: event.relatedTarget });
    });
    const tileFocus = trustedPersonFocusEvent("focus", webview);
    const appHeard: string[] = [];
    passToAppWhenNotStopped(focusHandler, tileFocus, () => {
      appHeard.push("focus");
    });

    expect(heard).toEqual([
      { type: "blur", relatedTarget: webview },
      { type: "focusout", relatedTarget: webview },
    ]);
    expect(tileFocus.stopCalls()).toBe(0);
    expect(appHeard).toEqual(["focus"]);
    hasFocus.mockRestore();
  });

  it("answers a take-back without moving after app code focuses an element", () => {
    const { input, bridge, guardHandlers } = setupWithGuardHandlers();
    input.focus();
    const callsBefore = windowFocus.mock.calls.length;
    bridge.emitAgentFocusSignal({ kind: "reclaim", reclaimId: "kept" });
    expect(windowFocus.mock.calls.length).toBe(callsBefore);
    expect(document.activeElement).toBe(input);
    expect(bridge.agentFocusReports.at(-1)).toEqual({
      kind: "reclaimed",
      reclaimId: "kept",
      appFocused: true,
    });
    expect(
      bridge.agentFocusReports.some(
        (report) => report.kind === "reclaimStarting",
      ),
    ).toBe(false);
    const kept = document.createElement("textarea");
    document.body.append(kept);
    kept.focus();
    expect(
      bridge.agentFocusReports.filter((report) => report.kind === "appFocused"),
    ).toEqual([{ kind: "appFocused", reclaimId: null }]);
    const blurHandler = guardHandlers.get("blur");
    if (blurHandler === undefined) {
      throw new Error("missing guard blur listener");
    }
    blurHandler(trustedFocusEvent("blur", window).event);
    bridge.emitAgentFocusSignal({ kind: "reclaim", reclaimId: "after-blur" });
    expect(windowFocus.mock.calls.length).toBe(callsBefore + 1);
    expect(bridge.agentFocusReports.at(-1)).toEqual({
      kind: "reclaimed",
      reclaimId: "after-blur",
      appFocused: false,
    });
  });

  it("reports app focus inside a bracket and not for a tile or the body", () => {
    const { input, webview, bridge } = setup();
    bridge.emitAgentFocusSignal(beginSignal("app-focus-report"));
    input.focus();
    const appFocused = bridge.agentFocusReports.filter(
      (report) => report.kind === "appFocused",
    );
    expect(appFocused).toEqual([{ kind: "appFocused", reclaimId: null }]);
    webview.focus();
    document.body.focus();
    expect(
      bridge.agentFocusReports.filter((report) => report.kind === "appFocused"),
    ).toEqual([{ kind: "appFocused", reclaimId: null }]);
  });

  it("tags app focus with the take-back that put it there, until the window blurs", () => {
    const { input, bridge, guardHandlers } = setupWithGuardHandlers();
    bridge.emitAgentFocusSignal({ kind: "reclaim", reclaimId: "took" });
    const startingAt = bridge.agentFocusReports.findIndex(
      (report) => report.kind === "reclaimStarting",
    );
    const answeredAt = bridge.agentFocusReports.findIndex(
      (report) => report.kind === "reclaimed",
    );
    expect(bridge.agentFocusReports[startingAt]).toEqual({
      kind: "reclaimStarting",
      reclaimId: "took",
    });
    expect(answeredAt).toBeGreaterThan(startingAt);
    input.focus();
    expect(
      bridge.agentFocusReports.filter((report) => report.kind === "appFocused"),
    ).toEqual([{ kind: "appFocused", reclaimId: "took" }]);
    const blurHandler = guardHandlers.get("blur");
    if (blurHandler === undefined) {
      throw new Error("missing guard blur listener");
    }
    blurHandler(trustedFocusEvent("blur", window).event);
    const again = document.createElement("textarea");
    document.body.append(again);
    again.focus();
    expect(
      bridge.agentFocusReports.filter((report) => report.kind === "appFocused"),
    ).toEqual([
      { kind: "appFocused", reclaimId: "took" },
      { kind: "appFocused", reclaimId: null },
    ]);
  });

  it("leaves a non-agent tile alone when reclaim has no intent", () => {
    const { webview, bridge } = setup();
    dispose?.();
    setActiveElement(null);
    dispose = startAgentFocusGuard(bridge);
    bridge.emitAgentFocusSignal({
      kind: "begin",
      bracketId: "non-agent-tile",
      registrationId,
      agentRegistrationIds: [],
    });
    expect(bridge.agentFocusReports.at(-1)).toEqual({
      kind: "bracketOpened",
      bracketId: "non-agent-tile",
    });
    setActiveElement(webview);
    vi.spyOn(webview, "blur").mockImplementation(() => {
      setActiveElement(document.body);
    });
    const activeAtReclaimed: Array<Element | null> = [];
    vi.spyOn(bridge, "reportAgentFocus").mockImplementation((report) => {
      if (report.kind === "reclaimed") {
        activeAtReclaimed.push(document.activeElement);
      }
      return Promise.resolve();
    });

    bridge.emitAgentFocusSignal({ kind: "reclaim", reclaimId: "r5" });

    expect(activeAtReclaimed).toEqual([webview]);
  });
});
