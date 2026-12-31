import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isPresentationLossBlur } from "@/components/epic-tabs/pane-visibility-context";
import {
  HOSTED_TILE_INSTANCE_ID_ATTRIBUTE,
  HOSTED_TILE_PANE_ID_ATTRIBUTE,
  HOSTED_TILE_VIEW_TAB_ID_ATTRIBUTE,
  HOSTED_TILE_VIEW_TAB_KIND_ATTRIBUTE,
} from "@/components/epic-canvas/surface-host/hosted-tile-dom";
import type {
  BrowserGuestActivate,
  BrowserGuestActivateEvent,
  BrowserGuestTilePlacement,
} from "@/lib/browser-view/guest/persistent-browser-guest-host";
import { startAgentFocusGuard } from "@/lib/browser-view/guest/agent-focus-guard";
import { defineElectronWebview } from "./electron-webview-definition";
import {
  browserGuestCssAnchorName,
  browserGuestCssSheetAnchorName,
  browserGuestScale,
  browserGuestTileOf,
  browserGuestOverlay,
  clearBrowserGuestTilePlacement,
  confirmBrowserGuestViewport,
  focusBrowserGuest,
  focusBrowserGuestOnceShown,
  markBrowserGuestTile,
  readBrowserGuestViewport,
  setBrowserGuestTilePlacement,
  sameBrowserGuest,
  startPersistentBrowserGuestHost,
  subscribeBrowserGuestOverlays,
} from "@/lib/browser-view/guest/persistent-browser-guest-host";
import { registerReservedBrowserChords } from "@/lib/browser-view/reserved-chords-registration";
import { getDefaultBindings } from "@/lib/keybindings/actions";
import { isMac } from "@/lib/keybindings/platform";
import { createFakeRunnerHost } from "../../../../../__tests__/create-fake-runner-host";
import { FakeBrowserViewBridge } from "@/lib/browser-view/__tests__/fake-browser-view-bridge";
import {
  __resetDocumentVisibilitySubscribersForTests,
  setDesktopWindowOnScreen,
  setDesktopWindowOnScreenReporting,
} from "@/lib/dom/document-visibility";
import type {
  BrowserViewGuestHeldInputReport,
  BrowserViewGuestMountRequested,
} from "@traycer-clients/shared/platform/browser-view";
import type { BrowserViewportState } from "@traycer/protocol/host/browser/viewport";

/**
 * jsdom can observe wrapper/webview node identity, attributes,
 * subscriptions, and which activate handler fired. It cannot prove
 * Chromium compositing, CSS anchor geometry (`anchor()` / `anchor-size()`
 * values are dropped by the parser), overlay stacking, hidden painting,
 * real Electron `<webview>` identity, `webContentsId`, `inert` subtrees,
 * or Electron focus retention. `position-anchor` and `position: fixed`
 * are asserted because jsdom stores those declarations.
 */
const HOST_TEST_ID = "persistent-browser-guest-host";
const REGISTRATION_A = "reg-a";
const REGISTRATION_B = "reg-b";
const PARTITION_A = "persist:guest-a";
const PARTITION_B = "persist:guest-b";
const INSTANCE_A = "tile-1";
const ANCHOR_A = `--traycer-bv-${REGISTRATION_A}`;

const guestResizeObservers: ControllableGuestResizeObserver[] = [];

class ControllableGuestResizeObserver implements ResizeObserver {
  readonly callback: ResizeObserverCallback;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    guestResizeObservers.push(this);
  }

  observe(): void {}

  unobserve(): void {}

  disconnect(): void {}

  trigger(): void {
    this.callback([], this);
  }
}

function triggerGuestResizeObservers(): void {
  for (const observer of guestResizeObservers) observer.trigger();
}

async function waitForViewportRequest(): Promise<void> {
  await act(async () => {
    triggerGuestResizeObservers();
    await Promise.resolve();
    await Promise.resolve();
  });
}

function setMeasuredGuestSize(
  webview: HTMLElement,
  width: number,
  height: number,
): void {
  Object.defineProperty(webview, "offsetWidth", {
    configurable: true,
    value: width,
  });
  Object.defineProperty(webview, "offsetHeight", {
    configurable: true,
    value: height,
  });
}

/** An `Element.animate` call, which jsdom lacks, held until it is settled. */
interface StartedAnimation {
  readonly element: Element;
  readonly ready: Promise<void>;
  readonly settle: () => void;
}

const startedAnimations: StartedAnimation[] = [];

function startAnimation(this: Element): Pick<StartedAnimation, "ready"> {
  let settle = (): void => {};
  const ready = new Promise<void>((resolve) => {
    settle = resolve;
  });
  startedAnimations.push({ element: this, ready, settle });
  return { ready };
}

/** Runs the callbacks of the next animation frames under fake timers. */
function runAnimationFrames(count: number): void {
  for (let frame = 0; frame < count; frame += 1) vi.advanceTimersToNextFrame();
}

/** Reports the first frame of every animation started so far as drawn. */
async function settleAnimations(): Promise<void> {
  for (const { settle } of startedAnimations) settle();
  await Promise.all(startedAnimations.map(({ ready }) => ready));
}

/** Runs one frame's callbacks and draws it, as the window does at rest. */
async function drawFrame(): Promise<void> {
  runAnimationFrames(1);
  await settleAnimations();
}

interface RecordedActivation {
  readonly viewTabId: string;
  readonly paneId: string;
  readonly event: BrowserGuestActivateEvent;
}

function mountRequest(
  registrationId: string,
  partition: string,
): BrowserViewGuestMountRequested {
  return {
    registrationId,
    partition,
  };
}

function recordingActivate(): {
  readonly pointerDowns: RecordedActivation[];
  readonly focuses: RecordedActivation[];
  readonly activate: BrowserGuestActivate;
} {
  const pointerDowns: RecordedActivation[] = [];
  const focuses: RecordedActivation[] = [];
  return {
    pointerDowns,
    focuses,
    activate: {
      pointerDown: (viewTabId, paneId, event) => {
        pointerDowns.push({ viewTabId, paneId, event });
      },
      focus: (viewTabId, paneId, event) => {
        focuses.push({ viewTabId, paneId, event });
      },
    },
  };
}

const NOOP_ACTIVATE: BrowserGuestActivate = {
  pointerDown: () => {},
  focus: () => {},
};

let hostDisposers: Array<() => void> = [];

beforeEach(() => {
  guestResizeObservers.length = 0;
  vi.stubGlobal("ResizeObserver", ControllableGuestResizeObserver);
  Object.defineProperty(Element.prototype, "animate", {
    configurable: true,
    value: startAnimation,
  });
});

function startHost(
  bridge: FakeBrowserViewBridge,
  activate: BrowserGuestActivate,
): () => void {
  const dispose = startPersistentBrowserGuestHost(bridge, activate);
  hostDisposers.push(dispose);
  return dispose;
}

function queryHost(): HTMLElement | null {
  const host = document.querySelector(`[data-testid="${HOST_TEST_ID}"]`);
  return host instanceof HTMLElement ? host : null;
}

function queryWrapper(registrationId: string): HTMLElement | null {
  const wrapper = document.querySelector(
    `[data-browser-guest-registration="${registrationId}"]`,
  );
  return wrapper instanceof HTMLElement ? wrapper : null;
}

function guestNodes(registrationId: string): {
  readonly host: HTMLElement;
  readonly sheetClipper: HTMLElement;
  readonly clipper: HTMLElement;
  readonly wrapper: HTMLElement;
  readonly webview: HTMLElement;
} {
  const host = queryHost();
  if (host === null) throw new Error("expected persistent browser guest host");
  const wrapper = queryWrapper(registrationId);
  if (wrapper === null) {
    throw new Error(`expected guest wrapper ${registrationId}`);
  }
  const clipper = wrapper.parentElement;
  if (clipper === null) {
    throw new Error(`expected guest clipper ${registrationId}`);
  }
  // The outer sheet clipper rounds the guest to its owning epic tab's content
  // sheet; the inner `clipper` keeps clipping to the tile's own stage rect.
  const sheetClipper = clipper.parentElement;
  if (sheetClipper === null) {
    throw new Error(`expected guest sheet clipper ${registrationId}`);
  }
  const webview = wrapper.querySelector("webview");
  if (!(webview instanceof HTMLElement)) {
    throw new Error(`expected webview for ${registrationId}`);
  }
  return { host, sheetClipper, clipper, wrapper, webview };
}

function dispatchPointerDown(target: HTMLElement): void {
  target.dispatchEvent(new Event("pointerdown", { bubbles: true }));
}

function dispatchFocus(target: HTMLElement): void {
  target.dispatchEvent(new Event("focus"));
}

/**
 * Host stop no longer wipes placements. Track every owner this file
 * publishes so a later test cannot inherit a live record.
 */
const ownedPlacements: Array<{
  readonly owner: symbol;
  readonly registrationId: string;
}> = [];

function setOwnedPlacement(
  owner: symbol,
  placement: BrowserGuestTilePlacement,
): void {
  setBrowserGuestTilePlacement(owner, placement);
  ownedPlacements.push({
    owner,
    registrationId: placement.registrationId,
  });
}

afterEach(() => {
  for (const owned of ownedPlacements) {
    clearBrowserGuestTilePlacement(owned.owner, owned.registrationId);
  }
  ownedPlacements.length = 0;
  hostDisposers.forEach((dispose) => dispose());
  hostDisposers = [];
  guestResizeObservers.length = 0;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  __resetDocumentVisibilitySubscribersForTests();
  vi.useRealTimers();
  for (const { element } of startedAnimations) element.remove();
  startedAnimations.length = 0;
  Reflect.deleteProperty(Element.prototype, "animate");
});

/**
 * The parked posture: off screen and undrawn, so a parked page with an
 * animation loop costs the compositor nothing.
 */
function expectParkedPosture(wrapper: HTMLElement): void {
  expect(wrapper.style.position).toBe("fixed");
  expect(wrapper.style.insetInlineStart).toBe("-10000px");
  expect(wrapper.style.insetBlockStart).toBe("0px");
  expect(wrapper.style.width).toBe("1280px");
  expect(wrapper.style.height).toBe("720px");
  expect(wrapper.style.opacity).toBe("0");
  expect(wrapper.style.transform).toBe("");
  expect(wrapper.style.filter).toBe("");
  expect(wrapper.style.pointerEvents).toBe("none");
  expect(wrapper.style.display).toBe("block");
}

/**
 * The posture of an unshown guest main is reading: at the window's origin
 * fitted inside the window by a transform and made invisible by a
 * filter. The plain `opacity` stays unset because opacity:0 stops the
 * compositor drawing the guest, and a capture completes only on a drawn
 * frame.
 */
function expectDrawHeldPosture(wrapper: HTMLElement): void {
  expect(wrapper.style.position).toBe("fixed");
  expect(wrapper.style.insetInlineStart).toBe("0px");
  expect(wrapper.style.insetBlockStart).toBe("0px");
  expect(wrapper.style.transformOrigin).toBe("top left");
  expect(wrapper.style.filter).toBe("opacity(0)");
  expect(wrapper.style.opacity).toBe("");
  expect(wrapper.style.pointerEvents).toBe("none");
  expect(wrapper.style.display).toBe("block");
}

/**
 * jsdom will not move `document.activeElement` onto an unknown element.
 * Electron's `<webview>` is focusable, so these tests give it a tabindex
 * before asking the helper to focus it.
 */
function focusableGuestWebview(registrationId: string): HTMLElement {
  const { webview } = guestNodes(registrationId);
  webview.tabIndex = 0;
  return webview;
}

function focusNotesField(): HTMLInputElement {
  const notes = document.createElement("input");
  notes.setAttribute("aria-label", "Notes");
  document.body.appendChild(notes);
  notes.focus();
  return notes;
}

const PRESENTED_A: BrowserGuestTilePlacement = {
  registrationId: REGISTRATION_A,
  instanceId: INSTANCE_A,
  viewTabId: "view-1",
  viewTabKind: "epic",
  paneId: "pane-1",
  presented: true,
  viewport: null,
};

const HIDDEN_A: BrowserGuestTilePlacement = {
  ...PRESENTED_A,
  presented: false,
};

/** How far short of exact a scale is drawn first. */
const NEAR = 0.9999;

describe("focusBrowserGuest", () => {
  it("focuses the presented guest webview", () => {
    const bridge = new FakeBrowserViewBridge({});
    startHost(bridge, NOOP_ACTIVATE);
    bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
    setOwnedPlacement(Symbol("tile"), PRESENTED_A);
    const webview = focusableGuestWebview(REGISTRATION_A);
    const notes = focusNotesField();
    try {
      expect(document.activeElement).toBe(notes);

      focusBrowserGuest(REGISTRATION_A);

      expect(document.activeElement).toBe(webview);
    } finally {
      notes.remove();
    }
  });

  it("takes no focus a menu that saved its page puts back once the page has left the screen", () => {
    const bridge = new FakeBrowserViewBridge({});
    startHost(bridge, NOOP_ACTIVATE);
    bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
    setOwnedPlacement(Symbol("tile"), PRESENTED_A);
    const webview = focusableGuestWebview(REGISTRATION_A);
    webview.focus();
    const saved = document.activeElement;
    if (!(saved instanceof HTMLElement)) throw new Error("nothing focused");
    const menu = focusNotesField();
    try {
      setOwnedPlacement(Symbol("tile"), { ...PRESENTED_A, presented: false });

      saved.focus();

      expect(document.activeElement).toBe(menu);
    } finally {
      menu.remove();
    }
  });

  it("leaves the keyboard where it is while the guest is off screen", () => {
    const bridge = new FakeBrowserViewBridge({});
    startHost(bridge, NOOP_ACTIVATE);
    bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
    focusableGuestWebview(REGISTRATION_A);
    const notes = focusNotesField();
    try {
      focusBrowserGuest(REGISTRATION_A);
      expect(document.activeElement).toBe(notes);

      setOwnedPlacement(Symbol("tile"), { ...PRESENTED_A, presented: false });
      focusBrowserGuest(REGISTRATION_A);
      expect(document.activeElement).toBe(notes);
    } finally {
      notes.remove();
    }
  });

  it("does nothing for an unknown registration", () => {
    const bridge = new FakeBrowserViewBridge({});
    startHost(bridge, NOOP_ACTIVATE);
    bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
    focusableGuestWebview(REGISTRATION_A);
    const notes = focusNotesField();
    try {
      focusBrowserGuest("missing-registration");

      expect(document.activeElement).toBe(notes);
    } finally {
      notes.remove();
    }
  });
});

describe("focusBrowserGuestOnceShown", () => {
  /**
   * An address submitted while its guest is parked, with an agent's input in
   * flight there and the real guard running.
   */
  function parkedGuestUnderAgent(): {
    readonly bridge: FakeBrowserViewBridge;
    readonly webview: HTMLElement;
    readonly address: HTMLInputElement;
  } {
    const bridge = new FakeBrowserViewBridge({});
    hostDisposers.push(startAgentFocusGuard(bridge));
    startHost(bridge, NOOP_ACTIVATE);
    bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
    const webview = focusableGuestWebview(REGISTRATION_A);
    const address = focusNotesField();
    bridge.emitAgentFocusSignal({
      kind: "begin",
      bracketId: "b-agent",
      registrationId: REGISTRATION_A,
      agentRegistrationIds: [REGISTRATION_A],
    });
    return { bridge, webview, address };
  }

  function claimedByApp(bridge: FakeBrowserViewBridge): boolean {
    return bridge.agentFocusReports.some(
      (report) => report.kind === "appFocusesTile",
    );
  }

  it("hands the keyboard to the page once it is on screen, and not before", () => {
    const { bridge, webview, address } = parkedGuestUnderAgent();
    try {
      focusBrowserGuestOnceShown(REGISTRATION_A, address);
      expect(document.activeElement).toBe(address);
      expect(claimedByApp(bridge)).toBe(false);

      setOwnedPlacement(Symbol("tile"), PRESENTED_A);

      expect(document.activeElement).toBe(webview);
      expect(claimedByApp(bridge)).toBe(true);
    } finally {
      address.remove();
    }
  });

  it("drops the hand-off if the address blurs to the body and is then refocused", () => {
    const { address } = parkedGuestUnderAgent();
    try {
      focusBrowserGuestOnceShown(REGISTRATION_A, address);
      address.blur();
      expect(document.activeElement).toBe(document.body);
      address.focus();

      setOwnedPlacement(Symbol("tile"), PRESENTED_A);

      expect(document.activeElement).toBe(address);
    } finally {
      address.remove();
    }
  });

  it("keeps the hand-off when the window deactivates and the address keeps its caret", () => {
    const { webview, address } = parkedGuestUnderAgent();
    try {
      focusBrowserGuestOnceShown(REGISTRATION_A, address);
      const windowFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
      address.dispatchEvent(new FocusEvent("blur"));
      window.dispatchEvent(new FocusEvent("blur"));
      expect(document.activeElement).toBe(address);
      windowFocus.mockReturnValue(true);
      window.dispatchEvent(new FocusEvent("focus"));

      setOwnedPlacement(Symbol("tile"), PRESENTED_A);

      expect(document.activeElement).toBe(webview);
    } finally {
      address.remove();
    }
  });

  it("hands nothing over once cancelled", () => {
    const { address } = parkedGuestUnderAgent();
    try {
      const cancel = focusBrowserGuestOnceShown(REGISTRATION_A, address);
      cancel();

      setOwnedPlacement(Symbol("tile"), PRESENTED_A);

      expect(document.activeElement).toBe(address);
    } finally {
      address.remove();
    }
  });

  it("hands the keyboard over at once to a page already on screen", () => {
    const { webview, address } = parkedGuestUnderAgent();
    try {
      setOwnedPlacement(Symbol("tile"), PRESENTED_A);
      address.focus();

      focusBrowserGuestOnceShown(REGISTRATION_A, address);

      expect(document.activeElement).toBe(webview);
    } finally {
      address.remove();
    }
  });
});

describe("a guest whose input is held", () => {
  function mountedGuest(): {
    readonly bridge: FakeBrowserViewBridge;
    readonly webview: HTMLElement;
  } {
    const bridge = new FakeBrowserViewBridge({});
    startHost(bridge, NOOP_ACTIVATE);
    bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
    const webview = focusableGuestWebview(REGISTRATION_A);
    vi.spyOn(webview, "getBoundingClientRect").mockReturnValue(
      new DOMRect(10, 10, 100, 100),
    );
    setOwnedPlacement(Symbol("tile"), PRESENTED_A);
    return { bridge, webview };
  }

  function hold(bridge: FakeBrowserViewBridge, held: boolean): void {
    bridge.emitGuestInputHeld({ registrationId: REGISTRATION_A, held });
  }

  it("restores a menu's held-guest focus into its bracket without reporting an agent move", () => {
    const bridge = new FakeBrowserViewBridge({});
    const nativeFocus = Reflect.get(HTMLElement.prototype, "focus");
    const guardHandlers = new Map<string, EventListener>();
    const addEventListener = window.addEventListener;
    const captureGuard = vi
      .spyOn(window, "addEventListener")
      .mockImplementation((type, listener, options) => {
        if (
          type === "blur" &&
          options === true &&
          typeof listener === "function"
        ) {
          guardHandlers.set(type, listener);
        }
        Reflect.apply(addEventListener, window, [type, listener, options]);
      });
    // Electron's own `focus()`: the page's window blur fires inside the call.
    class TestWebviewElement extends HTMLElement {
      focus(): void {
        Reflect.apply(nativeFocus, this, []);
        const blur = guardHandlers.get("blur");
        if (blur === undefined) throw new Error("missing guard blur listener");
        const trustedBlur = new Proxy(new Event("blur"), {
          get: (event, property) => {
            if (property === "isTrusted") return true;
            if (property === "target") return window;
            const value: unknown = Reflect.get(event, property);
            return typeof value === "function"
              ? (...args: unknown[]): unknown => {
                  const result: unknown = Reflect.apply(value, event, args);
                  return result;
                }
              : value;
          },
        });
        blur(trustedBlur);
      }
    }
    defineElectronWebview(TestWebviewElement);
    const stopGuard = startAgentFocusGuard(bridge);
    captureGuard.mockRestore();
    let menu: HTMLInputElement | null = null;
    try {
      startHost(bridge, NOOP_ACTIVATE);
      bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
      setOwnedPlacement(Symbol("tile"), PRESENTED_A);
      const webview = focusableGuestWebview(REGISTRATION_A);
      Object.setPrototypeOf(webview, TestWebviewElement.prototype);
      webview.focus();
      expect(bridge.agentFocusReports).toContainEqual({
        kind: "appFocusesTile",
        registrationId: REGISTRATION_A,
      });
      hold(bridge, true);
      const catcher = document.activeElement;
      if (!(catcher instanceof HTMLElement)) {
        throw new Error("expected key catcher");
      }
      menu = focusNotesField();
      hold(bridge, false);
      bridge.emitAgentFocusSignal({
        kind: "begin",
        bracketId: "b-menu-restore",
        registrationId: REGISTRATION_A,
        agentRegistrationIds: [REGISTRATION_A],
      });
      const reportsBeforeRestore = bridge.agentFocusReports.filter(
        (report) => report.kind === "appFocusesTile",
      ).length;
      let reportPrecededFocus = false;
      webview.addEventListener("focus", () => {
        reportPrecededFocus =
          bridge.agentFocusReports.filter(
            (report) =>
              report.kind === "appFocusesTile" &&
              report.registrationId === REGISTRATION_A,
          ).length > reportsBeforeRestore;
      });
      catcher.focus();

      expect(document.activeElement).toBe(webview);
      expect(reportPrecededFocus).toBe(true);
      expect(bridge.agentFocusReports).toContainEqual({
        kind: "appFocusesTile",
        registrationId: REGISTRATION_A,
      });
      expect(
        bridge.agentFocusReports.some(
          (report) => report.kind === "tileTookFocus",
        ),
      ).toBe(false);
      bridge.emitAgentFocusSignal({ kind: "end", bracketId: "b-menu-restore" });
      expect(document.activeElement).toBe(webview);
    } finally {
      menu?.remove();
      stopGuard();
    }
  });

  /** A key where focus is, and whether the app's own listeners heard it. */
  function type(init: KeyboardEventInit): {
    readonly prevented: boolean;
    readonly heard: boolean;
  } {
    let heard = false;
    const hear = (): void => {
      heard = true;
    };
    window.addEventListener("keydown", hear, true);
    const event = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      ...init,
    });
    document.activeElement?.dispatchEvent(event);
    window.removeEventListener("keydown", hear, true);
    return { prevented: event.defaultPrevented, heard };
  }

  /** The pointer over the wrapper, which gets it while the webview does not. */
  function pointAt(
    webview: HTMLElement,
    event: MouseEvent,
  ): { readonly prevented: boolean } {
    webview.parentElement?.dispatchEvent(event);
    return { prevented: event.defaultPrevented };
  }

  /** What was reported, without the catcher's focus changes. */
  function inputReports(
    bridge: FakeBrowserViewBridge,
  ): readonly BrowserViewGuestHeldInputReport[] {
    return bridge.guestHeldInputReports.filter(
      ({ kind }) => kind !== "focused" && kind !== "blurred",
    );
  }

  const MOD = isMac() ? { metaKey: true } : { ctrlKey: true };
  const INSIDE = { bubbles: true, cancelable: true, clientX: 50, clientY: 50 };
  const OUTSIDE = { ...INSIDE, clientX: 150 };
  const KEY_A = {
    kind: "key",
    registrationId: REGISTRATION_A,
    input: {
      key: "a",
      code: "KeyA",
      control: false,
      meta: false,
      shift: false,
      alt: false,
      isAutoRepeat: false,
    },
  };

  it("reports a key typed at it while it had focus", () => {
    const { bridge, webview } = mountedGuest();
    webview.focus();
    hold(bridge, true);

    type({ key: "a", code: "KeyA" });

    expect(inputReports(bridge)).toEqual([KEY_A]);
  });

  it.each<{
    readonly name: string;
    readonly init: KeyboardEventInit;
    readonly outcome: { readonly prevented: boolean; readonly heard: boolean };
  }>([
    {
      name: "a letter",
      init: { key: "a", code: "KeyA" },
      outcome: { prevented: true, heard: false },
    },
    {
      name: "the browser's new tab",
      init: { key: "t", code: "KeyT", ...MOD },
      outcome: { prevented: true, heard: false },
    },
    {
      name: "the browser's zoom",
      init: { key: "=", code: "Equal", ...MOD },
      outcome: { prevented: true, heard: false },
    },
    {
      name: "a menu's shortcut",
      init: { key: "r", code: "KeyR", shiftKey: true, ...MOD },
      outcome: { prevented: false, heard: false },
    },
    {
      name: "undo, whatever the app binds there",
      init: { key: "z", code: "KeyK", ...MOD },
      outcome: { prevented: false, heard: false },
    },
    {
      name: "a chord the app forwards from a guest",
      init: { key: "k", code: "KeyK", ...MOD },
      outcome: { prevented: false, heard: true },
    },
    {
      name: "that chord held down",
      init: { key: "k", code: "KeyK", repeat: true, ...MOD },
      outcome: { prevented: true, heard: false },
    },
  ])("reports $name, and gives the app only what a guest forwards", (typed) => {
    const { bridge, webview } = mountedGuest();
    registerReservedBrowserChords(
      createFakeRunnerHost({ browserView: bridge }),
      getDefaultBindings(),
      { landingSurfaceActive: false },
    );
    webview.focus();
    hold(bridge, true);

    expect(type(typed.init)).toEqual(typed.outcome);

    expect(inputReports(bridge)).toEqual([
      {
        ...KEY_A,
        input: {
          ...KEY_A.input,
          key: typed.init.key,
          code: typed.init.code,
          control: typed.init.ctrlKey === true,
          meta: typed.init.metaKey === true,
          shift: typed.init.shiftKey === true,
          isAutoRepeat: typed.init.repeat === true,
        },
      },
    ]);
  });

  it("tells main while focus is in what the app draws over its page", async () => {
    const { bridge } = mountedGuest();
    hold(bridge, true);
    const overlay = browserGuestOverlay(REGISTRATION_A);
    if (overlay === null) throw new Error("no overlay");
    const field = document.createElement("input");
    overlay.appendChild(field);
    const focusReports = () =>
      bridge.guestHeldInputReports
        .map(({ kind }) => kind)
        .filter((kind) => kind === "focused" || kind === "blurred");

    field.focus();
    expect(focusReports()).toEqual(["focused"]);

    // The window losing focus leaves it there, as for the catcher.
    field.dispatchEvent(new FocusEvent("blur"));
    field.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    expect(focusReports()).toEqual(["focused"]);

    focusNotesField().remove();
    expect(focusReports()).toEqual(["focused", "blurred"]);

    field.focus();
    field.blur();
    expect(focusReports()).toEqual([
      "focused",
      "blurred",
      "focused",
      "blurred",
    ]);

    // A card that goes with the focus in it raises no focus event, and the
    // page it hands focus back to may raise none either.
    field.focus();
    const reported = Promise.withResolvers<void>();
    const report = bridge.reportGuestHeldInput.bind(bridge);
    vi.spyOn(bridge, "reportGuestHeldInput").mockImplementation((input) => {
      const completion = report(input);
      if (focusReports().length === 6) void completion.then(reported.resolve);
      return completion;
    });
    field.remove();
    await reported.promise;
    expect(focusReports()).toEqual([
      "focused",
      "blurred",
      "focused",
      "blurred",
      "focused",
      "blurred",
    ]);
  });

  it("tells main while the app page holds focus for it, the window's own focus aside", async () => {
    const { bridge, webview } = mountedGuest();
    webview.focus();
    hold(bridge, true);
    const focusReports = () =>
      bridge.guestHeldInputReports
        .map(({ kind }) => kind)
        .filter((kind) => kind === "focused" || kind === "blurred");
    expect(focusReports()).toEqual(["focused"]);

    document.activeElement?.dispatchEvent(new FocusEvent("blur"));
    expect(focusReports()).toEqual(["focused"]);

    const notes = focusNotesField();
    expect(focusReports()).toEqual(["focused", "blurred"]);
    notes.remove();

    webview.focus();
    hold(bridge, false);
    await vi.waitFor(() => expect(document.activeElement).toBe(webview));
    expect(focusReports()).toEqual([
      "focused",
      "blurred",
      "focused",
      "blurred",
    ]);
  });

  it("keeps the pointer over its page, and only there, from the app's history and menus", () => {
    const { bridge, webview } = mountedGuest();
    const heard: string[] = [];
    const hear = (event: Event): void => {
      heard.push(event.type);
    };
    const types = ["wheel", "auxclick", "contextmenu"] as const;
    for (const type of types) window.addEventListener(type, hear, true);
    const point = (at: MouseEventInit): void => {
      pointAt(webview, new WheelEvent("wheel", at));
      pointAt(webview, new MouseEvent("auxclick", { button: 3, ...at }));
      pointAt(webview, new MouseEvent("contextmenu", at));
    };
    try {
      hold(bridge, true);
      point(INSIDE);
      expect(heard).toEqual([]);

      point(OUTSIDE);
      hold(bridge, false);
      point(INSIDE);
      expect(heard).toEqual([...types, ...types]);
    } finally {
      for (const type of types) window.removeEventListener(type, hear, true);
    }
  });

  it("catches keys of a guest focused after its input was held", () => {
    const { bridge, webview } = mountedGuest();
    hold(bridge, true);

    webview.focus();
    type({ key: "a", code: "KeyA" });

    expect(inputReports(bridge)).toEqual([KEY_A]);
  });

  it("catches keys of a guest the app hands focus to while its input is held", () => {
    const { bridge, webview } = mountedGuest();
    // Electron's <webview> takes focus without a focus event in the app page.
    vi.spyOn(webview, "focus").mockImplementation(() => undefined);
    const notes = focusNotesField();
    try {
      hold(bridge, true);

      focusBrowserGuest(REGISTRATION_A);
      type({ key: "a", code: "KeyA" });

      expect(inputReports(bridge)).toEqual([KEY_A]);
    } finally {
      notes.remove();
    }
  });

  it("reports a press on its page, and takes the keys typed after it", () => {
    const { bridge, webview } = mountedGuest();
    hold(bridge, true);
    expect(webview.style.pointerEvents).toBe("none");

    pointAt(webview, new PointerEvent("pointerdown", INSIDE));
    const down = pointAt(webview, new MouseEvent("mousedown", INSIDE));
    type({ key: "a", code: "KeyA" });

    expect(down.prevented).toBe(true);
    expect(inputReports(bridge)).toEqual([
      { kind: "pointer", registrationId: REGISTRATION_A },
      KEY_A,
    ]);
  });

  it("reports a scroll over its page", () => {
    const { bridge, webview } = mountedGuest();
    hold(bridge, true);

    pointAt(webview, new WheelEvent("wheel", INSIDE));

    expect(inputReports(bridge)).toEqual([
      { kind: "wheel", registrationId: REGISTRATION_A },
    ]);
  });

  it("leaves a press or scroll outside its page, or not held, alone", () => {
    const { bridge, webview } = mountedGuest();
    const point = (at: MouseEventInit): void => {
      pointAt(webview, new PointerEvent("pointerdown", at));
      pointAt(webview, new WheelEvent("wheel", at));
      expect(pointAt(webview, new MouseEvent("mousedown", at)).prevented).toBe(
        false,
      );
    };
    point(INSIDE);
    hold(bridge, true);
    point(OUTSIDE);
    hold(bridge, false);
    point(INSIDE);

    expect(inputReports(bridge)).toEqual([]);
    expect(webview.style.pointerEvents).toBe("");
  });

  it("leaves focus and keys elsewhere alone", () => {
    const { bridge } = mountedGuest();
    const notes = focusNotesField();
    try {
      hold(bridge, true);
      type({ key: "a", code: "KeyA" });
      hold(bridge, false);

      expect(document.activeElement).toBe(notes);
      expect(inputReports(bridge)).toEqual([]);
    } finally {
      notes.remove();
    }
  });

  it("focuses the guest synchronously when its held catcher still owns focus", () => {
    const { bridge, webview } = mountedGuest();
    webview.focus();
    hold(bridge, true);
    expect(document.activeElement).not.toBe(webview);

    hold(bridge, false);
    expect(inputReports(bridge)).toEqual([]);
    expect(document.activeElement).toBe(webview);
  });

  it("resolves a held key catcher to its presented guest and marked tile", () => {
    const { bridge, webview } = mountedGuest();
    const tile = document.createElement("div");
    markBrowserGuestTile(tile, REGISTRATION_A);
    document.body.appendChild(tile);

    try {
      webview.focus();
      hold(bridge, true);
      const catcher = document.activeElement;
      if (!(catcher instanceof HTMLElement)) {
        throw new Error("expected held guest key catcher");
      }

      expect(catcher).not.toBe(webview);
      expect(browserGuestTileOf(catcher)).toBe(tile);
      expect(sameBrowserGuest(webview, catcher)).toBe(true);
    } finally {
      tile.remove();
    }
  });

  it("gets the focus a menu puts back after the hold, as a held one keeps it", () => {
    const { bridge, webview } = mountedGuest();
    webview.focus();
    hold(bridge, true);
    const saved = document.activeElement;
    if (!(saved instanceof HTMLElement)) throw new Error("nothing focused");
    const menu = focusNotesField();
    try {
      saved.focus({ preventScroll: true });
      expect(document.activeElement).toBe(saved);

      menu.focus();
      hold(bridge, false);
      saved.focus({ preventScroll: true });
      expect(document.activeElement).toBe(webview);
    } finally {
      menu.remove();
    }
  });

  it("takes no focus a menu puts back once its page has left the screen", () => {
    const { bridge, webview } = mountedGuest();
    webview.focus();
    hold(bridge, true);
    const saved = document.activeElement;
    if (!(saved instanceof HTMLElement)) throw new Error("nothing focused");
    const menu = focusNotesField();
    try {
      hold(bridge, false);
      setOwnedPlacement(Symbol("tile"), { ...PRESENTED_A, presented: false });

      saved.focus({ preventScroll: true });

      expect(document.activeElement).toBe(menu);
    } finally {
      menu.remove();
    }
  });

  it("gets the focus the agent focus guard puts back after the hold", () => {
    const { bridge, webview } = mountedGuest();
    bridge.emitGuestMountRequested(mountRequest(REGISTRATION_B, PARTITION_B));
    const agentTile = focusableGuestWebview(REGISTRATION_B);
    // Chromium moves focus for an agent's input; no page script calls for it.
    const moveFocus: typeof agentTile.focus = Reflect.get(
      HTMLElement.prototype,
      "focus",
    );
    const stopGuard = startAgentFocusGuard(bridge);
    try {
      webview.focus();
      hold(bridge, true);
      bridge.emitAgentFocusSignal({
        kind: "begin",
        bracketId: "b1",
        registrationId: REGISTRATION_B,
        agentRegistrationIds: [REGISTRATION_B],
      });
      Reflect.apply(moveFocus, agentTile, []);
      hold(bridge, false);
      bridge.emitAgentFocusSignal({ kind: "end", bracketId: "b1" });

      expect(document.activeElement).toBe(webview);
    } finally {
      stopGuard();
    }
  });

  describe("bracketOpened guestScale", () => {
    function placeGuest(scale: number, presented: boolean) {
      const bridge = new FakeBrowserViewBridge({});
      startHost(bridge, NOOP_ACTIVATE);
      bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
      const owner = Symbol("tile");
      const place = (next: number): void => {
        setOwnedPlacement(owner, {
          registrationId: REGISTRATION_A,
          instanceId: INSTANCE_A,
          viewTabId: "view-1",
          viewTabKind: "epic",
          paneId: "pane-1",
          presented,
          viewport: {
            width: 402,
            height: 600,
            scale: next,
            autoFit: true,
            requestId: null,
          },
        });
      };
      place(scale);
      return { bridge, place };
    }
    const begin = (bracketId: string) =>
      ({
        kind: "begin",
        bracketId,
        registrationId: REGISTRATION_A,
        agentRegistrationIds: [REGISTRATION_A],
      }) as const;

    it("carries the presented guest's applied scale, as it changes", () => {
      const { bridge, place } = placeGuest(217 / 402, true);
      const stopGuard = startAgentFocusGuard(bridge);
      try {
        bridge.emitAgentFocusSignal(begin("b1"));
        place(335 / 402);
        bridge.emitAgentFocusSignal(begin("b2"));

        expect(bridge.agentFocusReports).toContainEqual({
          kind: "bracketOpened",
          bracketId: "b1",
          guestScale: 217 / 402,
        });
        expect(bridge.agentFocusReports).toContainEqual({
          kind: "bracketOpened",
          bracketId: "b2",
          guestScale: 335 / 402,
        });
      } finally {
        stopGuard();
      }
    });

    it("omits it for a presented unit scale", () => {
      const { bridge } = placeGuest(1, true);
      const stopGuard = startAgentFocusGuard(bridge);
      try {
        bridge.emitAgentFocusSignal(begin("b1"));

        expect(bridge.agentFocusReports).toContainEqual({
          kind: "bracketOpened",
          bracketId: "b1",
        });
      } finally {
        stopGuard();
      }
    });

    it("omits it for a hidden non-unit placement, also after a remote viewport request", () => {
      const { bridge } = placeGuest(217 / 402, false);
      const stopGuard = startAgentFocusGuard(bridge);
      try {
        bridge.emitAgentFocusSignal(begin("b1"));
        bridge.emitGuestViewportRequested({
          requestId: "remote-viewport",
          registrationId: REGISTRATION_A,
          revision: 1,
          width: 402,
          height: 600,
          intent: { mode: "fixed", width: 402, height: 600 },
          zoom: 1,
          remoteHolder: true,
        });
        bridge.emitAgentFocusSignal(begin("b2"));

        expect(guestNodes(REGISTRATION_A).webview.style.transform).toBe(
          "scale(1)",
        );
        for (const bracketId of ["b1", "b2"]) {
          expect(bridge.agentFocusReports).toContainEqual({
            kind: "bracketOpened",
            bracketId,
          });
        }
      } finally {
        stopGuard();
      }
    });
  });

  it("keeps catching across synchronous focus handbacks", () => {
    const { bridge, webview } = mountedGuest();
    webview.focus();
    expect(document.activeElement).toBe(webview);
    hold(bridge, true);
    const catcher = document.activeElement;
    expect(catcher).not.toBe(webview);
    hold(bridge, false);
    expect(document.activeElement).toBe(webview);
    hold(bridge, true);
    expect(document.activeElement).toBe(catcher);

    type({ key: "a", code: "KeyA" });

    expect(inputReports(bridge)).toEqual([KEY_A]);
  });
});

describe("browserGuestCssAnchorName", () => {
  it("prefixes the registration id as a dashed-ident", () => {
    expect(browserGuestCssAnchorName(REGISTRATION_A)).toBe(ANCHOR_A);
    expect(
      browserGuestCssAnchorName("550e8400-e29b-41d4-a716-446655440000"),
    ).toBe("--traycer-bv-550e8400-e29b-41d4-a716-446655440000");
  });
});

describe("browserGuestCssSheetAnchorName", () => {
  it("prefixes the view tab id as a dashed-ident, distinct from the registration anchor", () => {
    expect(browserGuestCssSheetAnchorName("view-1")).toBe(
      "--traycer-sheet-view-1",
    );
    expect(browserGuestCssSheetAnchorName(REGISTRATION_A)).not.toBe(
      browserGuestCssAnchorName(REGISTRATION_A),
    );
  });
});

// Browser-tile risk (sheet-shell): a guest's outer `sheetClipper`
// rounds it to the content sheet of the epic TAB it is presented on, so two
// guests on two different tabs must never share - or cross-clip to - the
// wrong sheet, and a guest dragged to a different tab must follow.
describe("the outer sheet clipper anchors to the owning view tab", () => {
  it("gives each of two presented guests its own view tab's sheet anchor", () => {
    const bridge = new FakeBrowserViewBridge({});
    startHost(bridge, NOOP_ACTIVATE);
    bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
    bridge.emitGuestMountRequested(mountRequest(REGISTRATION_B, PARTITION_B));
    const ownerA = Symbol("tile-a");
    const ownerB = Symbol("tile-b");
    setOwnedPlacement(ownerA, {
      registrationId: REGISTRATION_A,
      instanceId: INSTANCE_A,
      viewTabId: "view-1",
      viewTabKind: "epic",
      paneId: "pane-1",
      presented: true,
      viewport: null,
    });
    setOwnedPlacement(ownerB, {
      registrationId: REGISTRATION_B,
      instanceId: "tile-2",
      viewTabId: "view-2",
      viewTabKind: "epic",
      paneId: "pane-1",
      presented: true,
      viewport: null,
    });

    const sheetA = guestNodes(REGISTRATION_A).sheetClipper;
    const sheetB = guestNodes(REGISTRATION_B).sheetClipper;
    expect(sheetA).not.toBe(sheetB);
    expect(sheetA.style.getPropertyValue("position-anchor")).toBe(
      browserGuestCssSheetAnchorName("view-1"),
    );
    expect(sheetB.style.getPropertyValue("position-anchor")).toBe(
      browserGuestCssSheetAnchorName("view-2"),
    );
    expect(sheetA.dataset.browserGuestSheet).toBe("view-1");
    expect(sheetB.dataset.browserGuestSheet).toBe("view-2");
  });

  it("re-anchors the same sheet clipper when a guest's placement moves to a different view tab", () => {
    const bridge = new FakeBrowserViewBridge({});
    startHost(bridge, NOOP_ACTIVATE);
    bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
    const owner = Symbol("tile");
    setOwnedPlacement(owner, {
      registrationId: REGISTRATION_A,
      instanceId: INSTANCE_A,
      viewTabId: "view-1",
      viewTabKind: "epic",
      paneId: "pane-1",
      presented: true,
      viewport: null,
    });
    const before = guestNodes(REGISTRATION_A).sheetClipper;
    expect(before.dataset.browserGuestSheet).toBe("view-1");

    // Same registration - its tile dragged into a different epic tab's split
    // slot, exactly like `paneId` already does in the sibling test above.
    setOwnedPlacement(owner, {
      registrationId: REGISTRATION_A,
      instanceId: INSTANCE_A,
      viewTabId: "view-2",
      viewTabKind: "epic",
      paneId: "pane-1",
      presented: true,
      viewport: null,
    });
    const after = guestNodes(REGISTRATION_A).sheetClipper;
    expect(after).toBe(before); // re-anchored in place, never remounted
    expect(after.dataset.browserGuestSheet).toBe("view-2");
    expect(after.style.getPropertyValue("position-anchor")).toBe(
      browserGuestCssSheetAnchorName("view-2"),
    );
    expect(before.style.getPropertyValue("position-anchor")).not.toBe(
      browserGuestCssSheetAnchorName("view-1"),
    );
  });
});

describe("persistent browser guest host", () => {
  it("acknowledges a remote-holder viewport from the measured guest size immediately", async () => {
    const bridge = new FakeBrowserViewBridge({});
    let resolveReport: () => void = () => undefined;
    const reported = new Promise<void>((resolve) => {
      resolveReport = resolve;
    });
    const reportGuestViewportResult =
      bridge.reportGuestViewportResult.bind(bridge);
    vi.spyOn(bridge, "reportGuestViewportResult").mockImplementation(
      (input) => {
        const result = reportGuestViewportResult(input);
        resolveReport();
        return result;
      },
    );
    startHost(bridge, NOOP_ACTIVATE);
    bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
    const owner = Symbol("tile");
    setOwnedPlacement(owner, {
      registrationId: REGISTRATION_A,
      instanceId: INSTANCE_A,
      viewTabId: "view-1",
      viewTabKind: "epic",
      paneId: "pane-1",
      presented: true,
      viewport: {
        width: 800,
        height: 600,
        scale: 1,
        autoFit: true,
        requestId: null,
      },
    });
    const guest = guestNodes(REGISTRATION_A);
    setMeasuredGuestSize(guest.webview, 800, 600);

    bridge.emitGuestViewportRequested({
      requestId: "remote-viewport",
      registrationId: REGISTRATION_A,
      revision: 1,
      width: 800,
      height: 600,
      intent: { mode: "fixed", width: 800, height: 600 },
      zoom: 1,
      remoteHolder: true,
    });

    await reported;
    expect(bridge.guestViewportResultCalls).toEqual([
      expect.objectContaining({
        requestId: "remote-viewport",
        registrationId: REGISTRATION_A,
        revision: 1,
        applied: true,
        squeeze: 1,
      }),
    ]);
  });

  it("reports where a shown page is drawn, and no corner for a parked one", async () => {
    const bridge = new FakeBrowserViewBridge({});
    startHost(bridge, NOOP_ACTIVATE);
    bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
    const owner = Symbol("tile");
    setOwnedPlacement(owner, { ...PRESENTED_A, presented: false });
    const guest = guestNodes(REGISTRATION_A);
    setMeasuredGuestSize(guest.webview, 800, 600);
    vi.spyOn(guest.webview, "getBoundingClientRect").mockReturnValue(
      new DOMRect(40, 60, 800, 600),
    );
    const request = {
      registrationId: REGISTRATION_A,
      width: 800,
      height: 600,
      intent: { mode: "fixed", width: 800, height: 600 },
      zoom: 1,
      remoteHolder: true,
    } as const;

    bridge.emitGuestViewportRequested({
      ...request,
      requestId: "parked",
      revision: 1,
    });
    await waitForViewportRequest();
    setOwnedPlacement(owner, PRESENTED_A);
    bridge.emitGuestViewportRequested({
      ...request,
      requestId: "shown",
      revision: 2,
    });
    await waitForViewportRequest();

    expect(
      bridge.guestViewportResultCalls.map(({ requestId, corner }) => ({
        requestId,
        corner,
      })),
    ).toEqual([
      { requestId: "parked", corner: null },
      { requestId: "shown", corner: { x: 40, y: 60 } },
    ]);
  });

  describe("a remote holder's confirmed size", () => {
    /** The host's answer at `revision`, with the size it applied, if any. */
    function fitState(
      revision: number,
      applied: BrowserViewportState["applied"],
    ): BrowserViewportState {
      return {
        sessionId: "session-1",
        tabId: "tab-1",
        intent: { mode: "fit" },
        applied,
        revision,
        source: "user",
        fitOwnerId: null,
        touch: false,
      };
    }

    /** A Fit asked for by this holder, laid out and confirmed. */
    async function confirmFit(
      bridge: FakeBrowserViewBridge,
      owner: symbol,
      fit: {
        readonly revision: number;
        readonly width: number;
        readonly height: number;
        readonly remoteHolder: boolean;
      },
    ): Promise<void> {
      const { revision, width, height, remoteHolder } = fit;
      const requestId = `fit-${revision}`;
      // A remote holder's size is read as the request arrives.
      setMeasuredGuestSize(guestNodes(REGISTRATION_A).webview, width, height);
      bridge.emitGuestViewportRequested({
        requestId,
        registrationId: REGISTRATION_A,
        revision,
        width,
        height,
        intent: { mode: "fit" },
        zoom: 1,
        remoteHolder,
      });
      setOwnedPlacement(owner, {
        ...PRESENTED_A,
        viewport: { width, height, scale: 1, autoFit: true, requestId },
      });
      await waitForViewportRequest();
      confirmBrowserGuestViewport({
        registrationId: REGISTRATION_A,
        state: fitState(revision, { width, height, dpr: 2 }),
        zoom: 1,
      });
    }

    function mounted() {
      const bridge = new FakeBrowserViewBridge({});
      startHost(bridge, NOOP_ACTIVATE);
      bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
      return { bridge, owner: Symbol("tile") };
    }

    const PHONE_FIT = {
      revision: 1,
      width: 390,
      height: 844,
      remoteHolder: true,
    };
    const DESKTOP_FIT = {
      revision: 2,
      width: 800,
      height: 600,
      remoteHolder: false,
    };

    async function keptPhoneFit() {
      const host = mounted();
      await confirmFit(host.bridge, host.owner, PHONE_FIT);
      expect(readBrowserGuestViewport(REGISTRATION_A)).toMatchObject({
        requestId: "fit-1",
        confirmed: true,
      });
      return host;
    }

    it("is kept for a Fit with no density", async () => {
      await keptPhoneFit();
    });

    it("goes when the desktop's own Fit is confirmed", async () => {
      const { bridge, owner } = await keptPhoneFit();

      await confirmFit(bridge, owner, DESKTOP_FIT);

      expect(readBrowserGuestViewport(REGISTRATION_A)).toBeNull();
    });

    it("goes when a newer revision has no applied size", async () => {
      await keptPhoneFit();

      confirmBrowserGuestViewport({
        registrationId: REGISTRATION_A,
        state: fitState(2, null),
        zoom: 1,
      });

      expect(readBrowserGuestViewport(REGISTRATION_A)).toBeNull();
    });

    it("is not kept for the desktop's own Fit", async () => {
      const { bridge, owner } = mounted();

      await confirmFit(bridge, owner, DESKTOP_FIT);

      expect(bridge.guestViewportResultCalls).toHaveLength(1);
      expect(readBrowserGuestViewport(REGISTRATION_A)).toBeNull();
    });
  });

  describe("guest identity", () => {
    it("keeps the guest identity while applying fixed scale and reset acknowledgements", async () => {
      vi.useFakeTimers();
      const bridge = new FakeBrowserViewBridge({});
      startHost(bridge, NOOP_ACTIVATE);
      bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
      const owner = Symbol("tile");
      setOwnedPlacement(owner, {
        registrationId: REGISTRATION_A,
        instanceId: INSTANCE_A,
        viewTabId: "view-1",
        viewTabKind: "epic",
        paneId: "pane-1",
        presented: true,
        viewport: {
          width: 640,
          height: 480,
          scale: 0.5,
          autoFit: true,
          requestId: null,
        },
      });
      const first = guestNodes(REGISTRATION_A);

      bridge.emitGuestViewportRequested({
        requestId: "viewport-1",
        registrationId: REGISTRATION_A,
        revision: 1,
        width: 800,
        height: 600,
        intent: { mode: "fixed", width: 800, height: 600 },
        zoom: 1,
        remoteHolder: false,
      });
      setOwnedPlacement(owner, {
        registrationId: REGISTRATION_A,
        instanceId: INSTANCE_A,
        viewTabId: "view-1",
        viewTabKind: "epic",
        paneId: "pane-1",
        presented: true,
        viewport: {
          width: 800,
          height: 600,
          scale: 0.5,
          autoFit: true,
          requestId: "viewport-1",
        },
      });
      setMeasuredGuestSize(first.webview, 800, 600);
      await waitForViewportRequest();
      expect(bridge.guestViewportResultCalls).toEqual([
        {
          requestId: "viewport-1",
          registrationId: REGISTRATION_A,
          revision: 1,
          applied: true,
          squeeze: 0.5,
          corner: { x: 0, y: 0 },
        },
      ]);
      expect(guestNodes(REGISTRATION_A).wrapper).toBe(first.wrapper);
      expect(guestNodes(REGISTRATION_A).webview).toBe(first.webview);
      expect(first.webview.style.width).toBe("800px");
      expect(first.webview.style.height).toBe("600px");
      await drawFrame();
      expect(first.webview.style.transform).toBe("scale(0.5)");

      bridge.emitGuestViewportRequested({
        requestId: "viewport-reset",
        registrationId: REGISTRATION_A,
        revision: 2,
        width: 1280,
        height: 800,
        intent: { mode: "fit" },
        zoom: 1,
        remoteHolder: false,
      });
      setOwnedPlacement(owner, {
        registrationId: REGISTRATION_A,
        instanceId: INSTANCE_A,
        viewTabId: "view-1",
        viewTabKind: "epic",
        paneId: "pane-1",
        presented: true,
        viewport: {
          width: 1280,
          height: 800,
          scale: 1,
          autoFit: true,
          requestId: "viewport-reset",
        },
      });
      setMeasuredGuestSize(first.webview, 1280, 800);
      await waitForViewportRequest();
      expect(bridge.guestViewportResultCalls.at(-1)).toEqual({
        requestId: "viewport-reset",
        registrationId: REGISTRATION_A,
        revision: 2,
        applied: true,
        squeeze: 1,
        corner: { x: 0, y: 0 },
      });
      expect(guestNodes(REGISTRATION_A).webview).toBe(first.webview);
      expect(first.webview.style.width).toBe("1280px");
      expect(first.webview.style.height).toBe("800px");
      await drawFrame();
      expect(first.webview.style.transform).toBe("scale(1)");
    });

    it("keeps native viewport snapshots pending until the matching host state", async () => {
      const bridge = new FakeBrowserViewBridge({});
      startHost(bridge, NOOP_ACTIVATE);
      bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
      const owner = Symbol("tile");
      setOwnedPlacement(owner, {
        registrationId: REGISTRATION_A,
        instanceId: INSTANCE_A,
        viewTabId: "view-1",
        viewTabKind: "epic",
        paneId: "pane-1",
        presented: true,
        viewport: {
          width: 640,
          height: 480,
          scale: 1,
          autoFit: false,
          requestId: null,
        },
      });
      const guest = guestNodes(REGISTRATION_A);
      bridge.emitGuestViewportRequested({
        requestId: "snapshot-fixed",
        registrationId: REGISTRATION_A,
        revision: 7,
        width: 801,
        height: 601,
        intent: { mode: "fixed", width: 801, height: 601 },
        zoom: 1.25,
        remoteHolder: false,
      });
      setOwnedPlacement(owner, {
        registrationId: REGISTRATION_A,
        instanceId: INSTANCE_A,
        viewTabId: "view-1",
        viewTabKind: "epic",
        paneId: "pane-1",
        presented: true,
        viewport: {
          width: 801,
          height: 601,
          scale: 0.8,
          autoFit: false,
          requestId: "snapshot-fixed",
        },
      });
      setMeasuredGuestSize(guest.webview, 801, 601);
      await waitForViewportRequest();

      const pending = readBrowserGuestViewport(REGISTRATION_A);
      expect(pending).toMatchObject({
        confirmed: false,
        height: 601,
        requestId: "snapshot-fixed",
        width: 801,
        zoom: 1.25,
      });
      const olderState: BrowserViewportState = {
        sessionId: "session-1",
        tabId: "tab-1",
        intent: { mode: "fixed", width: 801, height: 601 },
        applied: { width: 801, height: 601, dpr: 1 },
        revision: 6,
        source: "user",
        fitOwnerId: null,
        touch: false,
      };
      confirmBrowserGuestViewport({
        registrationId: REGISTRATION_A,
        state: olderState,
        zoom: 1.25,
      });
      expect(readBrowserGuestViewport(REGISTRATION_A)?.confirmed).toBe(false);

      confirmBrowserGuestViewport({
        registrationId: REGISTRATION_A,
        state: { ...olderState, revision: 7 },
        zoom: 1.25,
      });
      expect(readBrowserGuestViewport(REGISTRATION_A)).toMatchObject({
        confirmed: true,
        height: 601,
        width: 801,
        zoom: 1.25,
      });

      confirmBrowserGuestViewport({
        registrationId: REGISTRATION_A,
        state: {
          ...olderState,
          applied: null,
          intent: { mode: "fit" },
          revision: 8,
        },
        zoom: 1.25,
      });
      expect(readBrowserGuestViewport(REGISTRATION_A)).toBeNull();
    });

    it("finishes a Fit the host kept unconfirmed once the guest lays it out", async () => {
      const bridge = new FakeBrowserViewBridge({});
      startHost(bridge, NOOP_ACTIVATE);
      bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
      const guest = guestNodes(REGISTRATION_A);
      bridge.emitGuestViewportRequested({
        requestId: "viewport-fit",
        registrationId: REGISTRATION_A,
        revision: 1,
        width: 800,
        height: 600,
        intent: { mode: "fit" },
        zoom: 1,
        remoteHolder: false,
      });
      // A window that draws no frames never reports an applied size, so the
      // host keeps the Fit at the request's own revision. A new tab holds the
      // same state before its first Fit lands.
      const unconfirmedFit: BrowserViewportState = {
        sessionId: "session-1",
        tabId: "tab-1",
        intent: { mode: "fit" },
        applied: null,
        revision: 1,
        source: "user",
        fitOwnerId: null,
        touch: false,
      };

      confirmBrowserGuestViewport({
        registrationId: REGISTRATION_A,
        state: unconfirmedFit,
        zoom: 1,
      });
      expect(readBrowserGuestViewport(REGISTRATION_A)).toMatchObject({
        confirmed: false,
        requestId: "viewport-fit",
      });

      setMeasuredGuestSize(guest.webview, 800, 600);
      await waitForViewportRequest();
      expect(bridge.guestViewportResultCalls).toEqual([
        {
          requestId: "viewport-fit",
          registrationId: REGISTRATION_A,
          revision: 1,
          applied: true,
          squeeze: 1,
          corner: null,
        },
      ]);

      confirmBrowserGuestViewport({
        registrationId: REGISTRATION_A,
        state: unconfirmedFit,
        zoom: 1,
      });
      expect(readBrowserGuestViewport(REGISTRATION_A)).toBeNull();
    });

    it("waits for the matching presented placement before applying native layout", async () => {
      const bridge = new FakeBrowserViewBridge({});
      startHost(bridge, NOOP_ACTIVATE);
      bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
      const owner = Symbol("tile");
      setOwnedPlacement(owner, {
        registrationId: REGISTRATION_A,
        instanceId: INSTANCE_A,
        viewTabId: "view-1",
        viewTabKind: "epic",
        paneId: "pane-1",
        presented: true,
        viewport: {
          width: 640,
          height: 480,
          scale: 1,
          autoFit: true,
          requestId: null,
        },
      });
      const guest = guestNodes(REGISTRATION_A);

      bridge.emitGuestViewportRequested({
        requestId: "viewport-layout",
        registrationId: REGISTRATION_A,
        revision: 1,
        width: 800,
        height: 600,
        intent: { mode: "fixed", width: 800, height: 600 },
        zoom: 1,
        remoteHolder: false,
      });
      expect(bridge.guestViewportResultCalls).toHaveLength(0);
      expect(guest.webview.style.width).toBe("640px");

      setOwnedPlacement(owner, {
        registrationId: REGISTRATION_A,
        instanceId: INSTANCE_A,
        viewTabId: "view-1",
        viewTabKind: "epic",
        paneId: "pane-1",
        presented: true,
        viewport: {
          width: 800,
          height: 600,
          scale: 1,
          autoFit: true,
          requestId: "viewport-layout",
        },
      });
      setMeasuredGuestSize(guest.webview, 800, 600);
      await waitForViewportRequest();
      expect(guest.webview.style.width).toBe("800px");
      expect(guest.webview.style.height).toBe("600px");
    });

    it("keeps a manual oversized scale while a native viewport request is pending", async () => {
      vi.useFakeTimers();
      const bridge = new FakeBrowserViewBridge({});
      startHost(bridge, NOOP_ACTIVATE);
      bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
      const owner = Symbol("tile");
      setOwnedPlacement(owner, {
        registrationId: REGISTRATION_A,
        instanceId: INSTANCE_A,
        viewTabId: "view-1",
        viewTabKind: "epic",
        paneId: "pane-1",
        presented: true,
        viewport: {
          width: 640,
          height: 480,
          scale: 2,
          autoFit: false,
          requestId: null,
        },
      });
      const manual = guestNodes(REGISTRATION_A);
      bridge.emitGuestViewportRequested({
        requestId: "viewport-manual",
        registrationId: REGISTRATION_A,
        revision: 1,
        width: 800,
        height: 600,
        intent: { mode: "fixed", width: 800, height: 600 },
        zoom: 1,
        remoteHolder: false,
      });
      await drawFrame();
      await drawFrame();
      expect(manual.webview.style.transform).toBe("scale(2)");

      setOwnedPlacement(owner, {
        registrationId: REGISTRATION_A,
        instanceId: INSTANCE_A,
        viewTabId: "view-1",
        viewTabKind: "epic",
        paneId: "pane-1",
        presented: true,
        viewport: {
          width: 800,
          height: 600,
          scale: 2,
          autoFit: false,
          requestId: "viewport-manual",
        },
      });
      setMeasuredGuestSize(manual.webview, 800, 600);
      await waitForViewportRequest();
      Object.defineProperty(manual.wrapper, "clientWidth", {
        configurable: true,
        value: 640,
      });
      Object.defineProperty(manual.wrapper, "clientHeight", {
        configurable: true,
        value: 480,
      });
      bridge.emitGuestViewportRequested({
        requestId: "viewport-auto-fit",
        registrationId: REGISTRATION_A,
        revision: 2,
        width: 800,
        height: 600,
        intent: { mode: "fit" },
        zoom: 1,
        remoteHolder: false,
      });
      // A fit request cannot reuse the prior manual presentation. Until the
      // matching React placement arrives, the stale scale remains in place.
      expect(manual.webview.style.transform).toBe("scale(2)");

      setOwnedPlacement(owner, {
        registrationId: REGISTRATION_A,
        instanceId: INSTANCE_A,
        viewTabId: "view-1",
        viewTabKind: "epic",
        paneId: "pane-1",
        presented: true,
        viewport: {
          width: 800,
          height: 600,
          scale: 0.8,
          autoFit: true,
          requestId: "viewport-auto-fit",
        },
      });
      await waitForViewportRequest();
      await drawFrame();
      expect(manual.webview.style.transform).toBe("scale(0.8)");
    });

    it("keeps the same wrapper parent, webview node, and partition across placement and pane changes", () => {
      const bridge = new FakeBrowserViewBridge({});
      const first = recordingActivate();
      startHost(bridge, first.activate);
      bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));

      const created = guestNodes(REGISTRATION_A);
      expect(created.sheetClipper.parentNode).toBe(created.host);
      expect(created.clipper.parentNode).toBe(created.sheetClipper);
      expect(created.wrapper.parentNode).toBe(created.clipper);
      expect(created.webview.parentNode).toBe(created.wrapper);
      expect(created.webview.tagName).toBe("WEBVIEW");
      expect(created.webview.getAttribute("src")).toBe(
        `about:blank#${REGISTRATION_A}`,
      );
      expect(created.webview.getAttribute("partition")).toBe(PARTITION_A);
      expect(created.webview.style.display).toBe("flex");
      expect(created.wrapper.getAttribute("data-browser-guest-state")).toBe(
        "unbound",
      );

      const owner = Symbol("tile");
      setOwnedPlacement(owner, {
        registrationId: REGISTRATION_A,
        instanceId: INSTANCE_A,
        viewTabId: "view-1",
        viewTabKind: "epic",
        paneId: "pane-1",
        presented: true,
        viewport: null,
      });
      const presented = guestNodes(REGISTRATION_A);
      expect(presented.clipper).toBe(created.clipper);
      expect(presented.sheetClipper).toBe(created.sheetClipper);
      expect(presented.sheetClipper.parentNode).toBe(created.host);
      expect(presented.clipper.parentNode).toBe(presented.sheetClipper);
      expect(presented.wrapper).toBe(created.wrapper);
      expect(presented.webview).toBe(created.webview);
      expect(presented.wrapper.parentNode).toBe(presented.clipper);
      expect(presented.webview.parentNode).toBe(created.wrapper);
      expect(presented.wrapper.style.getPropertyValue("position-anchor")).toBe(
        ANCHOR_A,
      );
      expect(
        presented.sheetClipper.style.getPropertyValue("position-anchor"),
      ).toBe(browserGuestCssSheetAnchorName("view-1"));
      expect(presented.sheetClipper.dataset.browserGuestSheet).toBe("view-1");

      setOwnedPlacement(owner, {
        registrationId: REGISTRATION_A,
        instanceId: INSTANCE_A,
        viewTabId: "view-1",
        viewTabKind: "epic",
        paneId: "pane-2",
        presented: true,
        viewport: null,
      });
      const moved = guestNodes(REGISTRATION_A);
      expect(moved.clipper).toBe(created.clipper);
      expect(moved.sheetClipper).toBe(created.sheetClipper);
      expect(moved.sheetClipper.parentNode).toBe(created.host);
      expect(moved.clipper.parentNode).toBe(moved.sheetClipper);
      expect(moved.wrapper).toBe(created.wrapper);
      expect(moved.webview).toBe(created.webview);
      expect(moved.wrapper.parentNode).toBe(moved.clipper);
      expect(moved.webview.parentNode).toBe(created.wrapper);
      expect(moved.webview.getAttribute("partition")).toBe(PARTITION_A);
      expect(moved.wrapper.style.getPropertyValue("position-anchor")).toBe(
        ANCHOR_A,
      );
      expect(moved.wrapper.getAttribute(HOSTED_TILE_PANE_ID_ATTRIBUTE)).toBe(
        "pane-2",
      );

      dispatchPointerDown(moved.wrapper);
      expect(first.focuses).toEqual([]);
      expect(first.pointerDowns).toHaveLength(1);
      expect(first.pointerDowns[0]?.viewTabId).toBe("view-1");
      expect(first.pointerDowns[0]?.paneId).toBe("pane-2");

      setOwnedPlacement(owner, {
        registrationId: REGISTRATION_A,
        instanceId: INSTANCE_A,
        viewTabId: "view-1",
        viewTabKind: "epic",
        paneId: "pane-2",
        presented: false,
        viewport: null,
      });
      const retained = guestNodes(REGISTRATION_A);
      expect(retained.clipper).toBe(created.clipper);
      expect(retained.sheetClipper).toBe(created.sheetClipper);
      expect(retained.sheetClipper.parentNode).toBe(created.host);
      expect(retained.clipper.parentNode).toBe(retained.sheetClipper);
      expect(retained.wrapper).toBe(created.wrapper);
      expect(retained.webview).toBe(created.webview);
      expect(retained.wrapper.parentNode).toBe(retained.clipper);
      // A guest leaving the presented state (still owned, just not on stage)
      // relinquishes its sheet anchor - nothing should be clipping to a sheet
      // it no longer belongs to.
      expect(retained.sheetClipper.dataset.browserGuestSheet).toBeUndefined();
    });

    it("applies a placement that arrived before the matching mount without recreating later", () => {
      const bridge = new FakeBrowserViewBridge({});
      startHost(bridge, NOOP_ACTIVATE);
      const owner = Symbol("tile");
      setOwnedPlacement(owner, {
        registrationId: REGISTRATION_A,
        instanceId: INSTANCE_A,
        viewTabId: "view-1",
        viewTabKind: "epic",
        paneId: "pane-1",
        presented: true,
        viewport: null,
      });
      expect(queryWrapper(REGISTRATION_A)).toBeNull();

      bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
      const first = guestNodes(REGISTRATION_A);
      expect(first.wrapper.getAttribute("data-browser-guest-state")).toBe(
        "presented",
      );

      setOwnedPlacement(owner, {
        registrationId: REGISTRATION_A,
        instanceId: INSTANCE_A,
        viewTabId: "view-1",
        viewTabKind: "epic",
        paneId: "pane-1",
        presented: true,
        viewport: null,
      });
      const again = guestNodes(REGISTRATION_A);
      expect(again.wrapper).toBe(first.wrapper);
      expect(again.webview).toBe(first.webview);
    });
  });

  describe("mount and release incarnation", () => {
    it("treats a duplicate mount of the same registrationId as a no-op", () => {
      const bridge = new FakeBrowserViewBridge({});
      startHost(bridge, NOOP_ACTIVATE);
      bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
      const first = guestNodes(REGISTRATION_A);

      bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_B));
      const again = guestNodes(REGISTRATION_A);
      expect(again.wrapper).toBe(first.wrapper);
      expect(again.webview).toBe(first.webview);
      expect(again.webview.getAttribute("partition")).toBe(PARTITION_A);
      expect(first.host.querySelectorAll("webview")).toHaveLength(1);
    });

    it("releases only the matching registration and ignores a stale unknown id", () => {
      const bridge = new FakeBrowserViewBridge({});
      startHost(bridge, NOOP_ACTIVATE);
      bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
      bridge.emitGuestMountRequested(mountRequest(REGISTRATION_B, PARTITION_B));
      const guestA = guestNodes(REGISTRATION_A);
      const guestB = guestNodes(REGISTRATION_B);

      bridge.emitGuestReleaseRequested({ registrationId: "unknown-reg" });
      expect(queryWrapper(REGISTRATION_A)).toBe(guestA.wrapper);
      expect(queryWrapper(REGISTRATION_B)).toBe(guestB.wrapper);
      expect(guestA.webview.parentNode).toBe(guestA.wrapper);
      expect(guestB.webview.parentNode).toBe(guestB.wrapper);

      bridge.emitGuestReleaseRequested({ registrationId: REGISTRATION_A });
      expect(queryWrapper(REGISTRATION_A)).toBeNull();
      const remaining = guestNodes(REGISTRATION_B);
      expect(remaining.wrapper).toBe(guestB.wrapper);
      expect(remaining.webview).toBe(guestB.webview);
      expect(remaining.webview.getAttribute("partition")).toBe(PARTITION_B);

      bridge.emitGuestReleaseRequested({ registrationId: REGISTRATION_A });
      expect(queryWrapper(REGISTRATION_A)).toBeNull();
      expect(queryWrapper(REGISTRATION_B)).toBe(guestB.wrapper);
    });

    it("blurs a focused presented guest through presentation-loss on matching release", () => {
      const bridge = new FakeBrowserViewBridge({});
      startHost(bridge, NOOP_ACTIVATE);
      bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
      const { webview } = guestNodes(REGISTRATION_A);
      const owner = Symbol("tile");
      setOwnedPlacement(owner, {
        registrationId: REGISTRATION_A,
        instanceId: INSTANCE_A,
        viewTabId: "view-1",
        viewTabKind: "epic",
        paneId: "pane-1",
        presented: true,
        viewport: null,
      });

      webview.tabIndex = 0;
      webview.focus();
      expect(document.activeElement).toBe(webview);

      let usedPresentationLoss = false;
      webview.addEventListener("blur", () => {
        usedPresentationLoss = isPresentationLossBlur();
      });

      bridge.emitGuestReleaseRequested({ registrationId: REGISTRATION_A });
      expect(queryWrapper(REGISTRATION_A)).toBeNull();
      expect(document.activeElement).not.toBe(webview);
      expect(usedPresentationLoss).toBe(true);
    });

    it("keeps a live placement across stop and start so remount is presented", () => {
      const bridge = new FakeBrowserViewBridge({});
      const stop = startHost(bridge, NOOP_ACTIVATE);
      const owner = Symbol("tile");
      setOwnedPlacement(owner, {
        registrationId: REGISTRATION_A,
        instanceId: INSTANCE_A,
        viewTabId: "view-1",
        viewTabKind: "epic",
        paneId: "pane-1",
        presented: true,
        viewport: null,
      });
      bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
      const first = guestNodes(REGISTRATION_A);
      expect(first.wrapper.getAttribute("data-browser-guest-state")).toBe(
        "presented",
      );

      stop();
      expect(queryHost()).toBeNull();
      expect(queryWrapper(REGISTRATION_A)).toBeNull();

      startHost(bridge, NOOP_ACTIVATE);
      bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
      const remounted = guestNodes(REGISTRATION_A);
      expect(remounted.wrapper).not.toBe(first.wrapper);
      expect(remounted.wrapper.getAttribute("data-browser-guest-state")).toBe(
        "presented",
      );
    });

    it("ignores a superseded host's disposer", () => {
      const bridge = new FakeBrowserViewBridge({});
      const stale = startHost(bridge, NOOP_ACTIVATE);
      // The superseded host element is unreachable once replaced; drop it so
      // `queryHost` names exactly the live one.
      queryHost()?.remove();
      startHost(bridge, NOOP_ACTIVATE);
      const live = queryHost();

      stale();

      expect(queryHost()).toBe(live);
    });
  });

  describe("presentation states", () => {
    it("maps presented, retained, and unbound onto visibility and interactivity", () => {
      const bridge = new FakeBrowserViewBridge({});
      startHost(bridge, NOOP_ACTIVATE);
      bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
      const { wrapper } = guestNodes(REGISTRATION_A);

      expect(wrapper.getAttribute("data-browser-guest-state")).toBe("unbound");
      expectParkedPosture(wrapper);
      expect(wrapper.inert).toBe(true);
      expect(wrapper.getAttribute("aria-hidden")).toBe("true");
      expect(wrapper.hasAttribute(HOSTED_TILE_INSTANCE_ID_ATTRIBUTE)).toBe(
        false,
      );

      const owner = Symbol("tile");
      setOwnedPlacement(owner, {
        registrationId: REGISTRATION_A,
        instanceId: INSTANCE_A,
        viewTabId: "view-1",
        viewTabKind: "draft",
        paneId: "pane-1",
        presented: true,
        viewport: null,
      });
      expect(wrapper.getAttribute("data-browser-guest-state")).toBe(
        "presented",
      );
      expect(wrapper.style.position).toBe("fixed");
      expect(wrapper.style.getPropertyValue("position-anchor")).toBe(ANCHOR_A);
      expect(wrapper.style.opacity).toBe("1");
      expect(wrapper.style.transform).toBe("");
      expect(wrapper.style.filter).toBe("");
      expect(wrapper.style.pointerEvents).toBe("auto");
      expect(wrapper.style.display).toBe("block");
      expect(wrapper.inert).toBe(false);
      expect(wrapper.hasAttribute("aria-hidden")).toBe(false);
      expect(wrapper.getAttribute(HOSTED_TILE_INSTANCE_ID_ATTRIBUTE)).toBe(
        INSTANCE_A,
      );
      expect(wrapper.getAttribute(HOSTED_TILE_PANE_ID_ATTRIBUTE)).toBe(
        "pane-1",
      );
      expect(wrapper.getAttribute(HOSTED_TILE_VIEW_TAB_ID_ATTRIBUTE)).toBe(
        "view-1",
      );
      expect(wrapper.getAttribute(HOSTED_TILE_VIEW_TAB_KIND_ATTRIBUTE)).toBe(
        "draft",
      );

      setOwnedPlacement(owner, {
        registrationId: REGISTRATION_A,
        instanceId: INSTANCE_A,
        viewTabId: "view-1",
        viewTabKind: "draft",
        paneId: "pane-1",
        presented: false,
        viewport: null,
      });
      expect(wrapper.getAttribute("data-browser-guest-state")).toBe("retained");
      // Retained keeps the unbound parked posture. A guest is captured only
      // while the compositor draws it, and `display: none`, `opacity: 0` and
      // an off-viewport box each stop that.
      expectParkedPosture(wrapper);
      expect(wrapper.style.getPropertyValue("position-anchor")).toBe("");
      expect(wrapper.inert).toBe(true);
      expect(wrapper.getAttribute("aria-hidden")).toBe("true");
      expect(wrapper.hasAttribute(HOSTED_TILE_INSTANCE_ID_ATTRIBUTE)).toBe(
        false,
      );
      expect(wrapper.hasAttribute(HOSTED_TILE_VIEW_TAB_KIND_ATTRIBUTE)).toBe(
        false,
      );

      clearBrowserGuestTilePlacement(Symbol("other-owner"), REGISTRATION_A);
      expect(wrapper.getAttribute("data-browser-guest-state")).toBe("retained");

      clearBrowserGuestTilePlacement(owner, REGISTRATION_A);
      expect(wrapper.getAttribute("data-browser-guest-state")).toBe("unbound");
      expectParkedPosture(wrapper);
      expect(wrapper.inert).toBe(true);
      expect(wrapper.getAttribute("aria-hidden")).toBe("true");
    });

    it("keeps an overlay over the page while it is presented, and none otherwise", () => {
      const bridge = new FakeBrowserViewBridge({});
      startHost(bridge, NOOP_ACTIVATE);
      const changes = vi.fn();
      const unsubscribe = subscribeBrowserGuestOverlays(changes);
      bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
      const { wrapper } = guestNodes(REGISTRATION_A);
      const overlay = browserGuestOverlay(REGISTRATION_A);
      if (overlay === null) throw new Error("no overlay");
      expect(changes).toHaveBeenCalledTimes(1);
      // A later sibling of the page in its clip paints over the page.
      expect(overlay.parentElement).toBe(wrapper.parentElement);
      expect(
        wrapper.compareDocumentPosition(overlay) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).not.toBe(0);
      expect(overlay.style.display).toBe("none");

      const owner = Symbol("tile");
      const placement: BrowserGuestTilePlacement = {
        registrationId: REGISTRATION_A,
        instanceId: INSTANCE_A,
        viewTabId: "view-1",
        viewTabKind: "epic",
        paneId: "pane-1",
        presented: true,
        viewport: null,
      };
      // It fills the clip, the part of the page in view, even when a fixed
      // viewport paints the page wider and taller than its tile.
      const fillsClip = (): void => {
        expect(overlay.style.position).toBe("absolute");
        expect(overlay.style.inset).toBe("0px");
        expect(overlay.style.getPropertyValue("position-anchor")).toBe("");
        expect(overlay.style.pointerEvents).toBe("none");
        expect(overlay.style.display).toBe("");
      };
      setOwnedPlacement(owner, placement);
      fillsClip();
      setOwnedPlacement(owner, {
        ...placement,
        viewport: {
          width: 2000,
          height: 1400,
          scale: 1,
          autoFit: false,
          requestId: null,
        },
      });
      fillsClip();

      setOwnedPlacement(owner, { ...placement, presented: false });
      expect(overlay.style.display).toBe("none");

      bridge.emitGuestReleaseRequested({ registrationId: REGISTRATION_A });
      expect(browserGuestOverlay(REGISTRATION_A)).toBeNull();
      expect(overlay.isConnected).toBe(false);
      expect(changes).toHaveBeenCalledTimes(2);
      unsubscribe();
    });

    it("blurs an active guest through presentation-loss before leaving presented", () => {
      const bridge = new FakeBrowserViewBridge({});
      startHost(bridge, NOOP_ACTIVATE);
      bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
      const { wrapper, webview } = guestNodes(REGISTRATION_A);
      const owner = Symbol("tile");
      setOwnedPlacement(owner, {
        registrationId: REGISTRATION_A,
        instanceId: INSTANCE_A,
        viewTabId: "view-1",
        viewTabKind: "epic",
        paneId: "pane-1",
        presented: true,
        viewport: null,
      });

      webview.tabIndex = 0;
      webview.focus();
      expect(document.activeElement).toBe(webview);

      let usedPresentationLoss = false;
      webview.addEventListener("blur", () => {
        usedPresentationLoss = isPresentationLossBlur();
      });

      setOwnedPlacement(owner, {
        registrationId: REGISTRATION_A,
        instanceId: INSTANCE_A,
        viewTabId: "view-1",
        viewTabKind: "epic",
        paneId: "pane-1",
        presented: false,
        viewport: null,
      });
      expect(document.activeElement).not.toBe(webview);
      expect(wrapper.contains(document.activeElement)).toBe(false);
      expect(usedPresentationLoss).toBe(true);
      expect(wrapper.getAttribute("data-browser-guest-state")).toBe("retained");
    });

    it("keeps the size a presented guest was laid out at when its tile is hidden", () => {
      const bridge = new FakeBrowserViewBridge({});
      startHost(bridge, NOOP_ACTIVATE);
      bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
      const { wrapper, webview } = guestNodes(REGISTRATION_A);
      const owner = Symbol("tile");
      setOwnedPlacement(owner, {
        registrationId: REGISTRATION_A,
        instanceId: INSTANCE_A,
        viewTabId: "view-1",
        viewTabKind: "epic",
        paneId: "pane-1",
        presented: true,
        viewport: null,
      });

      // The frame the guest was laid out in its tile, where the anchor resolves.
      setMeasuredGuestSize(webview, 797, 877);
      triggerGuestResizeObservers();

      // React hides the tile before the host hears of it, so a read at the hide
      // finds no anchor and measures the bare 300x150 webview.
      setMeasuredGuestSize(webview, 300, 150);
      setOwnedPlacement(owner, {
        registrationId: REGISTRATION_A,
        instanceId: INSTANCE_A,
        viewTabId: "view-1",
        viewTabKind: "epic",
        paneId: "pane-1",
        presented: false,
        viewport: null,
      });

      expect(wrapper.getAttribute("data-browser-guest-state")).toBe("retained");
      expect(webview.style.width).toBe("797px");
      expect(webview.style.height).toBe("877px");
    });
  });

  describe("draw holds", () => {
    function placement(presented: boolean): BrowserGuestTilePlacement {
      return {
        registrationId: REGISTRATION_A,
        instanceId: INSTANCE_A,
        viewTabId: "view-1",
        viewTabKind: "epic",
        paneId: "pane-1",
        presented,
        viewport: null,
      };
    }

    /** Frames run only when the test fires them, so the count is observable. */
    function controlAnimationFrames(): { readonly fire: () => void } {
      const queued: FrameRequestCallback[] = [];
      vi.stubGlobal(
        "requestAnimationFrame",
        (callback: FrameRequestCallback) => {
          queued.push(callback);
          return queued.length;
        },
      );
      return {
        fire: () => {
          const batch = queued.splice(0);
          for (const callback of batch) callback(0);
        },
      };
    }

    /** Lets the host's promise chain deliver an acknowledgement. */
    async function flushAcknowledgement(): Promise<void> {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
    }

    it("parks an unbound and a retained guest off screen and undrawn", () => {
      const bridge = new FakeBrowserViewBridge({});
      startHost(bridge, NOOP_ACTIVATE);
      bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
      const { wrapper } = guestNodes(REGISTRATION_A);
      expectParkedPosture(wrapper);

      setOwnedPlacement(Symbol("tile"), placement(false));
      expect(wrapper.getAttribute("data-browser-guest-state")).toBe("retained");
      expectParkedPosture(wrapper);
    });

    it("draws an unbound guest for a hold, acknowledging only after two frames, and parks it on release", async () => {
      const frames = controlAnimationFrames();
      const bridge = new FakeBrowserViewBridge({});
      startHost(bridge, NOOP_ACTIVATE);
      bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
      const { wrapper } = guestNodes(REGISTRATION_A);

      bridge.emitGuestDrawHoldRequested({
        holdId: "hold-1",
        registrationId: REGISTRATION_A,
      });
      expectDrawHeldPosture(wrapper);
      await flushAcknowledgement();
      expect(bridge.guestDrawHoldAppliedCalls).toEqual([]);

      frames.fire();
      await flushAcknowledgement();
      expect(bridge.guestDrawHoldAppliedCalls).toEqual([]);

      frames.fire();
      await flushAcknowledgement();
      expect(bridge.guestDrawHoldAppliedCalls).toEqual([
        { holdId: "hold-1", registrationId: REGISTRATION_A, applied: true },
      ]);

      bridge.emitGuestDrawHoldReleased({
        holdId: "hold-1",
        registrationId: REGISTRATION_A,
      });
      expectParkedPosture(wrapper);
    });

    it("fits a held guest to the window using its current viewport", () => {
      controlAnimationFrames();
      const bridge = new FakeBrowserViewBridge({});
      startHost(bridge, NOOP_ACTIVATE);
      bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
      const { wrapper, webview } = guestNodes(REGISTRATION_A);
      const owner = Symbol("tile");
      setOwnedPlacement(owner, {
        ...placement(true),
        viewport: {
          width: 357,
          height: 583,
          scale: 1,
          autoFit: false,
          requestId: null,
        },
      });
      setOwnedPlacement(owner, placement(false));

      bridge.emitGuestDrawHoldRequested({
        holdId: "hold-1",
        registrationId: REGISTRATION_A,
      });
      expect(wrapper.getAttribute("data-browser-guest-state")).toBe("retained");
      expectDrawHeldPosture(wrapper);
      expect(wrapper.style.width).toBe("357px");
      expect(wrapper.style.height).toBe("583px");
      expect(wrapper.style.transform).toContain("100vw - 1px) - 1 / 357");
      expect(wrapper.style.transform).toContain("100vh - 1px) - 1 / 583");

      bridge.emitGuestViewportRequested({
        requestId: "held-resize",
        registrationId: REGISTRATION_A,
        revision: 1,
        width: 1280,
        height: 800,
        intent: { mode: "fit" },
        zoom: 1,
        remoteHolder: false,
      });
      expect(webview.style.width).toBe("1280px");
      expect(webview.style.height).toBe("800px");
      expect(wrapper.style.width).toBe("1280px");
      expect(wrapper.style.height).toBe("800px");
      expect(wrapper.style.transform).toContain("100vw - 1px) - 1 / 1280");
      expect(wrapper.style.transform).toContain("100vh - 1px) - 1 / 800");

      setMeasuredGuestSize(webview, 390, 844);
      bridge.emitGuestViewportRequested({
        requestId: "held-remote-resize",
        registrationId: REGISTRATION_A,
        revision: 2,
        width: 390,
        height: 844,
        intent: { mode: "fixed", width: 390, height: 844 },
        zoom: 1,
        remoteHolder: true,
      });
      expect(webview.style.width).toBe("390px");
      expect(webview.style.height).toBe("844px");
      expect(wrapper.style.width).toBe("390px");
      expect(wrapper.style.height).toBe("844px");
      expect(wrapper.style.transform).toContain("100vw - 1px) - 1 / 390");
      expect(wrapper.style.transform).toContain("100vh - 1px) - 1 / 844");

      bridge.emitGuestDrawHoldReleased({
        holdId: "hold-1",
        registrationId: REGISTRATION_A,
      });
      expect(wrapper.getAttribute("data-browser-guest-state")).toBe("retained");
      expectParkedPosture(wrapper);
    });

    /** The wrapper's own visibility at each style pass the host forces on it. */
    function recordForcedVisibility(wrapper: HTMLElement): string[] {
      const seen: string[] = [];
      const real = window.getComputedStyle.bind(window);
      vi.spyOn(window, "getComputedStyle").mockImplementation(
        (element, pseudo) => {
          if (element === wrapper) seen.push(wrapper.style.visibility);
          return real(element, pseudo);
        },
      );
      return seen;
    }

    /** The guest main asks about, mounted and shown in a tile or not. */
    function mountGuestForRehide(presented: boolean): {
      readonly bridge: FakeBrowserViewBridge;
      readonly wrapper: HTMLElement;
      readonly seen: string[];
    } {
      controlAnimationFrames();
      const bridge = new FakeBrowserViewBridge({});
      startHost(bridge, NOOP_ACTIVATE);
      bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
      const { wrapper } = guestNodes(REGISTRATION_A);
      if (presented) setOwnedPlacement(Symbol("tile"), placement(true));
      return { bridge, wrapper, seen: recordForcedVisibility(wrapper) };
    }

    function windowOnScreen(onScreen: boolean): void {
      setDesktopWindowOnScreenReporting(true);
      setDesktopWindowOnScreen(onScreen);
    }

    const REHIDE_REQUEST = {
      requestId: "rehide-1",
      registrationId: REGISTRATION_A,
    };

    it.each([
      ["an unshown guest", false],
      ["a guest shown in a tile", true],
    ])(
      "re-hides %s main asks about while its window is off screen, for one forced style pass",
      async (_label, presented) => {
        windowOnScreen(false);
        const { bridge, wrapper, seen } = mountGuestForRehide(presented);

        bridge.emitGuestFrameRehideRequested(REHIDE_REQUEST);
        await flushAcknowledgement();

        expect(seen).toEqual(["hidden"]);
        expect(wrapper.style.visibility).toBe("");
        expect(bridge.guestFrameRehideCalls).toEqual([
          { ...REHIDE_REQUEST, rehidden: true },
        ]);
      },
    );

    it("declines a re-hide once the window is on screen again, re-hiding nothing", async () => {
      windowOnScreen(true);
      const { bridge, seen } = mountGuestForRehide(true);

      bridge.emitGuestFrameRehideRequested(REHIDE_REQUEST);
      await flushAcknowledgement();

      expect(seen).toEqual([]);
      expect(bridge.guestFrameRehideCalls).toEqual([
        { ...REHIDE_REQUEST, rehidden: false },
      ]);
    });

    it("leaves a guest drawn for another read alone", async () => {
      windowOnScreen(false);
      const { bridge, seen } = mountGuestForRehide(false);
      bridge.emitGuestDrawHoldRequested({
        holdId: "hold-1",
        registrationId: REGISTRATION_A,
      });

      bridge.emitGuestFrameRehideRequested(REHIDE_REQUEST);
      await flushAcknowledgement();

      expect(seen).toEqual([]);
      expect(bridge.guestFrameRehideCalls).toEqual([
        { ...REHIDE_REQUEST, rehidden: true },
      ]);
    });

    it("re-hides nothing on a draw hold's release alone", () => {
      windowOnScreen(false);
      const { bridge, seen } = mountGuestForRehide(false);
      bridge.emitGuestDrawHoldRequested({
        holdId: "hold-1",
        registrationId: REGISTRATION_A,
      });

      bridge.emitGuestDrawHoldReleased({
        holdId: "hold-1",
        registrationId: REGISTRATION_A,
      });

      expect(seen).toEqual([]);
    });

    it("ignores a release carrying a stale holdId", () => {
      controlAnimationFrames();
      const bridge = new FakeBrowserViewBridge({});
      startHost(bridge, NOOP_ACTIVATE);
      bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
      const { wrapper } = guestNodes(REGISTRATION_A);
      bridge.emitGuestDrawHoldRequested({
        holdId: "hold-2",
        registrationId: REGISTRATION_A,
      });

      bridge.emitGuestDrawHoldReleased({
        holdId: "hold-1",
        registrationId: REGISTRATION_A,
      });
      expectDrawHeldPosture(wrapper);

      bridge.emitGuestDrawHoldReleased({
        holdId: "hold-2",
        registrationId: REGISTRATION_A,
      });
      expectParkedPosture(wrapper);
    });

    it("acknowledges a hold for an unknown registration as not applied", async () => {
      const bridge = new FakeBrowserViewBridge({});
      startHost(bridge, NOOP_ACTIVATE);

      bridge.emitGuestDrawHoldRequested({
        holdId: "hold-1",
        registrationId: "reg-unknown",
      });
      await flushAcknowledgement();

      expect(bridge.guestDrawHoldAppliedCalls).toEqual([
        { holdId: "hold-1", registrationId: "reg-unknown", applied: false },
      ]);
    });

    it("keeps a presented guest presented under a hold, and draws it held once its tile goes away", () => {
      controlAnimationFrames();
      const bridge = new FakeBrowserViewBridge({});
      startHost(bridge, NOOP_ACTIVATE);
      bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
      const { wrapper } = guestNodes(REGISTRATION_A);
      const owner = Symbol("tile");
      setOwnedPlacement(owner, placement(true));

      bridge.emitGuestDrawHoldRequested({
        holdId: "hold-1",
        registrationId: REGISTRATION_A,
      });
      expect(wrapper.getAttribute("data-browser-guest-state")).toBe(
        "presented",
      );
      expect(wrapper.style.opacity).toBe("1");
      expect(wrapper.style.transform).toBe("");

      bridge.emitGuestDrawHoldReleased({
        holdId: "hold-1",
        registrationId: REGISTRATION_A,
      });
      expect(wrapper.getAttribute("data-browser-guest-state")).toBe(
        "presented",
      );
      expect(wrapper.style.opacity).toBe("1");

      bridge.emitGuestDrawHoldRequested({
        holdId: "hold-2",
        registrationId: REGISTRATION_A,
      });
      setOwnedPlacement(owner, placement(false));
      expect(wrapper.getAttribute("data-browser-guest-state")).toBe("retained");
      expectDrawHeldPosture(wrapper);

      bridge.emitGuestDrawHoldReleased({
        holdId: "hold-2",
        registrationId: REGISTRATION_A,
      });
      expectParkedPosture(wrapper);
    });

    it("drops a held guest with its removal and treats a later release as a no-op", () => {
      controlAnimationFrames();
      const bridge = new FakeBrowserViewBridge({});
      startHost(bridge, NOOP_ACTIVATE);
      bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
      bridge.emitGuestDrawHoldRequested({
        holdId: "hold-1",
        registrationId: REGISTRATION_A,
      });

      bridge.emitGuestReleaseRequested({ registrationId: REGISTRATION_A });
      expect(queryWrapper(REGISTRATION_A)).toBeNull();

      bridge.emitGuestDrawHoldReleased({
        holdId: "hold-1",
        registrationId: REGISTRATION_A,
      });
      expect(queryWrapper(REGISTRATION_A)).toBeNull();
    });
  });

  describe("pane activation", () => {
    it("routes pointerdown only to pointerDown and capture-phase focus only to focus while presented", () => {
      const bridge = new FakeBrowserViewBridge({});
      const recorded = recordingActivate();
      startHost(bridge, recorded.activate);
      bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
      const { wrapper, webview } = guestNodes(REGISTRATION_A);

      dispatchPointerDown(wrapper);
      dispatchFocus(webview);
      expect(recorded.pointerDowns).toEqual([]);
      expect(recorded.focuses).toEqual([]);

      const owner = Symbol("tile");
      setOwnedPlacement(owner, {
        registrationId: REGISTRATION_A,
        instanceId: INSTANCE_A,
        viewTabId: "view-1",
        viewTabKind: "epic",
        paneId: "pane-1",
        presented: false,
        viewport: null,
      });
      dispatchPointerDown(wrapper);
      dispatchFocus(webview);
      expect(recorded.pointerDowns).toEqual([]);
      expect(recorded.focuses).toEqual([]);

      setOwnedPlacement(owner, {
        registrationId: REGISTRATION_A,
        instanceId: INSTANCE_A,
        viewTabId: "view-1",
        viewTabKind: "epic",
        paneId: "pane-1",
        presented: true,
        viewport: null,
      });
      dispatchPointerDown(wrapper);
      expect(recorded.pointerDowns).toHaveLength(1);
      expect(recorded.focuses).toEqual([]);
      expect(recorded.pointerDowns[0]?.viewTabId).toBe("view-1");
      expect(recorded.pointerDowns[0]?.paneId).toBe("pane-1");
      expect(recorded.pointerDowns[0]?.event.scope).toBe(wrapper);
      expect(recorded.pointerDowns[0]?.event.target).toBe(wrapper);

      dispatchFocus(webview);
      expect(recorded.pointerDowns).toHaveLength(1);
      expect(recorded.focuses).toHaveLength(1);
      expect(recorded.focuses[0]?.viewTabId).toBe("view-1");
      expect(recorded.focuses[0]?.paneId).toBe("pane-1");
      expect(recorded.focuses[0]?.event.scope).toBe(wrapper);
      expect(recorded.focuses[0]?.event.target).toBe(webview);
    });

    it("activates the guest's pane from what the app draws over its page, as from the page", () => {
      const bridge = new FakeBrowserViewBridge({});
      const recorded = recordingActivate();
      startHost(bridge, recorded.activate);
      bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
      const overlay = browserGuestOverlay(REGISTRATION_A);
      if (overlay === null) throw new Error("no overlay");
      const { wrapper } = guestNodes(REGISTRATION_A);
      const field = document.createElement("input");
      overlay.appendChild(field);
      setOwnedPlacement(Symbol("tile"), {
        registrationId: REGISTRATION_A,
        instanceId: INSTANCE_A,
        viewTabId: "view-1",
        viewTabKind: "epic",
        paneId: "pane-1",
        presented: true,
        viewport: null,
      });
      bridge.emitGuestInputHeld({ registrationId: REGISTRATION_A, held: true });

      dispatchPointerDown(field);
      field.focus();

      expect(
        recorded.pointerDowns.map(({ viewTabId, paneId, event }) => [
          viewTabId,
          paneId,
          event.scope,
          event.target,
        ]),
      ).toEqual([["view-1", "pane-1", wrapper, field]]);
      expect(
        recorded.focuses.map(({ viewTabId, paneId, event }) => [
          viewTabId,
          paneId,
          event.scope,
          event.target,
        ]),
      ).toEqual([["view-1", "pane-1", wrapper, field]]);
      // The page's held keys stay where they are: the field keeps its focus.
      expect(document.activeElement).toBe(field);
    });
  });
});

describe("the press relay on a guest", () => {
  function recordPressesOn(target: Element): {
    readonly seen: string[];
    readonly stop: () => void;
  } {
    const seen: string[] = [];
    const record = (event: Event): void => {
      if (event.target === target) seen.push(event.type);
    };
    for (const type of ["pointerdown", "pointerup", "click"])
      document.addEventListener(type, record);
    return {
      seen,
      stop: () => {
        for (const type of ["pointerdown", "pointerup", "click"])
          document.removeEventListener(type, record);
      },
    };
  }

  /**
   * Focus moved into the guest, as the staging Electron renderer reports it:
   * the webview element receives `focus`, and the window blurs with the
   * webview active and the document without focus (the guest is its own web
   * contents).
   */
  function blurIntoGuest(webview: HTMLElement): void {
    webview.setAttribute("tabindex", "-1");
    // Chromium moves it for the press; no page script calls for it.
    const moveFocus: typeof webview.focus = Reflect.get(
      HTMLElement.prototype,
      "focus",
    );
    Reflect.apply(moveFocus, webview, []);
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    window.dispatchEvent(new Event("blur"));
  }

  it("a press into the guest reaches the document as one whole gesture on its webview", () => {
    const bridge = new FakeBrowserViewBridge({});
    startHost(bridge, NOOP_ACTIVATE);
    bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
    const { webview } = guestNodes(REGISTRATION_A);
    const presses = recordPressesOn(webview);

    blurIntoGuest(webview);

    // The pointerup settles what the pointerdown armed (the primary focus
    // coordinator parks focus requests between the two).
    expect(presses.seen).toEqual(["pointerdown", "pointerup", "click"]);
    presses.stop();
  });

  it("a released guest relays nothing", () => {
    const bridge = new FakeBrowserViewBridge({});
    startHost(bridge, NOOP_ACTIVATE);
    bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
    const { webview } = guestNodes(REGISTRATION_A);
    const presses = recordPressesOn(webview);
    bridge.emitGuestReleaseRequested({ registrationId: REGISTRATION_A });

    document.body.appendChild(webview);
    blurIntoGuest(webview);

    expect(presses.seen).toEqual([]);
    presses.stop();
    webview.remove();
  });
});

describe("persistent browser guest host phone density scaling", () => {
  it.each(["resize", "probe", "both", "replacement"])(
    "waits for the active finger to cancel before shrinking a drawn guest on %s",
    async (reason) => {
      vi.useFakeTimers();
      const bridge = new FakeBrowserViewBridge({});
      startHost(bridge, NOOP_ACTIVATE);
      bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
      const { webview } = guestNodes(REGISTRATION_A);
      const id = { registrationId: REGISTRATION_A, requestId: "full-page" };
      setMeasuredGuestSize(webview, 400, 680);
      bridge.emitGuestViewportRequested({
        ...id,
        revision: 1,
        width: 400,
        height: 680,
        intent: { mode: "fit" },
        zoom: 1,
        remoteHolder: true,
        phoneFit: true,
      });
      setOwnedPlacement(Symbol("tile"), {
        registrationId: REGISTRATION_A,
        instanceId: INSTANCE_A,
        viewTabId: "view-1",
        viewTabKind: "epic",
        paneId: "pane-1",
        presented: true,
        viewport: {
          width: 400,
          height: 680,
          scale: 1,
          autoFit: true,
          clipped: true,
          requestId: id.requestId,
        },
      });
      await waitForViewportRequest();
      expect(bridge.guestViewportResultCalls.at(-1)).toMatchObject({
        clipped: true,
      });
      bridge.emitGuestViewportRequested({ ...id, holdScale: true });
      const cancel = Promise.withResolvers<void>();
      const reports = vi
        .spyOn(bridge, "reportGuestViewportResult")
        .mockReturnValueOnce(cancel.promise);
      if (reason === "resize" || reason === "both") {
        vi.stubGlobal("innerHeight", 480);
        window.dispatchEvent(new Event("resize"));
        window.dispatchEvent(new Event("resize"));
      }
      if (reason !== "resize")
        bridge.emitGuestViewportRequested({
          ...id,
          revision: 1,
          fitBlocked: true,
        });
      expect(readBrowserGuestViewport(REGISTRATION_A)?.fitBlocked).not.toBe(
        true,
      );
      expect(reports).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ ...id, beforeFitShrink: true }),
      );
      if (reason === "replacement")
        bridge.emitGuestViewportRequested({
          ...id,
          revision: 1,
          fitBlocked: false,
        });
      else bridge.emitGuestViewportRequested({ ...id, holdScale: false });
      expect(readBrowserGuestViewport(REGISTRATION_A)?.fitDeferred).toBeFalsy();
      await act(async () => {
        cancel.resolve();
        await cancel.promise;
      });
      expect(readBrowserGuestViewport(REGISTRATION_A)).toMatchObject({
        fitDeferred: reason !== "probe",
        fitBlocked: reason === "probe" || reason === "both",
      });
      if (reason === "replacement") {
        bridge.emitGuestViewportRequested({ ...id, holdScale: false });
        expect(readBrowserGuestViewport(REGISTRATION_A)?.fitDeferred).toBe(
          false,
        );
      }
    },
  );

  it("applies enlarged density box, transform displayScale / densityScale, confirmed viewport, and logical retained size", async () => {
    vi.useFakeTimers();
    const bridge = new FakeBrowserViewBridge({});
    startHost(bridge, NOOP_ACTIVATE);
    bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
    const { wrapper, webview } = guestNodes(REGISTRATION_A);
    const owner = Symbol("tile");
    const displayScale = 0.8;

    setOwnedPlacement(owner, {
      registrationId: REGISTRATION_A,
      instanceId: INSTANCE_A,
      viewTabId: "view-1",
      viewTabKind: "epic",
      paneId: "pane-1",
      presented: true,
      viewport: {
        width: 390,
        height: 844,
        scale: displayScale,
        autoFit: true,
        requestId: "req-density-1",
      },
    });
    setMeasuredGuestSize(webview, 975, 2_110);
    bridge.emitGuestViewportRequested({
      requestId: "req-density-1",
      registrationId: REGISTRATION_A,
      revision: 1,
      width: 975,
      height: 2_110,
      intent: { mode: "fit" },
      zoom: 1,
      remoteHolder: true,
      densityScale: 2.5,
      phoneFit: true,
    });

    expect(webview.style.width).toBe("975px");
    expect(webview.style.height).toBe("2110px");
    await drawFrame();
    expect(webview.style.transform).toBe(`scale(${displayScale / 2.5})`);
    expect(browserGuestScale(REGISTRATION_A)).toBeCloseTo(
      displayScale / 2.5,
      6,
    );

    // The last step of the scale, without which nothing is reported yet.
    await drawFrame();
    await waitForViewportRequest();
    expect(bridge.guestViewportResultCalls.at(-1)).toMatchObject({
      requestId: "req-density-1",
      applied: true,
      squeeze: displayScale,
    });

    confirmBrowserGuestViewport({
      registrationId: REGISTRATION_A,
      state: {
        sessionId: "session-1",
        tabId: "tab-1",
        intent: { mode: "fit" },
        applied: { width: 390, height: 844, dpr: 2.5 },
        revision: 1,
        source: "user",
        fitOwnerId: "phone-1",
        touch: true,
      },
      zoom: 1,
    });
    expect(readBrowserGuestViewport(REGISTRATION_A)).toMatchObject({
      requestId: "req-density-1",
      confirmed: true,
      width: 975,
      height: 2_110,
      densityScale: 2.5,
    });

    bridge.emitGuestViewportRequested({
      registrationId: REGISTRATION_A,
      requestId: "req-density-1",
      holdScale: true,
    });
    expect(readBrowserGuestViewport(REGISTRATION_A)?.heldFit).toEqual({
      scale: displayScale,
      clipped: false,
    });

    // Hiding preserves the held scale until the matching release arrives.
    setOwnedPlacement(owner, {
      registrationId: REGISTRATION_A,
      instanceId: INSTANCE_A,
      viewTabId: "view-1",
      viewTabKind: "epic",
      paneId: "pane-1",
      presented: false,
      viewport: null,
    });
    expect(webview.style.transform).toBe(`scale(${displayScale / 2.5})`);
    bridge.emitGuestViewportRequested({
      registrationId: REGISTRATION_A,
      requestId: "req-density-1",
      holdScale: false,
    });
    expect(readBrowserGuestViewport(REGISTRATION_A)?.heldFit).toBeNull();
    expect(webview.style.transform).toBe("scale(0.4)");

    // Draw-holding preserves the logical 390x844 wrapper size.
    bridge.emitGuestDrawHoldRequested({
      holdId: "hold-density-1",
      registrationId: REGISTRATION_A,
    });
    expect(wrapper.style.width).toBe("390px");
    expect(wrapper.style.height).toBe("844px");
    expect(wrapper.style.transform).toContain("100vw - 1px) - 1 / 390");
    expect(wrapper.style.transform).toContain("100vh - 1px) - 1 / 844");

    bridge.emitGuestDrawHoldReleased({
      holdId: "hold-density-1",
      registrationId: REGISTRATION_A,
    });

    // Re-present and drop densityScale (undefined) to verify scale returns to displayScale.
    bridge.emitGuestViewportRequested({
      requestId: "req-density-off",
      registrationId: REGISTRATION_A,
      revision: 2,
      width: 390,
      height: 844,
      intent: { mode: "fit" },
      zoom: 1,
      remoteHolder: false,
    });
    setOwnedPlacement(owner, {
      registrationId: REGISTRATION_A,
      instanceId: INSTANCE_A,
      viewTabId: "view-1",
      viewTabKind: "epic",
      paneId: "pane-1",
      presented: true,
      viewport: {
        width: 390,
        height: 844,
        scale: displayScale,
        autoFit: true,
        requestId: "req-density-off",
      },
    });

    expect(webview.style.width).toBe("390px");
    expect(webview.style.height).toBe("844px");
    await drawFrame();
    expect(webview.style.transform).toBe(`scale(${displayScale})`);
    expect(browserGuestScale(REGISTRATION_A)).toBe(displayScale);
  });
});

describe("a confirmed phone-density box at scale 1", () => {
  it("is kept, so the box stays as asked while the desktop's mouse is in use", async () => {
    vi.useFakeTimers();
    const bridge = new FakeBrowserViewBridge({});
    startHost(bridge, NOOP_ACTIVATE);
    bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
    const { webview } = guestNodes(REGISTRATION_A);
    setOwnedPlacement(Symbol("tile"), {
      registrationId: REGISTRATION_A,
      instanceId: INSTANCE_A,
      viewTabId: "view-1",
      viewTabKind: "epic",
      paneId: "pane-1",
      presented: true,
      viewport: {
        width: 390,
        height: 844,
        scale: 1,
        autoFit: true,
        requestId: "req-unenlarged",
      },
    });
    setMeasuredGuestSize(webview, 390, 844);
    bridge.emitGuestViewportRequested({
      requestId: "req-unenlarged",
      registrationId: REGISTRATION_A,
      revision: 1,
      width: 390,
      height: 844,
      intent: { mode: "fit" },
      zoom: 1,
      remoteHolder: true,
      densityScale: 1,
    });
    await waitForViewportRequest();

    confirmBrowserGuestViewport({
      registrationId: REGISTRATION_A,
      state: {
        sessionId: "session-1",
        tabId: "tab-1",
        intent: { mode: "fit" },
        applied: { width: 390, height: 844, dpr: 2.5 },
        revision: 1,
        source: "user",
        fitOwnerId: "phone-1",
        touch: true,
      },
      zoom: 1,
    });

    expect(readBrowserGuestViewport(REGISTRATION_A)).toMatchObject({
      requestId: "req-unenlarged",
      confirmed: true,
      width: 390,
      height: 844,
      densityScale: 1,
    });
  });
});

describe("a guest's scale while the window has yet to draw its new geometry", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  function presentedAt(
    width: number,
    height: number,
    scale: number,
    requestId: string | null,
  ): BrowserGuestTilePlacement {
    return {
      ...PRESENTED_A,
      viewport: { width, height, scale, autoFit: true, requestId },
    };
  }

  interface PlacedGuest {
    readonly bridge: FakeBrowserViewBridge;
    readonly webview: HTMLElement;
    readonly owner: symbol;
  }

  /** A guest just placed at 640x480 and half scale, not drawn there yet. */
  function placedGuest(): PlacedGuest {
    const bridge = new FakeBrowserViewBridge({});
    startHost(bridge, NOOP_ACTIVATE);
    bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
    const { webview } = guestNodes(REGISTRATION_A);
    const owner = Symbol("tile");
    setOwnedPlacement(owner, presentedAt(640, 480, 0.5, null));
    return { bridge, webview, owner };
  }

  /** The same guest drawn at its exact scale, that last step drawn too. */
  async function drawnGuest(): Promise<PlacedGuest> {
    const guest = placedGuest();
    await drawFrame();
    await drawFrame();
    expect(guest.webview.style.transform).toBe("scale(0.5)");
    return guest;
  }

  /** A drawn guest, hidden and drawn parked at its size and scale 1. */
  async function parkedGuest(): Promise<PlacedGuest> {
    const guest = await drawnGuest();
    setOwnedPlacement(guest.owner, HIDDEN_A);
    expect(guest.webview.style.width).toBe("640px");
    expect(guest.webview.style.transform).toBe("scale(1)");
    await drawFrame();
    return guest;
  }

  function requestSize800(bridge: FakeBrowserViewBridge): void {
    bridge.emitGuestViewportRequested({
      requestId: "resize",
      registrationId: REGISTRATION_A,
      revision: 1,
      width: 800,
      height: 600,
      intent: { mode: "fit" },
      zoom: 1,
      remoteHolder: true,
    });
  }

  /** A drawn guest whose request sets its size and whose placement its scale. */
  async function resizedThenRescaledGuest(): Promise<PlacedGuest> {
    const guest = await drawnGuest();
    requestSize800(guest.bridge);
    expect(guest.webview.style.width).toBe("800px");
    expect(guest.webview.style.transform).toBe("scale(0.5)");
    setOwnedPlacement(guest.owner, presentedAt(800, 600, 0.7, "resize"));
    expect(guest.webview.style.transform).toBe(`scale(${0.7 * NEAR})`);
    return guest;
  }

  it("a new size and scale stay just short of exact, however many frames run, until one is drawn", async () => {
    const { webview } = placedGuest();
    expect(webview.style.width).toBe("640px");
    expect(webview.style.transform).toBe(`scale(${0.5 * NEAR})`);
    runAnimationFrames(3);
    expect(webview.style.transform).toBe(`scale(${0.5 * NEAR})`);
    await settleAnimations();
    expect(webview.style.transform).toBe("scale(0.5)");
  });

  it("a frame reported drawn in a hidden window leaves the last step to the next one drawn in view", async () => {
    const { webview } = placedGuest();
    runAnimationFrames(1);
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    await settleAnimations();
    expect(webview.style.transform).toBe(`scale(${0.5 * NEAR})`);

    hidden.mockReturnValue(false);
    runAnimationFrames(1);
    expect(webview.style.transform).toBe(`scale(${0.5 * NEAR})`);
    await settleAnimations();
    expect(webview.style.transform).toBe("scale(0.5)");
  });

  it("no marker stays in the page once the last step is drawn", async () => {
    await drawnGuest();
    expect(startedAnimations.map(({ element }) => element.isConnected)).toEqual(
      [false, false],
    );
  });

  it("a request's size and a placement's scale in one frame count as both", async () => {
    const { webview } = await resizedThenRescaledGuest();
    await drawFrame();
    expect(webview.style.transform).toBe("scale(0.7)");
  });

  it("a size and a scale drawn in separate frames are each exact at once", async () => {
    const { webview, owner } = await drawnGuest();
    setOwnedPlacement(owner, presentedAt(800, 600, 0.5, null));
    expect(webview.style.width).toBe("800px");
    expect(webview.style.transform).toBe("scale(0.5)");
    await drawFrame();
    setOwnedPlacement(owner, presentedAt(800, 600, 0.7, null));
    expect(webview.style.transform).toBe("scale(0.7)");
  });

  it("a change while a frame is being drawn waits for a frame of its own", async () => {
    const { webview, owner } = placedGuest();
    runAnimationFrames(1);
    setOwnedPlacement(owner, presentedAt(800, 600, 0.7, null));
    await settleAnimations();
    expect(webview.style.transform).toBe(`scale(${0.7 * NEAR})`);
    await drawFrame();
    expect(webview.style.transform).toBe("scale(0.7)");
  });

  it("a new size in the frame of the last step goes near again", async () => {
    const { webview, owner } = placedGuest();
    await drawFrame();
    expect(webview.style.transform).toBe("scale(0.5)");
    setOwnedPlacement(owner, presentedAt(800, 600, 0.5, null));
    expect(webview.style.transform).toBe(`scale(${0.5 * NEAR})`);
    await drawFrame();
    expect(webview.style.transform).toBe("scale(0.5)");
  });

  it("the same placement published again neither settles nor delays the last step", async () => {
    const { webview, owner } = await resizedThenRescaledGuest();
    runAnimationFrames(1);
    setOwnedPlacement(owner, presentedAt(800, 600, 0.7, "resize"));
    expect(webview.style.transform).toBe(`scale(${0.7 * NEAR})`);
    await settleAnimations();
    expect(webview.style.transform).toBe("scale(0.7)");
  });

  it("a tile hidden before the last step still ends exact", async () => {
    const { webview, owner } = await resizedThenRescaledGuest();
    setOwnedPlacement(owner, HIDDEN_A);
    expect(webview.style.width).toBe("800px");
    expect(webview.style.transform).toBe(`scale(${NEAR})`);
    await drawFrame();
    expect(webview.style.transform).toBe("scale(1)");
  });

  it("a guest that fills its tile again drops its transform at the last step", async () => {
    const { webview, owner } = await drawnGuest();
    setOwnedPlacement(owner, PRESENTED_A);
    expect(webview.style.width).toBe("100%");
    expect(webview.style.transform).toBe(`scale(${NEAR})`);
    await drawFrame();
    expect(webview.style.transform).toBe("none");
  });

  it("a guest removed before its last step leaves no frame pending", async () => {
    const { bridge } = await resizedThenRescaledGuest();
    expect(vi.getTimerCount()).toBe(1);
    bridge.emitGuestReleaseRequested({ registrationId: REGISTRATION_A });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a guest removed while its frame is being drawn takes no last step and leaves no marker", async () => {
    const { bridge, webview } = placedGuest();
    runAnimationFrames(1);
    bridge.emitGuestReleaseRequested({ registrationId: REGISTRATION_A });
    await settleAnimations();
    expect(webview.style.transform).toBe(`scale(${0.5 * NEAR})`);
    expect(startedAnimations.map(({ element }) => element.isConnected)).toEqual(
      [false],
    );
  });

  it("a guest shown again at its size and a new scale stays just short of exact until a frame is drawn", async () => {
    const { webview, owner } = await parkedGuest();
    setOwnedPlacement(owner, presentedAt(640, 480, 0.7, null));
    expect(webview.style.transform).toBe(`scale(${0.7 * NEAR})`);
    runAnimationFrames(3);
    expect(webview.style.transform).toBe(`scale(${0.7 * NEAR})`);
    await settleAnimations();
    expect(webview.style.transform).toBe("scale(0.7)");
  });

  it("a guest shown again at the scale it was parked at is exact at once and stays so", async () => {
    const { webview, owner } = await parkedGuest();
    setOwnedPlacement(owner, presentedAt(640, 480, 1, null));
    expect(webview.style.transform).toBe("scale(1)");
    await drawFrame();
    expect(webview.style.transform).toBe("scale(1)");
  });

  it("a guest hidden again before its near frame is drawn is parked at exactly its scale", async () => {
    const { webview, owner } = await parkedGuest();
    setOwnedPlacement(owner, presentedAt(640, 480, 0.7, null));
    expect(webview.style.transform).toBe(`scale(${0.7 * NEAR})`);
    setOwnedPlacement(owner, HIDDEN_A);
    expect(webview.style.transform).toBe("scale(1)");
    await drawFrame();
    expect(webview.style.transform).toBe("scale(1)");
  });

  it("a guest resized by a request while parked still goes near when shown at a new scale", async () => {
    const { bridge, webview, owner } = await parkedGuest();
    requestSize800(bridge);
    expect(webview.style.width).toBe("800px");
    await drawFrame();
    setOwnedPlacement(owner, presentedAt(800, 600, 0.7, "resize"));
    expect(webview.style.transform).toBe(`scale(${0.7 * NEAR})`);
    await drawFrame();
    expect(webview.style.transform).toBe("scale(0.7)");
  });

  it("a guest shown with a new size in the same frame takes one near step", async () => {
    const { webview, owner } = await parkedGuest();
    setOwnedPlacement(owner, presentedAt(800, 600, 0.7, null));
    expect(webview.style.width).toBe("800px");
    expect(webview.style.transform).toBe(`scale(${0.7 * NEAR})`);
    await drawFrame();
    expect(webview.style.transform).toBe("scale(0.7)");
    await drawFrame();
    expect(webview.style.transform).toBe("scale(0.7)");
  });

  it("a guest shown at its parked scale goes near for a new scale given before that frame is drawn", async () => {
    const { webview, owner } = await parkedGuest();
    setOwnedPlacement(owner, presentedAt(640, 480, 1, null));
    setOwnedPlacement(owner, presentedAt(640, 480, 0.7, null));
    expect(webview.style.transform).toBe(`scale(${0.7 * NEAR})`);
    await drawFrame();
    expect(webview.style.transform).toBe("scale(0.7)");
  });

  it("a guest held drawn for a read goes near when shown at a new scale", async () => {
    const { bridge, webview, owner } = await parkedGuest();
    bridge.emitGuestDrawHoldRequested({
      holdId: "hold-1",
      registrationId: REGISTRATION_A,
    });
    expectDrawHeldPosture(guestNodes(REGISTRATION_A).wrapper);
    await drawFrame();
    setOwnedPlacement(owner, presentedAt(640, 480, 0.7, null));
    expect(webview.style.transform).toBe(`scale(${0.7 * NEAR})`);
    await drawFrame();
    expect(webview.style.transform).toBe("scale(0.7)");
  });
});

describe("the report of a viewport request that changes the density", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  interface Asked {
    readonly revision: number;
    readonly pageWidth: number;
    readonly densityScale: number | null;
    /** The guest measures the size asked for, so the request applies. */
    readonly laidOut: boolean;
  }

  const DENSE: Asked = {
    revision: 1,
    pageWidth: 390,
    densityScale: 2.5,
    laidOut: true,
  };

  /** A guest a phone holds, on a tile that shows it at 0.8. */
  function phoneGuest() {
    const bridge = new FakeBrowserViewBridge({});
    startHost(bridge, NOOP_ACTIVATE);
    bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
    const { webview } = guestNodes(REGISTRATION_A);
    const owner = Symbol("tile");
    const show = (pageWidth: number, requestId: string): void => {
      setOwnedPlacement(owner, {
        ...PRESENTED_A,
        viewport: {
          width: pageWidth,
          height: 844,
          scale: 0.8,
          autoFit: true,
          requestId,
        },
      });
    };
    const hide = (): void => {
      setOwnedPlacement(owner, HIDDEN_A);
    };
    const ask = (asked: Asked): void => {
      const { revision, pageWidth, densityScale, laidOut } = asked;
      const width = Math.round(pageWidth * (densityScale ?? 1));
      const height = Math.round(844 * (densityScale ?? 1));
      const requestId = `viewport-${revision}`;
      show(pageWidth, requestId);
      setMeasuredGuestSize(webview, laidOut ? width : width - 1, height);
      bridge.emitGuestViewportRequested({
        requestId,
        registrationId: REGISTRATION_A,
        revision,
        width,
        height,
        intent: { mode: "fit" },
        zoom: 1,
        remoteHolder: true,
        ...(densityScale === null ? {} : { densityScale }),
      });
    };
    /** The reports made so far, with nothing more drawn. */
    const reports = async () => {
      await vi.advanceTimersByTimeAsync(0);
      return bridge.guestViewportResultCalls.map(({ revision, applied }) => ({
        revision,
        applied,
      }));
    };
    return { bridge, webview, show, hide, ask, reports };
  }

  const FIRST = { revision: 1, applied: true };
  const SECOND = { revision: 2, applied: true };

  it("is made once the window has drawn both steps of the new geometry", async () => {
    const { webview, ask, reports } = phoneGuest();

    ask(DENSE);
    expect(await reports()).toEqual([]);
    await drawFrame();

    // The exact scale is set now, and has its own frame still to be drawn.
    expect(webview.style.transform).toBe(`scale(${0.8 / 2.5})`);
    expect(await reports()).toEqual([]);
    await drawFrame();
    expect(await reports()).toEqual([FIRST]);
  });

  it("is made after both steps when asked while a shown guest's near step is undrawn", async () => {
    const { webview, show, hide, ask, reports } = phoneGuest();
    ask(DENSE);
    await drawFrame();
    await drawFrame();
    hide();
    await drawFrame();
    show(DENSE.pageWidth, "viewport-1");
    expect(webview.style.transform).toBe(`scale(${(0.8 / 2.5) * NEAR})`);

    ask({ ...DENSE, revision: 2, densityScale: 2 });

    expect(await reports()).toEqual([FIRST]);
    await drawFrame();
    expect(await reports()).toEqual([FIRST]);
    await drawFrame();
    expect(await reports()).toEqual([FIRST, SECOND]);
  });

  it("is made at once for a request with no density", async () => {
    const { ask, reports } = phoneGuest();

    ask({ ...DENSE, densityScale: null });

    expect(await reports()).toEqual([FIRST]);
  });

  it.each([
    { label: "none", densityScale: null },
    { label: "2.5", densityScale: 2.5 },
  ])(
    "is made at once for a request that keeps the density, $label",
    async ({ densityScale }) => {
      const { ask, reports } = phoneGuest();
      ask({ ...DENSE, densityScale });
      await drawFrame();
      await drawFrame();
      expect(await reports()).toEqual([FIRST]);

      // A new size, which the window has yet to draw.
      ask({ ...DENSE, revision: 2, pageWidth: 400, densityScale });

      expect(await reports()).toEqual([FIRST, SECOND]);
    },
  );

  it.each([
    { label: "none", densityScale: null },
    { label: "1", densityScale: 1 },
  ])(
    "waits for the drawn box when the density goes back to $label",
    async ({ densityScale }) => {
      const { ask, reports } = phoneGuest();
      ask(DENSE);
      await drawFrame();
      await drawFrame();

      ask({ ...DENSE, revision: 2, densityScale });

      expect(await reports()).toEqual([FIRST]);
      await drawFrame();
      expect(await reports()).toEqual([FIRST]);
      await drawFrame();
      expect(await reports()).toEqual([FIRST, SECOND]);
    },
  );

  it("is made at once in a hidden window, which draws nothing", async () => {
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    const { ask, reports } = phoneGuest();

    ask(DENSE);

    expect(await reports()).toEqual([FIRST]);
  });

  // A locked or covered window, or one hidden since, may draw nothing more.
  it("is made 300 ms after it was asked when the window stops drawing, and not before", async () => {
    const { bridge, ask, reports } = phoneGuest();
    ask(DENSE);
    const askedAt = Date.now();
    // The request has applied, and the wait for the window begun.
    expect(await reports()).toEqual([]);
    await drawFrame();

    await vi.advanceTimersByTimeAsync(askedAt + 299 - Date.now());
    expect(bridge.guestViewportResultCalls).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);

    expect(await reports()).toEqual([FIRST]);
  });

  it("is made once by a window that draws before the 300 ms, with nothing more at their end", async () => {
    const { ask, reports } = phoneGuest();
    ask(DENSE);
    await drawFrame();
    await drawFrame();
    expect(await reports()).toEqual([FIRST]);

    await vi.advanceTimersByTimeAsync(300);

    expect(await reports()).toEqual([FIRST]);
  });

  it.each([
    {
      label: "the window has drawn it",
      end: async (_bridge: FakeBrowserViewBridge) => {
        await drawFrame();
        await drawFrame();
      },
    },
    {
      label: "the guest is removed",
      end: (bridge: FakeBrowserViewBridge) => {
        bridge.emitGuestReleaseRequested({ registrationId: REGISTRATION_A });
        return Promise.resolve();
      },
    },
  ])("leaves no timer behind once $label", async ({ end }) => {
    const { bridge, ask, reports } = phoneGuest();
    ask(DENSE);
    expect(await reports()).toEqual([]);

    await end(bridge);

    expect(await reports()).toEqual([FIRST]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("waits for the drawn box for a second request at a density still to be drawn", async () => {
    const { ask, reports } = phoneGuest();
    ask(DENSE);
    expect(await reports()).toEqual([]);

    ask({ ...DENSE, revision: 2, pageWidth: 400 });

    expect(await reports()).toEqual([]);
    await drawFrame();
    expect(await reports()).toEqual([]);
    await drawFrame();
    expect(await reports()).toEqual([FIRST, SECOND]);
  });

  it("is made at once for a request that did not apply", async () => {
    const { ask, reports } = phoneGuest();

    ask({ ...DENSE, laidOut: false });

    expect(await reports()).toEqual([{ revision: 1, applied: false }]);
  });
});
