import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserCdpTarget } from "@traycer/protocol/host/browser/contracts";
import { isRecord } from "../../guards";
import { BrowserDebugSession } from "../browser-debug-session";
import {
  DesktopTouchZoom,
  type DesktopTouchDispatchOutcome,
  type DesktopTouchZoomObserverSink,
  type DesktopTouchZoomPort,
} from "../desktop-touch-zoom";
import type {
  DesktopTouchInput,
  DesktopTouchPlan,
  DesktopTouchViewportMetrics,
} from "../desktop-touch-frames";
import {
  createHarness,
  FakeWebContents,
  type FakeDebugger,
  type RecordedCommand,
} from "./browser-debug-session-test-support";
import { plainJudgement } from "./zoomed-drag-answers";

const ROOT_TARGET: BrowserCdpTarget = { kind: "root" };

interface MockElement {
  readonly nodeType: 1;
  readonly localName: string;
  readonly attributes: Record<string, string>;
  readonly touchAction: string;
  readonly display: string;
  readonly rect: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  };
  readonly isContentEditable: boolean;
  readonly shadowRoot: null;
  parentElement: MockElement | null;
  assignedSlot: MockElement | null;
  clientWidth: number;
  scrollWidth: number;
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  getBoundingClientRect(): {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  };
}

function makeElement(input: {
  readonly localName: string;
  readonly touchAction?: string | undefined;
  readonly display?: string | undefined;
  readonly rect?: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  };
  readonly attributes?: Record<string, string> | undefined;
  readonly parentElement?: MockElement | null | undefined;
  readonly clientWidth?: number | undefined;
  readonly scrollWidth?: number | undefined;
}): MockElement {
  const attrs = input.attributes ?? {};
  const rect = input.rect ?? { left: 0, top: 0, width: 390, height: 844 };
  return {
    nodeType: 1,
    localName: input.localName,
    attributes: attrs,
    touchAction: input.touchAction ?? "auto",
    display: input.display ?? "block",
    rect,
    isContentEditable: false,
    shadowRoot: null,
    parentElement: input.parentElement ?? null,
    assignedSlot: null,
    clientWidth: input.clientWidth ?? rect.width,
    scrollWidth: input.scrollWidth ?? rect.width,
    getAttribute: (name: string) => attrs[name] ?? null,
    hasAttribute: (name: string) => name in attrs,
    getBoundingClientRect: () => rect,
  };
}

/** Draws `element` in a slot, inside a box that takes no touch gesture. */
function slotIntoTouchNoneBox(element: MockElement): MockElement {
  const box = makeElement({
    localName: "div",
    touchAction: "none",
    parentElement: element.parentElement,
  });
  element.assignedSlot = makeElement({
    localName: "slot",
    parentElement: box,
  });
  return element;
}

interface GuestPageConfig {
  guestWidth: number;
  guestHeight: number;
  layoutWidth?: number | undefined;
  layoutHeight?: number | undefined;
  contentWidth: number;
  contentHeight: number;
  viewportMeta: string | null;
  elementAt: (x: number, y: number) => MockElement;
  onTouchEvent?: (type: "touchstart" | "touchmove", count: number) => boolean;
}

class TouchZoomVmHarness {
  readonly webContents = new FakeWebContents();
  readonly session: BrowserDebugSession;
  readonly pageScaleEvents: Array<{
    readonly pageScaleFactor: number;
    readonly ended: boolean;
  }> = [];
  readonly scrollToCalls: Array<{
    readonly left: number;
    readonly top: number;
  }> = [];
  tapSettledCount = 0;
  suppressScheduleTapSettledBinding = false;
  pageConfig: GuestPageConfig;

  pageScaleFactor = 1;
  scrollX = 0;
  scrollY = 0;
  visualOffsetX = 0;
  visualOffsetY = 0;
  private bindingName: string | null = null;
  private nextContextId = 10;
  /** Whether the tab is on its way to another document. */
  pageChanging = false;
  private activeContextId: number | null = null;
  private vmScope: Record<string, unknown> | null = null;
  private unsubZoom: (() => void) | null = null;
  private activeTouchIds = new Set<number>();

  constructor(config: GuestPageConfig) {
    this.pageConfig = config;
    this.session = new BrowserDebugSession({
      webContents: this.webContents,
      onDetached: () => undefined,
      interceptFileChooser: () => false,
      isPageChanging: () => this.pageChanging,
    });
    Object.defineProperty(this.webContents, "mainFrame", {
      value: {
        processId: 1,
        isDestroyed: () => false,
        framesInSubtree: [{ processId: 1, isDestroyed: () => false }],
      },
    });
    const sink: DesktopTouchZoomObserverSink = {
      pageScale: (pageScaleFactor, ended) => {
        this.pageScaleEvents.push({ pageScaleFactor, ended });
      },
      tapSettled: () => {
        this.tapSettledCount += 1;
      },
    };
    this.unsubZoom = this.session.subscribeTouchZoom(sink);
    this.webContents.debugger.sendCommand = (method, params, sessionId) =>
      this.handleSendCommand(method, params, sessionId);
  }

  async ready(): Promise<() => void> {
    const lease = this.session.acquire();
    await lease.ready();
    await this.session.setTouchEmulation(true);
    return () => {
      this.unsubZoom?.();
      lease.release();
    };
  }

  touchEventsSent(): readonly RecordedCommand[] {
    return this.webContents.debugger.commands.filter(
      (cmd) => cmd.method === "Input.dispatchTouchEvent",
    );
  }

  scaleCommandsSent(): readonly RecordedCommand[] {
    return this.webContents.debugger.commands.filter(
      (cmd) => cmd.method === "Emulation.setPageScaleFactor",
    );
  }

  wheelCommandsSent(): readonly RecordedCommand[] {
    return this.webContents.debugger.commands.filter(
      (cmd) =>
        cmd.method === "Input.dispatchMouseEvent" &&
        cmd.params["type"] === "mouseWheel",
    );
  }

  private ensureVm(): Record<string, unknown> {
    if (this.vmScope !== null) return this.vmScope;
    const listeners = new Map<
      string,
      Array<(event: Record<string, unknown>) => void>
    >();
    const self = this;
    const lw = this.pageConfig.layoutWidth ?? this.pageConfig.guestWidth;
    const html = makeElement({
      localName: "html",
      clientWidth: lw,
      scrollWidth: this.pageConfig.contentWidth,
    });
    const body = makeElement({
      localName: "body",
      parentElement: html,
      clientWidth: lw,
      scrollWidth: this.pageConfig.contentWidth,
    });

    const scope: Record<string, unknown> = {
      setTimeout,
      clearTimeout,
      requestAnimationFrame: (cb: (t: number) => void) => {
        cb(0);
        return 1;
      },
      innerWidth: this.pageConfig.guestWidth,
      innerHeight: this.pageConfig.guestHeight,
      get scrollX() {
        return self.scrollX;
      },
      get scrollY() {
        return self.scrollY;
      },
      scrollTo: (opts: { readonly left: number; readonly top: number }) => {
        const maxX = Math.max(
          0,
          self.pageConfig.contentWidth -
            (self.pageConfig.layoutWidth ?? self.pageConfig.guestWidth),
        );
        const maxY = Math.max(
          0,
          self.pageConfig.contentHeight -
            (self.pageConfig.layoutHeight ?? self.pageConfig.guestHeight),
        );
        self.scrollX = Math.max(0, Math.min(maxX, opts.left));
        self.scrollY = Math.max(0, Math.min(maxY, opts.top));
        self.scrollToCalls.push({ left: opts.left, top: opts.top });
      },
      visualViewport: {
        get scale() {
          return self.pageScaleFactor;
        },
        get offsetLeft() {
          return self.visualOffsetX;
        },
        get offsetTop() {
          return self.visualOffsetY;
        },
        get pageLeft() {
          return self.scrollX + self.visualOffsetX;
        },
        get pageTop() {
          return self.scrollY + self.visualOffsetY;
        },
        get width() {
          return self.pageConfig.guestWidth / self.pageScaleFactor;
        },
        get height() {
          return self.pageConfig.guestHeight / self.pageScaleFactor;
        },
      },
      document: {
        documentElement: html,
        body,
        querySelectorAll: (selector: string) => {
          if (
            selector.toLowerCase().includes("viewport") &&
            self.pageConfig.viewportMeta !== null
          ) {
            const content = self.pageConfig.viewportMeta;
            return [{ getAttribute: () => content }];
          }
          return [];
        },
        elementFromPoint: (x: number, y: number) =>
          self.pageConfig.elementAt(x, y),
      },
      getComputedStyle: (el: MockElement) => ({
        touchAction: el.touchAction,
        display: el.display,
      }),
      addEventListener: (
        type: string,
        listener: (event: Record<string, unknown>) => void,
      ) => {
        const list = listeners.get(type) ?? [];
        list.push(listener);
        listeners.set(type, list);
      },
      __dispatchTouch: (type: "touchstart" | "touchmove", count: number) => {
        let defaultPrevented = false;
        const pagePrevented =
          self.pageConfig.onTouchEvent?.(type, count) ?? false;
        const eventObj: Record<string, unknown> = {
          isTrusted: true,
          touches: { length: count },
          get defaultPrevented() {
            return defaultPrevented;
          },
          preventDefault: () => {
            defaultPrevented = true;
          },
        };
        for (const fn of listeners.get(type) ?? []) {
          fn(eventObj);
        }
        if (pagePrevented) defaultPrevented = true;
      },
    };
    scope["window"] = scope;
    scope["top"] = scope;
    scope["globalThis"] = scope;
    if (this.bindingName !== null) {
      const name = this.bindingName;
      scope[name] = (payload: string) => {
        if (
          this.suppressScheduleTapSettledBinding &&
          payload.includes("tapSettled")
        ) {
          return;
        }
        this.webContents.debugger.emitMessage(
          "Runtime.bindingCalled",
          {
            name,
            payload,
            executionContextId: this.activeContextId ?? this.nextContextId,
          },
          undefined,
        );
      };
    }
    this.vmScope = scope;
    return scope;
  }

  private async handleSendCommand(
    method: string,
    params: Record<string, unknown>,
    sessionId: string | undefined,
  ): Promise<unknown> {
    const command: RecordedCommand = { method, params, sessionId };
    this.webContents.debugger.commands.push(command);
    this.webContents.debugger.onSendCommand?.(command);

    if (method === "Page.getFrameTree") {
      return {
        frameTree: { frame: { id: "root", url: "https://example.test/" } },
      };
    }
    if (method === "Page.getLayoutMetrics") {
      return {
        cssLayoutViewport: {
          pageX: this.scrollX,
          pageY: this.scrollY,
          clientWidth:
            this.pageConfig.layoutWidth ?? this.pageConfig.guestWidth,
          clientHeight:
            this.pageConfig.layoutHeight ?? this.pageConfig.guestHeight,
        },
        cssVisualViewport: {
          pageX: this.scrollX + this.visualOffsetX,
          pageY: this.scrollY + this.visualOffsetY,
          offsetX: this.visualOffsetX,
          offsetY: this.visualOffsetY,
          scale: this.pageScaleFactor,
          clientWidth: this.pageConfig.guestWidth / this.pageScaleFactor,
          clientHeight: this.pageConfig.guestHeight / this.pageScaleFactor,
        },
        cssContentSize: {
          width: this.pageConfig.contentWidth,
          height: this.pageConfig.contentHeight,
        },
      };
    }
    if (method === "Runtime.addBinding") {
      const name = params["name"];
      if (typeof name === "string" && name.includes("TouchZoom")) {
        this.bindingName = name;
        const scope = this.vmScope;
        if (scope !== null) {
          scope[name] = (payload: string) => {
            if (
              this.suppressScheduleTapSettledBinding &&
              payload.includes("tapSettled")
            ) {
              return;
            }
            this.webContents.debugger.emitMessage(
              "Runtime.bindingCalled",
              {
                name,
                payload,
                executionContextId: this.activeContextId ?? this.nextContextId,
              },
              undefined,
            );
          };
        }
      }
      return {};
    }
    if (method === "Page.addScriptToEvaluateOnNewDocument") {
      return { identifier: "zoom-script-1" };
    }
    if (method === "Page.createIsolatedWorld") {
      this.activeContextId = this.nextContextId++;
      return { executionContextId: this.activeContextId };
    }
    if (method === "Runtime.evaluate") {
      const expression = params["expression"];
      if (
        typeof expression === "string" &&
        (expression.includes("traycerDesktopTouchZoom") ||
          expression.includes("traycerDesktopTouchZoomReport"))
      ) {
        const scope = this.ensureVm();
        const raw = runInNewContext(expression, scope);
        const value = params["awaitPromise"] === true ? await raw : raw;
        return { result: { value } };
      }
      return { result: { value: null } };
    }
    if (method === "Emulation.setPageScaleFactor") {
      const factor = params["pageScaleFactor"];
      if (typeof factor === "number") {
        this.pageScaleFactor = factor;
        const lw = this.pageConfig.layoutWidth ?? this.pageConfig.guestWidth;
        const lh = this.pageConfig.layoutHeight ?? this.pageConfig.guestHeight;
        const maxVisualX = Math.max(
          0,
          lw - this.pageConfig.guestWidth / factor,
        );
        const maxVisualY = Math.max(
          0,
          lh - this.pageConfig.guestHeight / factor,
        );
        this.visualOffsetX = Math.min(this.visualOffsetX, maxVisualX);
        this.visualOffsetY = Math.min(this.visualOffsetY, maxVisualY);
      }
      return {};
    }
    if (
      method === "Input.dispatchMouseEvent" &&
      params["type"] === "mouseWheel"
    ) {
      const dx = Number(params["deltaX"] ?? 0);
      const dy = Number(params["deltaY"] ?? 0);
      const lw = this.pageConfig.layoutWidth ?? this.pageConfig.guestWidth;
      const lh = this.pageConfig.layoutHeight ?? this.pageConfig.guestHeight;
      const maxVisualX = Math.max(
        0,
        lw - this.pageConfig.guestWidth / this.pageScaleFactor,
      );
      const maxVisualY = Math.max(
        0,
        lh - this.pageConfig.guestHeight / this.pageScaleFactor,
      );
      this.visualOffsetX = Math.max(
        0,
        Math.min(
          maxVisualX,
          this.visualOffsetX + dx / (this.pageScaleFactor || 1),
        ),
      );
      this.visualOffsetY = Math.max(
        0,
        Math.min(
          maxVisualY,
          this.visualOffsetY + dy / (this.pageScaleFactor || 1),
        ),
      );
      return {};
    }
    if (method === "Input.dispatchTouchEvent") {
      const type = params["type"];
      const pts = Array.isArray(params["touchPoints"])
        ? (params["touchPoints"] as Array<{ readonly id: number }>)
        : [];
      if (type === "touchCancel" || (type === "touchEnd" && pts.length === 0)) {
        this.activeTouchIds.clear();
      } else if (type === "touchEnd") {
        for (const p of pts) this.activeTouchIds.delete(p.id);
      } else {
        for (const p of pts) this.activeTouchIds.add(p.id);
      }
      if (
        this.vmScope !== null &&
        (type === "touchStart" || type === "touchMove")
      ) {
        const dispatch = this.vmScope["__dispatchTouch"] as (
          ev: "touchstart" | "touchmove",
          count: number,
        ) => void;
        dispatch(
          type === "touchStart" ? "touchstart" : "touchmove",
          this.activeTouchIds.size,
        );
      }
      return {};
    }
    return {};
  }
}

function dispatchTouch(
  session: BrowserDebugSession,
  type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel",
  touchPoints: ReadonlyArray<{
    readonly id: number;
    readonly x: number;
    readonly y: number;
  }>,
  timestampSeconds: number | null,
  guestScale: number,
) {
  return session.dispatchAround(
    ROOT_TARGET,
    {
      kind: "cdpDispatchTouchEvent",
      type,
      touchPoints: [...touchPoints],
      modifiers: null,
      timestamp: timestampSeconds,
      frameDocument: null,
    },
    session.inputResetCount(),
    (send) => send(guestScale),
    () => null,
  );
}

const RESTING_VIEWPORT: DesktopTouchViewportMetrics = {
  pageX: 0,
  pageY: 0,
  offsetX: 0,
  offsetY: 0,
  scale: 1,
  clientWidth: 390,
  clientHeight: 844,
  layoutWidth: 390,
  layoutHeight: 844,
  contentWidth: 390,
  contentHeight: 844,
};

const SECOND_FINGER_PLAN: DesktopTouchPlan = {
  recipient: { kind: "top" },
  sessionId: undefined,
  localPoints: null,
  under: null,
  rootFrameId: null,
  outerFrames: [],
  numbers: new Map([
    [1, 0],
    [2, 1],
  ]),
  pageScale: 1,
  viewport: RESTING_VIEWPORT,
  previousContactCount: 1,
  nextContactCount: 2,
  isPlain: false,
  isPaired: false,
  commit: () => undefined,
  rollback: () => undefined,
};

/** A page that allows every zoom, in isolated world 1 until it reports another. */
function makeZoomPort(): {
  readonly commands: RecordedCommand[];
  readonly port: DesktopTouchZoomPort;
  readonly reportReady: (executionContextId: number) => void;
  /** The embedded page under the fingers reports something. */
  readonly reportEmbed: () => void;
} {
  const commands: RecordedCommand[] = [];
  const bindingListeners = new Set<(params: Record<string, unknown>) => void>();
  let scale = 1;
  let offsetX = 0;
  let offsetY = 0;
  const port: DesktopTouchZoomPort = {
    isReady: () => true,
    isTouchApplied: () => true,
    sendCommand: async (method, params, sessionId) => {
      commands.push({ method, params, sessionId });
      if (method === "Page.getFrameTree") {
        return { frameTree: { frame: { id: "root" } } };
      }
      if (method === "Page.createIsolatedWorld") {
        return { executionContextId: 1 };
      }
      if (method === "Runtime.evaluate") {
        const expr = String(params["expression"] ?? "");
        if (expr.includes("?.pinchPolicy(")) {
          return {
            result: {
              value: { allowed: true, isKept: false, minScale: 1, maxScale: 5 },
            },
          };
        }
        if (expr.includes("?.doubleTapPolicy(")) {
          return { result: { value: { allowed: true, nextScale: 2 } } };
        }
        if (expr.includes("?.settledVisualOffset(")) {
          return { result: { value: { ox: offsetX, oy: offsetY, scale } } };
        }
      }
      if (method === "Emulation.setPageScaleFactor") {
        scale = Number(params["pageScaleFactor"]);
      }
      if (
        method === "Input.dispatchMouseEvent" &&
        params["type"] === "mouseWheel"
      ) {
        offsetX += Number(params["deltaX"]) / (0.4 * scale);
        offsetY += Number(params["deltaY"]) / (0.4 * scale);
      }
      return {};
    },
    readViewportMetrics: async () => ({
      pageX: offsetX,
      pageY: offsetY,
      offsetX,
      offsetY,
      scale,
      clientWidth: 390 / scale,
      clientHeight: 844 / scale,
      layoutWidth: 390,
      layoutHeight: 844,
      contentWidth: 390,
      contentHeight: 844,
    }),
    onBindingCalled: (listener) => {
      bindingListeners.add(listener);
      return () => bindingListeners.delete(listener);
    },
    cancelTouch: async (sessionId) => {
      await port.sendCommand(
        "Input.dispatchTouchEvent",
        { type: "touchCancel", touchPoints: [] },
        sessionId,
      );
    },
    isEmbedPinchFree: () => true,
    hasEmbedKept: () => false,
    hasTabScrolled: () => false,
    onRenewed: () => () => undefined,
    now: () => 1000,
  };
  return {
    commands,
    port,
    reportEmbed: () => {
      for (const listener of bindingListeners)
        listener({ name: "traycerEmbedScrollReport", payload: "taken" });
    },
    reportReady: (executionContextId) => {
      for (const listener of bindingListeners) {
        listener({
          name: "traycerDesktopTouchZoomReport",
          payload: JSON.stringify({ type: "ready" }),
          executionContextId,
        });
      }
    },
  };
}

/** Keeps a finished call's answer from its caller until released. */
function makeAnswerHold(): {
  readonly reached: Promise<void>;
  readonly release: () => void;
  readonly hold: <T>(answer: Promise<T>) => Promise<T>;
} {
  const reached = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  return {
    reached: reached.promise,
    release: () => released.resolve(),
    hold: async (answer) => {
      const value = await answer;
      reached.resolve();
      await released.promise;
      return value;
    },
  };
}

function isDoubleTapPolicyCall(params: Record<string, unknown>): boolean {
  return String(params["expression"]).includes("?.doubleTapPolicy(");
}

/** Two quick taps on one spot; settles with the second lift's outcome. */
async function doubleTap(
  zoom: DesktopTouchZoom,
): Promise<DesktopTouchDispatchOutcome> {
  const tap = async (atSeconds: number) => {
    await zoom.afterTouchDispatched(
      { type: "touchStart", touchPoints: [{ id: 1, x: 100, y: 200 }] },
      { ...SECOND_FINGER_PLAN, previousContactCount: 0, nextContactCount: 1 },
      atSeconds,
      1,
      1,
      false,
    );
    return zoom.afterTouchDispatched(
      { type: "touchEnd", touchPoints: [] },
      { ...SECOND_FINGER_PLAN, previousContactCount: 1, nextContactCount: 0 },
      atSeconds + 0.04,
      1,
      1,
      false,
    );
  };
  await tap(1);
  return tap(1.12);
}

/** Two fingers land 100 apart around (200, 400). */
function pinchDown(
  zoom: DesktopTouchZoom,
  viewport: DesktopTouchViewportMetrics | null,
): Promise<DesktopTouchDispatchOutcome> {
  return zoom.afterTouchDispatched(
    {
      type: "touchStart",
      touchPoints: [
        { id: 1, x: 150, y: 400 },
        { id: 2, x: 250, y: 400 },
      ],
    },
    { ...SECOND_FINGER_PLAN, viewport },
    1,
    1,
    1,
    false,
  );
}

/** Spreads the fingers of `pinchDown` to 200 apart, which asks for scale 2. */
function pinchSpread(
  zoom: DesktopTouchZoom,
): Promise<DesktopTouchDispatchOutcome> {
  return zoom.afterTouchDispatched(
    {
      type: "touchMove",
      touchPoints: [
        { id: 1, x: 100, y: 400 },
        { id: 2, x: 300, y: 400 },
      ],
    },
    { ...SECOND_FINGER_PLAN, previousContactCount: 2, viewport: null },
    1.01,
    1,
    1,
    false,
  );
}

const VIEWPORT_READ = "readViewportMetrics";

/**
 * A subscribed zoom whose matching port calls are held. The viewport read is
 * matched under the name `VIEWPORT_READ`, a command under its method.
 */
function makeHeldZoom(
  isHeld: (call: string, params: Record<string, unknown>) => boolean,
): {
  readonly commands: RecordedCommand[];
  readonly zoom: DesktopTouchZoom;
  readonly reached: Promise<void>;
  readonly release: () => void;
  readonly withdrawTouch: () => void;
  readonly reports: ReadonlyArray<{
    readonly pageScaleFactor: number;
    readonly ended: boolean;
  }>;
} {
  const { commands, port } = makeZoomPort();
  const { reached, release, hold } = makeAnswerHold();
  let touchApplied = true;
  const zoom = new DesktopTouchZoom({
    ...port,
    isTouchApplied: () => touchApplied,
    sendCommand: (method, params, sessionId) => {
      const answer = port.sendCommand(method, params, sessionId);
      return isHeld(method, params) ? hold(answer) : answer;
    },
    readViewportMetrics: () => {
      const answer = port.readViewportMetrics();
      return isHeld(VIEWPORT_READ, {}) ? hold(answer) : answer;
    },
  });
  const reports: Array<{
    readonly pageScaleFactor: number;
    readonly ended: boolean;
  }> = [];
  zoom.subscribe({
    pageScale: (pageScaleFactor, ended) =>
      reports.push({ pageScaleFactor, ended }),
    tapSettled: () => undefined,
  });
  return {
    commands,
    zoom,
    reached,
    release,
    withdrawTouch: () => {
      touchApplied = false;
    },
    reports,
  };
}

function appliedScales(commands: readonly RecordedCommand[]): unknown[] {
  return commands
    .filter(({ method }) => method === "Emulation.setPageScaleFactor")
    .map(({ params }) => params["pageScaleFactor"]);
}

describe("DesktopTouchZoom", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("takes over 2-finger pinch with touchCancel, clamps to [fitted content, 5], preserves focal point via window.scrollTo + off-viewport mouseWheel, and emits pageScale events", async () => {
    const html = makeElement({ localName: "html" });
    const body = makeElement({ localName: "body", parentElement: html });
    const harness = new TouchZoomVmHarness({
      guestWidth: 390,
      guestHeight: 844,
      contentWidth: 600,
      contentHeight: 1200,
      viewportMeta: "width=device-width, initial-scale=1",
      elementAt: () => body,
    });
    const release = await harness.ready();
    await harness.session.setViewportDensityOverride({
      width: 390,
      height: 844,
      deviceScaleFactor: 2.5,
      scale: 2.5,
      boxScale: 2.5,
    });
    harness.webContents.debugger.commands.length = 0;

    // 1st finger down at (150, 400), 2nd finger down at (250, 400) -> span 100, midpoint (200, 400).
    await expect(
      dispatchTouch(
        harness.session,
        "touchStart",
        [{ id: 1, x: 150, y: 400 }],
        1.0,
        0.4,
      ),
    ).resolves.toEqual({ kind: "cdpDispatchTouchEvent", ok: true });
    await expect(
      dispatchTouch(
        harness.session,
        "touchStart",
        [
          { id: 1, x: 150, y: 400 },
          { id: 2, x: 250, y: 400 },
        ],
        1.01,
        0.4,
      ),
    ).resolves.toEqual({ kind: "cdpDispatchTouchEvent", ok: true });

    // Span 100 -> 200 => scale 2; midpoint (200, 400) held at 2x => page scroll (100, 200).
    const pinchMove = await dispatchTouch(
      harness.session,
      "touchMove",
      [
        { id: 1, x: 100, y: 400 },
        { id: 2, x: 300, y: 400 },
      ],
      1.02,
      0.4,
    );
    expect(pinchMove).toEqual({
      kind: "cdpDispatchTouchEvent",
      ok: true,
      pageScaleFactor: 2,
    });

    // First touchMove reaches the page so touchmove preventDefault() can run; taking over then sends touchCancel.
    expect(harness.touchEventsSent().map((c) => c.params["type"])).toEqual([
      "touchStart",
      "touchStart",
      // The finger the debugger counted twice, evened out.
      "touchEnd",
      "touchMove",
      "touchCancel",
    ]);
    expect(harness.scrollToCalls).toContainEqual({ left: 100, top: 200 });

    // Further pinch out past 5x (span 650 -> raw 6.5) clamps to 5.
    const clampedHigh = await dispatchTouch(
      harness.session,
      "touchMove",
      [
        { id: 1, x: -125, y: 400 },
        { id: 2, x: 525, y: 400 },
      ],
      1.03,
      0.4,
    );
    expect(clampedHigh).toEqual({
      kind: "cdpDispatchTouchEvent",
      ok: true,
      pageScaleFactor: 5,
    });
    expect(harness.scaleCommandsSent().at(-1)?.params).toEqual({
      pageScaleFactor: 5,
    });
    // Subsequent raw touchMove stays suppressed while pinch owns the gesture.
    expect(harness.touchEventsSent().map((c) => c.params["type"])).toEqual([
      "touchStart",
      "touchStart",
      "touchEnd",
      "touchMove",
      "touchCancel",
    ]);

    // Release both fingers -> emits ended=true pageScale event.
    await expect(
      dispatchTouch(
        harness.session,
        "touchEnd",
        [{ id: 1, x: -125, y: 400 }],
        1.04,
        0.4,
      ),
    ).resolves.toEqual({ kind: "cdpDispatchTouchEvent", ok: true });
    await expect(
      dispatchTouch(harness.session, "touchEnd", [], 1.05, 0.4),
    ).resolves.toEqual({ kind: "cdpDispatchTouchEvent", ok: true });

    expect(harness.pageScaleEvents).toEqual([
      { pageScaleFactor: 2, ended: false },
      { pageScaleFactor: 5, ended: false },
      { pageScaleFactor: 5, ended: true },
    ]);

    // Pinch below 1x clamps at 1, and off-viewport mouseWheel preserves visual viewport focal point when layout scroll is maxed.
    harness.pageScaleEvents.length = 0;
    harness.scrollX = 210;
    harness.scrollY = 356;
    harness.visualOffsetX = 120;
    harness.visualOffsetY = 200;
    await dispatchTouch(
      harness.session,
      "touchStart",
      [{ id: 3, x: 100, y: 400 }],
      2.0,
      0.4,
    );
    await dispatchTouch(
      harness.session,
      "touchStart",
      [
        { id: 3, x: 100, y: 400 },
        { id: 4, x: 300, y: 400 },
      ],
      2.01,
      0.4,
    );
    // Span 200 -> 20 at scale 5 => raw 0.5, clamped to the 390 / 600 that fits the page's content.
    const clampedLow = await dispatchTouch(
      harness.session,
      "touchMove",
      [
        { id: 3, x: 190, y: 400 },
        { id: 4, x: 210, y: 400 },
      ],
      2.02,
      0.4,
    );
    expect(clampedLow).toEqual({
      kind: "cdpDispatchTouchEvent",
      ok: true,
      pageScaleFactor: 0.65,
    });
    await dispatchTouch(harness.session, "touchEnd", [], 2.025, 0.4);
    harness.pageScaleFactor = 1;

    // Now pinch back up on a page with no layout scroll so visual panning exercises off-viewport mouseWheel + integer remainder diffusion.
    await dispatchTouch(harness.session, "touchEnd", [], 2.03, 0.4);
    harness.pageConfig.contentWidth = 390;
    harness.pageConfig.contentHeight = 844;
    harness.scrollX = 0;
    harness.scrollY = 0;
    harness.visualOffsetX = 0;
    harness.visualOffsetY = 0;
    harness.webContents.debugger.commands.length = 0;

    await dispatchTouch(
      harness.session,
      "touchStart",
      [{ id: 5, x: 100, y: 400 }],
      3.0,
      0.4,
    );
    await dispatchTouch(
      harness.session,
      "touchStart",
      [
        { id: 5, x: 100, y: 400 },
        { id: 6, x: 200, y: 400 },
      ],
      3.01,
      0.4,
    );
    // Anchor midpoint (150, 400) -> at scale 2.0, wantVisual = (75, 200);
    // with guestScale=0.4, densityScale=2.5, wheelX = round((390+16)*2.5) = 1015, wheelY = round((844+16)*2.5) = 2150.
    await dispatchTouch(
      harness.session,
      "touchMove",
      [
        { id: 5, x: 50, y: 400 },
        { id: 6, x: 250, y: 400 },
      ],
      3.02,
      0.4,
    );
    expect(harness.wheelCommandsSent()).toEqual([
      {
        method: "Input.dispatchMouseEvent",
        params: {
          type: "mouseWheel",
          x: 1015,
          y: 2150,
          deltaX: 60,
          deltaY: 160,
        },
        sessionId: undefined,
      },
    ]);

    release();
  });

  it("keeps the point between two fingers in place where the window draws the page smaller than a quarter", async () => {
    const html = makeElement({ localName: "html" });
    const body = makeElement({ localName: "body", parentElement: html });
    const harness = new TouchZoomVmHarness({
      guestWidth: 390,
      guestHeight: 844,
      contentWidth: 390,
      contentHeight: 844,
      viewportMeta: "width=device-width, initial-scale=1",
      elementAt: () => body,
    });
    const release = await harness.ready();
    const first = { id: 1, x: 100, y: 400 };

    await dispatchTouch(harness.session, "touchStart", [first], 1, 0.2);
    await dispatchTouch(
      harness.session,
      "touchStart",
      [first, { id: 2, x: 200, y: 400 }],
      1.01,
      0.2,
    );
    await dispatchTouch(
      harness.session,
      "touchMove",
      [
        { id: 1, x: 50, y: 400 },
        { id: 2, x: 250, y: 400 },
      ],
      1.02,
      0.2,
    );

    // At twice the size the view goes to (75, 200): 150 and 400 px, a quarter of each.
    expect(harness.wheelCommandsSent().map(({ params }) => params)).toEqual([
      expect.objectContaining({ deltaX: 38, deltaY: 100 }),
    ]);
    release();
  });

  it.each([
    {
      change: "one of the first two lifts after a third lands",
      // Finger 3 lands 400 from finger 1, then finger 2 lifts.
      down: [1, 3],
      apart: 400,
      through: [[1, 2, 3]],
    },
    {
      change: "the third lifts after the first two spread under it",
      down: [1, 2],
      apart: 200,
      through: [[1, 2, 3]],
    },
    {
      change: "one lifts and another lands further away",
      down: [1, 3],
      apart: 400,
      through: [[1]],
    },
  ])(
    "keeps the zoom when $change, before a pinch and during one",
    async ({ down, apart, through }) => {
      for (const zoomFirst of [false, true]) {
        const body = makeElement({ localName: "body" });
        const harness = new TouchZoomVmHarness({
          guestWidth: 800,
          guestHeight: 844,
          contentWidth: 800,
          contentHeight: 844,
          viewportMeta: "width=device-width, initial-scale=1",
          elementAt: () => body,
        });
        const release = await harness.ready();
        // Where each finger is on the tile, which the page's scale divides.
        const at = new Map([
          [1, 100],
          [2, 200],
          [3, 500],
        ]);
        let seconds = 1;
        const send = (
          type: "touchStart" | "touchMove" | "touchEnd",
          ids: readonly number[],
        ) => {
          seconds += 0.01;
          const scale = harness.pageScaleFactor;
          return dispatchTouch(
            harness.session,
            type,
            ids.map((id) => ({
              id,
              x: (at.get(id) ?? 0) / scale,
              y: 400 / scale,
            })),
            seconds,
            1,
          );
        };

        /** Lands or lifts fingers until `to` are the ones down. */
        const change = (from: readonly number[], to: readonly number[]) =>
          to.length > from.length
            ? send("touchStart", to)
            : send(
                "touchEnd",
                from.filter((id) => !to.includes(id)),
              );

        await send("touchStart", [1]);
        await send("touchStart", [1, 2]);
        if (zoomFirst) {
          at.set(2, 250);
          await send("touchMove", [1, 2]);
          expect(harness.pageScaleFactor).toBe(1.5);
        }
        const before = harness.pageScaleFactor;
        let held = [1, 2];
        for (const next of through) {
          await change(held, next);
          held = next;
        }
        if (down.includes(2)) {
          at.set(2, 100 + apart);
          await send("touchMove", held);
        }
        await change(held, down);
        // The fingers down are measured at their first move after a lift.
        await send("touchMove", down);

        const [, second] = down;
        at.set(second ?? 0, 100 + apart * 1.1);
        await send("touchMove", down);

        expect(harness.pageScaleFactor).toBeCloseTo(before * 1.1, 5);
        await send("touchEnd", []);
        release();
      }
    },
  );

  describe("a page a pinch has taken over", () => {
    /** A page zoomed to `spread` by fingers 1 and 2, now at 200 and 200 + 100 * spread. */
    async function pinchedPage(spread: number) {
      const body = makeElement({ localName: "body" });
      const harness = new TouchZoomVmHarness({
        guestWidth: 800,
        guestHeight: 800,
        contentWidth: 800,
        contentHeight: 3000,
        viewportMeta: "width=device-width, initial-scale=1",
        elementAt: () => body,
      });
      harness.scrollY = 1000;
      const release = await harness.ready();
      const at = new Map([
        [1, { x: 200, y: 400 }],
        [2, { x: 300, y: 400 }],
        [3, { x: 600, y: 400 }],
      ]);
      let seconds = 1;
      const send = (
        type: "touchStart" | "touchMove" | "touchEnd",
        ids: readonly number[],
      ) => {
        seconds += 0.01;
        const scale = harness.pageScaleFactor;
        return dispatchTouch(
          harness.session,
          type,
          ids.map((id) => {
            const point = at.get(id) ?? { x: 0, y: 0 };
            return { id, x: point.x / scale, y: point.y / scale };
          }),
          seconds,
          1,
        );
      };
      const moveBy = (ids: readonly number[], dx: number, dy: number) => {
        for (const id of ids) {
          const point = at.get(id) ?? { x: 0, y: 0 };
          at.set(id, { x: point.x + dx, y: point.y + dy });
        }
        return send("touchMove", ids);
      };
      await send("touchStart", [1]);
      await send("touchStart", [1, 2]);
      at.set(2, { x: 200 + 100 * spread, y: 400 });
      await send("touchMove", [1, 2]);
      return {
        harness,
        release,
        send,
        moveBy,
        corner: () => ({
          x: harness.scrollX + harness.visualOffsetX,
          y: harness.scrollY + harness.visualOffsetY,
        }),
      };
    }

    it.each([
      { where: "part of the way in", spread: 2, scale: 2 },
      { where: "at the largest zoom", spread: 6, scale: 5 },
    ])(
      "follows two fingers that move together $where, and rests when they rest",
      async ({ spread, scale }) => {
        const page = await pinchedPage(spread);
        expect(page.harness.pageScaleFactor).toBe(scale);
        const before = page.corner();

        await page.moveBy([1, 2], -50, -100);

        expect(page.harness.pageScaleFactor).toBe(scale);
        expect(page.corner().x).toBeCloseTo(before.x + 50 / scale, 0);
        expect(page.corner().y).toBeCloseTo(before.y + 100 / scale, 0);

        page.harness.webContents.debugger.commands.length = 0;
        await page.moveBy([1, 2], 0, 0);
        expect(page.harness.scaleCommandsSent()).toEqual([]);
        expect(page.harness.wheelCommandsSent()).toEqual([]);
        page.release();
      },
    );

    it("does not jump to the finger that lifted when the other moves on", async () => {
      const page = await pinchedPage(2);
      const before = page.corner();
      await page.send("touchEnd", [1]);

      await page.moveBy([2], -40, -80);
      expect(page.corner()).toEqual(before);
      await page.moveBy([2], -40, -80);

      expect(page.corner().x).toBeCloseTo(before.x + 20, 0);
      expect(page.corner().y).toBeCloseTo(before.y + 40, 0);
      page.release();
    });

    it.each([
      {
        change: "the first finger lifts",
        steps: [["touchEnd", [1]]],
        left: [2],
      },
      {
        change: "the second finger lifts",
        steps: [["touchEnd", [2]]],
        left: [1],
      },
      {
        change: "one lifts and another lands",
        steps: [
          ["touchEnd", [2]],
          ["touchStart", [1, 3]],
        ],
        left: [1, 3],
      },
      {
        change: "a third lands and the first lifts",
        steps: [
          ["touchStart", [1, 2, 3]],
          ["touchEnd", [1]],
        ],
        left: [2, 3],
      },
      {
        change: "a third lands and two lift together",
        steps: [
          ["touchStart", [1, 2, 3]],
          ["touchEnd", [1, 2]],
        ],
        left: [3],
      },
    ] satisfies ReadonlyArray<{
      readonly change: string;
      readonly steps: ReadonlyArray<["touchStart" | "touchEnd", number[]]>;
      readonly left: readonly number[];
    }>)("follows the fingers left when $change", async ({ steps, left }) => {
      const page = await pinchedPage(2);
      const before = page.corner();
      for (const [type, ids] of steps) await page.send(type, ids);
      // The fingers left are measured at their first move after a lift.
      await page.moveBy(left, 0, 0);
      expect(page.corner()).toEqual(before);
      page.harness.webContents.debugger.commands.length = 0;

      await page.moveBy(left, -40, -80);

      expect(page.harness.pageScaleFactor).toBe(2);
      expect(page.corner().x).toBeCloseTo(before.x + 20, 0);
      expect(page.corner().y).toBeCloseTo(before.y + 40, 0);
      expect(page.harness.touchEventsSent()).toEqual([]);

      await page.send("touchEnd", []);
      expect(page.harness.pageScaleEvents.at(-1)).toEqual({
        pageScaleFactor: 2,
        ended: true,
      });
      page.release();
    });

    it("moves nothing more once a hand-back cut the pinch off", async () => {
      const page = await pinchedPage(2);
      await page.harness.session.setTouchEmulation(false);
      const before = page.corner();
      page.harness.webContents.debugger.commands.length = 0;

      await page.moveBy([1, 2], -50, -100).catch(() => undefined);
      await page.send("touchEnd", [1]).catch(() => undefined);
      await page.moveBy([1], -50, -100).catch(() => undefined);

      expect(page.corner()).toEqual(before);
      expect(page.harness.scaleCommandsSent()).toEqual([]);
      expect(page.harness.wheelCommandsSent()).toEqual([]);
      page.release();
    });
  });

  it.each([
    { limit: "", least: 0.4 },
    { limit: ", maximum-scale=1", least: 0.4 },
    { limit: ", minimum-scale=0.5", least: 0.5 },
    { limit: ", minimum-scale=1", least: 1 },
  ])(
    "a device-width page with wider content and '$limit' zooms out to $least",
    async ({ limit, least }) => {
      const body = makeElement({ localName: "body" });
      const harness = new TouchZoomVmHarness({
        guestWidth: 400,
        guestHeight: 800,
        contentWidth: 1000,
        contentHeight: 2000,
        viewportMeta: `width=device-width, initial-scale=1${limit}`,
        elementAt: () => body,
      });
      const release = await harness.ready();
      await harness.session.setViewportDensityOverride({
        width: 400,
        height: 800,
        deviceScaleFactor: 2.5,
        scale: 2.5,
        boxScale: 2.5,
      });
      const at = (id: number, x: number) => ({ id, x, y: 400 });
      const session = harness.session;
      await dispatchTouch(session, "touchStart", [at(1, 5)], 1, 1);
      await dispatchTouch(
        session,
        "touchStart",
        [at(1, 5), at(2, 390)],
        1.01,
        1,
      );
      await dispatchTouch(session, "touchMove", [at(1, 5), at(2, 40)], 1.02, 1);
      expect(harness.pageScaleFactor).toBe(least);
      release();
    },
  );

  it.each([
    { meta: "maximum-scale=1", most: 1, doubleTapped: 1 },
    {
      meta: "minimum-scale=0.25, maximum-scale=1",
      most: 1,
      doubleTapped: 1,
    },
    { meta: "maximum-scale=0.6", most: 0.6, doubleTapped: 0.6 },
    {
      meta: "maximum-scale=1, user-scalable=no",
      most: 0.4,
      doubleTapped: 0.4,
    },
  ])(
    "a wide page fitted at 0.4 with $meta zooms to $most and never below its fit",
    async ({ meta, most, doubleTapped }) => {
      const body = makeElement({ localName: "body" });
      const reached: number[] = [];
      for (const gesture of ["spread", "close", "double tap"]) {
        const harness = new TouchZoomVmHarness({
          guestWidth: 400,
          guestHeight: 800,
          layoutWidth: 1000,
          layoutHeight: 2000,
          contentWidth: 1000,
          contentHeight: 2000,
          viewportMeta: meta,
          elementAt: () => body,
        });
        harness.pageScaleFactor = 0.4;
        const release = await harness.ready();
        await harness.session.setViewportDensityOverride({
          width: 400,
          height: 800,
          deviceScaleFactor: 2.5,
          scale: 2.5,
          boxScale: 2.5,
        });
        const at = (id: number, x: number) => ({ id, x: x / 0.4, y: 1000 });
        if (gesture === "double tap") {
          for (const tapAt of [1, 1.12]) {
            await dispatchTouch(
              harness.session,
              "touchStart",
              [at(1, 200)],
              tapAt,
              1,
            );
            await dispatchTouch(
              harness.session,
              "touchEnd",
              [],
              tapAt + 0.04,
              1,
            );
          }
        } else {
          const [from, to] = gesture === "spread" ? [40, 390] : [390, 40];
          await dispatchTouch(harness.session, "touchStart", [at(1, 5)], 1, 1);
          await dispatchTouch(
            harness.session,
            "touchStart",
            [at(1, 5), at(2, from)],
            1.01,
            1,
          );
          await dispatchTouch(
            harness.session,
            "touchMove",
            [at(1, 5), at(2, to)],
            1.02,
            1,
          );
        }
        reached.push(harness.pageScaleFactor);
        release();
      }
      expect(reached).toEqual([most, 0.4, doubleTapped]);
    },
  );

  it("accumulates sub-pixel mouseWheel remainders across small pinch steps without drift", async () => {
    const { commands, port } = makeZoomPort();
    const zoom = new DesktopTouchZoom(port);

    // Fixed midpoint (50, 100), span 80 -> 90 in 10 steps (+1px/step):
    // each step produces ~0.24px wheel delta (< 0.5px), which would round to 0 every step
    // without fractional remainder accumulation.
    await zoom.afterTouchDispatched(
      {
        type: "touchStart",
        touchPoints: [
          { id: 1, x: 10, y: 100 },
          { id: 2, x: 90, y: 100 },
        ],
      },
      SECOND_FINGER_PLAN,
      1.0,
      0.4,
      2.5,
      true,
    );

    for (let step = 1; step <= 10; step += 1) {
      await zoom.afterTouchDispatched(
        {
          type: "touchMove",
          touchPoints: [
            { id: 1, x: 10 - step * 0.5, y: 100 },
            { id: 2, x: 90 + step * 0.5, y: 100 },
          ],
        },
        {
          ...SECOND_FINGER_PLAN,
          previousContactCount: 2,
          nextContactCount: 2,
          viewport: null,
        },
        1.0 + step * 0.01,
        0.4,
        2.5,
        true,
      );
    }

    const totalDeltaX = commands
      .filter(
        (c) =>
          c.method === "Input.dispatchMouseEvent" &&
          c.params["type"] === "mouseWheel",
      )
      .reduce((sum, c) => sum + Number(c.params["deltaX"]), 0);
    expect(totalDeltaX).toBe(2);
    zoom.dispose();
  });

  it("refuses browser pinch when page policy denies it (touch-action, preventDefault, user-scalable=no) and keeps 2-finger touches flowing to the page at scale 1", async () => {
    const html = makeElement({ localName: "html" });
    const touchNone = makeElement({
      localName: "div",
      touchAction: "none",
      parentElement: html,
    });
    const plain = makeElement({
      localName: "div",
      touchAction: "auto",
      parentElement: html,
    });
    const slotted = slotIntoTouchNoneBox(
      makeElement({ localName: "div", parentElement: html }),
    );

    const cases: ReadonlyArray<{
      readonly name: string;
      readonly viewportMeta: string | null;
      readonly element: MockElement;
      readonly preventMulti: boolean;
    }> = [
      {
        name: "touch-action: none",
        viewportMeta: "width=device-width, initial-scale=1",
        element: touchNone,
        preventMulti: false,
      },
      {
        name: "touch-action: none around the element's slot",
        viewportMeta: "width=device-width, initial-scale=1",
        element: slotted,
        preventMulti: false,
      },
      {
        name: "user-scalable=no",
        viewportMeta: "width=device-width, initial-scale=1, user-scalable=no",
        element: plain,
        preventMulti: false,
      },
      {
        name: "touchstart/touchmove preventDefault()",
        viewportMeta: "width=device-width, initial-scale=1",
        element: plain,
        preventMulti: true,
      },
    ];

    for (const scenario of cases) {
      const harness = new TouchZoomVmHarness({
        guestWidth: 390,
        guestHeight: 844,
        contentWidth: 390,
        contentHeight: 844,
        viewportMeta: scenario.viewportMeta,
        elementAt: () => scenario.element,
        onTouchEvent: (_type, count) => scenario.preventMulti && count >= 2,
      });
      const release = await harness.ready();
      harness.webContents.debugger.commands.length = 0;

      await dispatchTouch(
        harness.session,
        "touchStart",
        [{ id: 1, x: 100, y: 200 }],
        1.0,
        1,
      );
      await dispatchTouch(
        harness.session,
        "touchStart",
        [
          { id: 1, x: 100, y: 200 },
          { id: 2, x: 200, y: 200 },
        ],
        1.01,
        1,
      );
      const firstMove = await dispatchTouch(
        harness.session,
        "touchMove",
        [
          { id: 1, x: 50, y: 200 },
          { id: 2, x: 250, y: 200 },
        ],
        1.02,
        1,
      );
      const secondMove = await dispatchTouch(
        harness.session,
        "touchMove",
        [
          { id: 1, x: 30, y: 200 },
          { id: 2, x: 270, y: 200 },
        ],
        1.03,
        1,
      );
      await dispatchTouch(harness.session, "touchEnd", [], 1.04, 1);

      expect(firstMove, scenario.name).toEqual({
        kind: "cdpDispatchTouchEvent",
        ok: true,
      });
      expect(secondMove, scenario.name).toEqual({
        kind: "cdpDispatchTouchEvent",
        ok: true,
      });
      expect(harness.scaleCommandsSent(), scenario.name).toEqual([]);
      expect(harness.pageScaleEvents, scenario.name).toEqual([]);
      expect(
        harness.touchEventsSent().map((cmd) => cmd.params["type"]),
        scenario.name,
      ).toEqual([
        "touchStart",
        "touchStart",
        // The finger the debugger counted twice, evened out.
        "touchEnd",
        "touchMove",
        "touchMove",
        "touchEnd",
      ]);

      release();
    }
  });

  it("handles double-tap zoom (1 -> targetScale -> 1) on eligible elements vs refusal on <button>, single-tap tapDelayed + tapSettled, and resetTouchViewport restoring scale 1", async () => {
    const html = makeElement({
      localName: "html",
      clientWidth: 980,
      scrollWidth: 980,
    });
    const body = makeElement({
      localName: "body",
      parentElement: html,
      clientWidth: 980,
      scrollWidth: 980,
    });
    const card = makeElement({
      localName: "div",
      display: "block",
      rect: { left: 20, top: 100, width: 460, height: 200 },
      parentElement: body,
    });
    const button = makeElement({
      localName: "button",
      display: "inline-block",
      rect: { left: 20, top: 400, width: 120, height: 40 },
      parentElement: body,
    });

    const harness = new TouchZoomVmHarness({
      guestWidth: 980,
      guestHeight: 1600,
      contentWidth: 980,
      contentHeight: 2400,
      viewportMeta: null,
      elementAt: (_x, y) => (y >= 380 ? button : card),
    });
    const release = await harness.ready();
    harness.webContents.debugger.commands.length = 0;

    // 1. Single tap on card -> returns tapDelayed: true and fires tapSettled callback.
    await expect(
      dispatchTouch(
        harness.session,
        "touchStart",
        [{ id: 1, x: 100, y: 150 }],
        10.0,
        1,
      ),
    ).resolves.toEqual({ kind: "cdpDispatchTouchEvent", ok: true });
    await expect(
      dispatchTouch(harness.session, "touchEnd", [], 10.05, 1),
    ).resolves.toEqual({
      kind: "cdpDispatchTouchEvent",
      ok: true,
      tapDelayed: true,
    });
    await vi.waitFor(() => expect(harness.tapSettledCount).toBe(1));

    // 2. Second tap within 300 ms on non-interactive card -> zooms 1 -> targetScale.
    // fit = 980 / (460 + 24) ≈ 2.02479.
    const expectedTargetScale = 980 / (460 + 24);
    await dispatchTouch(
      harness.session,
      "touchStart",
      [{ id: 2, x: 105, y: 155 }],
      10.15,
      1,
    );
    const zoomedIn = await dispatchTouch(
      harness.session,
      "touchEnd",
      [],
      10.2,
      1,
    );
    expect(zoomedIn.kind).toBe("cdpDispatchTouchEvent");
    expect(zoomedIn.ok).toBe(true);
    if (zoomedIn.kind === "cdpDispatchTouchEvent" && zoomedIn.ok) {
      expect(zoomedIn.tapDelayed).toBe(true);
      expect(zoomedIn.pageScaleFactor).toBeCloseTo(expectedTargetScale, 5);
    }
    expect(harness.pageScaleFactor).toBeCloseTo(expectedTargetScale, 5);

    // 3. Double-tap again while zoomed -> restores 1.
    await dispatchTouch(
      harness.session,
      "touchStart",
      [{ id: 3, x: 105, y: 155 }],
      11.0,
      1,
    );
    await dispatchTouch(harness.session, "touchEnd", [], 11.04, 1);
    await dispatchTouch(
      harness.session,
      "touchStart",
      [{ id: 4, x: 105, y: 155 }],
      11.12,
      1,
    );
    const zoomedOut = await dispatchTouch(
      harness.session,
      "touchEnd",
      [],
      11.16,
      1,
    );
    expect(zoomedOut).toEqual({
      kind: "cdpDispatchTouchEvent",
      ok: true,
      pageScaleFactor: 1,
      tapDelayed: true,
    });
    expect(harness.pageScaleFactor).toBe(1);

    // 4. Double-tap on <button> is refused (stays at scale 1).
    const scalesBeforeButton = harness.scaleCommandsSent().length;
    await dispatchTouch(
      harness.session,
      "touchStart",
      [{ id: 5, x: 60, y: 420 }],
      12.0,
      1,
    );
    await dispatchTouch(harness.session, "touchEnd", [], 12.04, 1);
    await dispatchTouch(
      harness.session,
      "touchStart",
      [{ id: 6, x: 60, y: 420 }],
      12.12,
      1,
    );
    const buttonSecondTap = await dispatchTouch(
      harness.session,
      "touchEnd",
      [],
      12.16,
      1,
    );
    expect(buttonSecondTap).toEqual({
      kind: "cdpDispatchTouchEvent",
      ok: true,
      tapDelayed: true,
    });
    expect(harness.scaleCommandsSent()).toHaveLength(scalesBeforeButton);
    expect(harness.pageScaleFactor).toBe(1);

    // 5. Zoom back in via double-tap, then resetTouchViewport restores pageScaleFactor: 1 and disables touch emulation.
    await dispatchTouch(
      harness.session,
      "touchStart",
      [{ id: 7, x: 100, y: 150 }],
      13.0,
      1,
    );
    await dispatchTouch(harness.session, "touchEnd", [], 13.04, 1);
    await dispatchTouch(
      harness.session,
      "touchStart",
      [{ id: 8, x: 100, y: 150 }],
      13.12,
      1,
    );
    await dispatchTouch(harness.session, "touchEnd", [], 13.16, 1);
    expect(harness.pageScaleFactor).toBeGreaterThan(1.5);

    await harness.session.resetTouchViewport();
    expect(harness.pageScaleFactor).toBe(1);
    expect(harness.session.isTouchApplied()).toBe(false);
    expect(harness.scaleCommandsSent().at(-1)?.params).toEqual({
      pageScaleFactor: 1,
    });

    // 6. Fallback timer fires tapSettled when page binding does not respond within 80 ms.
    vi.useFakeTimers();
    await harness.session.setTouchEmulation(true);
    harness.suppressScheduleTapSettledBinding = true;
    const settledBeforeFallback = harness.tapSettledCount;
    await dispatchTouch(
      harness.session,
      "touchStart",
      [{ id: 9, x: 100, y: 150 }],
      14.0,
      1,
    );
    await dispatchTouch(harness.session, "touchEnd", [], 14.04, 1);
    await vi.advanceTimersByTimeAsync(79);
    expect(harness.tapSettledCount).toBe(settledBeforeFallback);
    await vi.advanceTimersByTimeAsync(1);
    expect(harness.tapSettledCount).toBe(settledBeforeFallback + 1);

    release();
  });

  it.each([
    { where: "in the page itself", isSlotted: false, zooms: 1 },
    {
      where: "in a slot of a box with touch-action: none",
      isSlotted: true,
      zooms: 0,
    },
  ])(
    "double tap on an element $where sends $zooms zoom",
    async ({ isSlotted, zooms }) => {
      const html = makeElement({ localName: "html" });
      const card = makeElement({
        localName: "div",
        rect: { left: 20, top: 100, width: 460, height: 200 },
        parentElement: html,
      });
      if (isSlotted) slotIntoTouchNoneBox(card);
      const harness = new TouchZoomVmHarness({
        guestWidth: 980,
        guestHeight: 1600,
        contentWidth: 980,
        contentHeight: 2400,
        viewportMeta: null,
        elementAt: () => card,
      });
      const release = await harness.ready();
      const finger = [{ id: 1, x: 105, y: 155 }];

      await dispatchTouch(harness.session, "touchStart", finger, 10, 1);
      await dispatchTouch(harness.session, "touchEnd", [], 10.05, 1);
      await dispatchTouch(harness.session, "touchStart", finger, 10.15, 1);
      await dispatchTouch(harness.session, "touchEnd", [], 10.2, 1);

      expect(harness.scaleCommandsSent()).toHaveLength(zooms);
      release();
    },
  );

  it("says when a slow tap has settled, and does not count it towards a double tap", async () => {
    const card = makeElement({
      localName: "div",
      display: "block",
      rect: { left: 20, top: 100, width: 460, height: 200 },
    });
    const harness = new TouchZoomVmHarness({
      guestWidth: 980,
      guestHeight: 1600,
      contentWidth: 980,
      contentHeight: 2400,
      viewportMeta: null,
      elementAt: () => card,
    });
    const release = await harness.ready();
    harness.webContents.debugger.commands.length = 0;
    const point = { id: 1, x: 100, y: 150 };

    await dispatchTouch(harness.session, "touchStart", [point], 10.0, 1);
    await expect(
      dispatchTouch(harness.session, "touchEnd", [], 10.33, 1),
    ).resolves.toEqual({
      kind: "cdpDispatchTouchEvent",
      ok: true,
      tapDelayed: true,
    });
    await vi.waitFor(() => expect(harness.tapSettledCount).toBe(1));

    await dispatchTouch(harness.session, "touchStart", [point], 10.4, 1);
    await dispatchTouch(harness.session, "touchEnd", [], 10.45, 1);
    expect(harness.scaleCommandsSent()).toEqual([]);

    release();
  });

  it.each([
    {
      name: "a 980px page with no viewport tag, fitted at phone density",
      densityScale: 2.5,
      viewportMeta: null,
      guestWidth: 390,
      layoutWidth: 980,
      contentWidth: 980,
      restingScale: 390 / 980,
      zoomedScale: 1,
    },
    {
      name: "a 980px page with no viewport tag, the phone's layout held at scale 1",
      densityScale: 1,
      viewportMeta: null,
      guestWidth: 390,
      layoutWidth: 980,
      contentWidth: 980,
      restingScale: 390 / 980,
      zoomedScale: 1,
    },
    {
      name: "a device-width page with wider content at phone density",
      densityScale: 2.5,
      viewportMeta: "width=device-width, initial-scale=1",
      guestWidth: 390,
      layoutWidth: 390,
      contentWidth: 600,
      restingScale: 1,
      zoomedScale: 2,
    },
    {
      name: "a device-width page with wider content and no density override",
      densityScale: null,
      viewportMeta: "width=device-width, initial-scale=1",
      guestWidth: 820,
      layoutWidth: 820,
      contentWidth: 1024,
      restingScale: 1,
      zoomedScale: 2,
    },
  ])(
    "double tap zooms in from the resting scale and the next one returns to it: $name",
    async ({ densityScale, restingScale, zoomedScale, ...page }) => {
      const content = makeElement({
        localName: "div",
        rect: { left: 0, top: 0, width: page.contentWidth, height: 2000 },
      });
      const harness = new TouchZoomVmHarness({
        ...page,
        guestHeight: 600,
        layoutHeight: (600 * page.layoutWidth) / page.guestWidth,
        contentHeight: 2000,
        elementAt: () => content,
      });
      harness.pageScaleFactor = restingScale;
      const release = await harness.ready();
      if (densityScale !== null) {
        await harness.session.setViewportDensityOverride({
          width: page.guestWidth,
          height: 600,
          deviceScaleFactor: densityScale,
          scale: densityScale,
          boxScale: densityScale,
        });
      }

      // Two double taps, too far apart to pair with each other.
      const scaleAfterTap: number[] = [];
      for (const tapAt of [1, 1.12, 2, 2.12]) {
        const point = {
          id: 1,
          x: 100 / harness.pageScaleFactor,
          y: 200 / harness.pageScaleFactor,
        };
        await dispatchTouch(harness.session, "touchStart", [point], tapAt, 1);
        await dispatchTouch(harness.session, "touchEnd", [], tapAt + 0.04, 1);
        scaleAfterTap.push(harness.pageScaleFactor);
      }

      expect(scaleAfterTap).toEqual([
        restingScale,
        zoomedScale,
        zoomedScale,
        restingScale,
      ]);
      release();
    },
  );

  it.each([{ densityScale: 2.5 }, { densityScale: 1 }])(
    "uses cssLayoutViewport and fitScale (visibleWidth / contentWidth) so a 980px no-viewport page on a 390px tile zooms into the right column and pinches back out to fit, at density scale $densityScale",
    async ({ densityScale }) => {
      const fitScale = 390 / 980;
      const html = makeElement({
        localName: "html",
        clientWidth: 980,
        scrollWidth: 980,
      });
      const body = makeElement({
        localName: "body",
        parentElement: html,
        clientWidth: 980,
        scrollWidth: 980,
      });
      const harness = new TouchZoomVmHarness({
        guestWidth: 390,
        guestHeight: 600,
        layoutWidth: 980,
        layoutHeight: 1508,
        contentWidth: 980,
        contentHeight: 2000,
        viewportMeta: null,
        elementAt: () => body,
      });
      harness.pageScaleFactor = fitScale;
      const release = await harness.ready();
      await harness.session.setViewportDensityOverride({
        width: 390,
        height: 600,
        deviceScaleFactor: densityScale,
        scale: densityScale,
        boxScale: densityScale,
      });

      const cx = 300;
      const cy = 200;
      await dispatchTouch(
        harness.session,
        "touchStart",
        [{ id: 1, x: cx / fitScale, y: (cy - 50) / fitScale }],
        1.0,
        1,
      );
      await dispatchTouch(
        harness.session,
        "touchStart",
        [
          { id: 1, x: cx / fitScale, y: (cy - 50) / fitScale },
          { id: 2, x: cx / fitScale, y: (cy + 50) / fitScale },
        ],
        1.01,
        1,
      );
      const zoomedIn = await dispatchTouch(
        harness.session,
        "touchMove",
        [
          { id: 1, x: cx / fitScale, y: (cy - 150) / fitScale },
          { id: 2, x: cx / fitScale, y: (cy + 150) / fitScale },
        ],
        1.02,
        1,
      );
      expect(zoomedIn.ok).toBe(true);
      expect(harness.pageScaleFactor).toBeCloseTo(fitScale * 3, 4);
      expect(harness.visualOffsetX).toBeGreaterThan(480);
      const tileXAfterZoom =
        (300 / fitScale - harness.visualOffsetX) * harness.pageScaleFactor;
      expect(Math.abs(tileXAfterZoom - 300)).toBeLessThan(2);
      await dispatchTouch(harness.session, "touchEnd", [], 1.03, 1);

      const sNow = harness.pageScaleFactor;
      await dispatchTouch(
        harness.session,
        "touchStart",
        [{ id: 3, x: cx / sNow, y: (cy - 150) / sNow }],
        2.0,
        1,
      );
      await dispatchTouch(
        harness.session,
        "touchStart",
        [
          { id: 3, x: cx / sNow, y: (cy - 150) / sNow },
          { id: 4, x: cx / sNow, y: (cy + 150) / sNow },
        ],
        2.01,
        1,
      );
      await dispatchTouch(
        harness.session,
        "touchMove",
        [
          { id: 3, x: cx / sNow, y: (cy - 20) / sNow },
          { id: 4, x: cx / sNow, y: (cy + 20) / sNow },
        ],
        2.02,
        1,
      );
      expect(harness.pageScaleFactor).toBeCloseTo(fitScale, 4);
      expect(harness.visualOffsetX).toBeCloseTo(0, 1);
      release();
    },
  );

  it("double tap on a page with minimum-scale=1.5 zooms in from 1.5 and comes back to 1.5, never to 1", async () => {
    const content = makeElement({ localName: "div" });
    const harness = new TouchZoomVmHarness({
      guestWidth: 390,
      guestHeight: 844,
      contentWidth: 390,
      contentHeight: 844,
      viewportMeta: "width=device-width, minimum-scale=1.5",
      elementAt: () => content,
    });
    const release = await harness.ready();

    const landedAt: Array<{ readonly from: number; readonly to: number }> = [];
    for (const { from, startAt } of [
      { from: 1.5, startAt: 1 },
      { from: 3, startAt: 2 },
    ]) {
      harness.pageScaleFactor = from;
      const point = { id: 1, x: 100 / from, y: 200 / from };
      for (const tapAt of [startAt, startAt + 0.12]) {
        await dispatchTouch(harness.session, "touchStart", [point], tapAt, 1);
        await dispatchTouch(harness.session, "touchEnd", [], tapAt + 0.04, 1);
      }
      landedAt.push({ from, to: harness.pageScaleFactor });
    }

    expect(landedAt).toEqual([
      { from: 1.5, to: 2 },
      { from: 3, to: 1.5 },
    ]);
    release();
  });

  /** A zoom whose page a pinch has taken over. */
  async function takenPinch(): Promise<DesktopTouchZoom> {
    const { port } = makeZoomPort();
    const zoom = new DesktopTouchZoom(port);
    await pinchDown(zoom, RESTING_VIEWPORT);
    await pinchSpread(zoom);
    return zoom;
  }

  /** Whether a step of the gesture is kept from Chromium. */
  function beforeStep(
    zoom: DesktopTouchZoom,
    type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel",
    previousContactCount: number,
    nextContactCount: number,
  ) {
    return zoom.beforeTouchDispatch(
      { type, touchPoints: [] },
      { ...SECOND_FINGER_PLAN, previousContactCount, nextContactCount },
    );
  }

  it("keeps a cancel from Chromium when the page is replaced while a pinch has the fingers, and lets the next finger through", async () => {
    const zoom = await takenPinch();

    zoom.navigationStarted();

    // Chromium has no fingers since the takeover, and would refuse it.
    await expect(beforeStep(zoom, "touchCancel", 2, 0)).resolves.toEqual({
      suppressRawTouch: true,
    });
    await expect(beforeStep(zoom, "touchStart", 0, 1)).resolves.toEqual({
      suppressRawTouch: false,
    });
    await expect(beforeStep(zoom, "touchMove", 1, 1)).resolves.toEqual({
      suppressRawTouch: false,
    });
    zoom.dispose();
  });

  it("keeps a move and the last lift from Chromium after the page is replaced under a pinch", async () => {
    const zoom = await takenPinch();

    zoom.navigationStarted();

    await expect(beforeStep(zoom, "touchMove", 2, 2)).resolves.toEqual({
      suppressRawTouch: true,
    });
    await expect(beforeStep(zoom, "touchEnd", 2, 0)).resolves.toEqual({
      suppressRawTouch: true,
    });
    await expect(beforeStep(zoom, "touchStart", 0, 1)).resolves.toEqual({
      suppressRawTouch: false,
    });
    zoom.dispose();
  });

  it("asks the new document about a double tap when a navigation started during the install", async () => {
    const { commands, port, reportReady } = makeZoomPort();
    const evaluation = makeAnswerHold();
    const zoom = new DesktopTouchZoom({
      ...port,
      sendCommand: (method, params, sessionId) => {
        const answer = port.sendCommand(method, params, sessionId);
        return method === "Runtime.evaluate" ? evaluation.hold(answer) : answer;
      },
    });

    const installed = zoom.ensureInstalled();
    await evaluation.reached;
    zoom.navigationStarted();
    reportReady(2);
    evaluation.release();
    await installed;
    await doubleTap(zoom);

    expect(
      commands
        .filter(({ params }) => isDoubleTapPolicyCall(params))
        .map(({ params }) => params["contextId"]),
    ).toEqual([2]);
    zoom.dispose();
  });

  it.each([
    {
      name: "policy answer",
      isHeld: (_call: string, params: Record<string, unknown>) =>
        isDoubleTapPolicyCall(params),
    },
    {
      name: "viewport metrics",
      isHeld: (call: string) => call === VIEWPORT_READ,
    },
  ])(
    "drops a double tap handed back while it waits for the $name",
    async ({ isHeld }) => {
      const { commands, zoom, reached, release, reports } =
        makeHeldZoom(isHeld);

      const secondLift = doubleTap(zoom);
      await reached;
      zoom.reset();
      release();
      await secondLift;

      expect({ applied: appliedScales(commands), reports }).toEqual({
        applied: [],
        reports: [],
      });
      zoom.dispose();
    },
  );

  it("reports no scale for a double tap handed back while its scale is being set", async () => {
    const { zoom, reached, release, reports } = makeHeldZoom(
      (call) => call === "Emulation.setPageScaleFactor",
    );

    const secondLift = doubleTap(zoom);
    await reached;
    zoom.reset();
    release();
    await secondLift;

    expect(reports).toEqual([]);
    zoom.dispose();
  });

  it("drops a double tap when touch is withdrawn without a hand-back while the page is asked", async () => {
    const { commands, zoom, reached, release, withdrawTouch } = makeHeldZoom(
      (_call, params) => isDoubleTapPolicyCall(params),
    );

    const secondLift = doubleTap(zoom);
    await reached;
    withdrawTouch();
    release();
    await secondLift;

    expect(appliedScales(commands)).toEqual([]);
    zoom.dispose();
  });

  it("does not zoom from a pinch start handed back while it reads the viewport", async () => {
    const { commands, zoom, reached, release } = makeHeldZoom(
      (call) => call === VIEWPORT_READ,
    );

    const down = pinchDown(zoom, null);
    await reached;
    zoom.reset();
    release();
    await down;
    await pinchSpread(zoom);

    expect(appliedScales(commands)).toEqual([]);
    zoom.dispose();
  });

  it.each([
    {
      name: "scale is being set",
      isHeld: (call: string) => call === "Emulation.setPageScaleFactor",
    },
    {
      name: "layout is being scrolled",
      isHeld: (_call: string, params: Record<string, unknown>) =>
        String(params["expression"]).includes("?.scrollLayout("),
    },
  ])("stops a pinch step handed back while its $name", async ({ isHeld }) => {
    const { commands, zoom, reached, release, reports } = makeHeldZoom(isHeld);
    // Content 10px wider than the layout: the step scrolls the layout, then
    // pans the rest with a wheel.
    await pinchDown(zoom, { ...RESTING_VIEWPORT, contentWidth: 400 });

    const step = pinchSpread(zoom);
    await reached;
    zoom.reset();
    commands.length = 0;
    release();
    const outcome = await step;

    expect({
      sent: commands.map(({ method }) => method),
      reports,
      outcome,
    }).toEqual({ sent: [], reports: [], outcome: {} });
    zoom.dispose();
  });

  it.each([
    {
      name: "page is asked",
      isHeld: (_call: string, params: Record<string, unknown>) =>
        String(params["expression"]).includes("?.pinchPolicy("),
    },
    {
      name: "viewport is read after the touch cancel",
      isHeld: (call: string) => call === VIEWPORT_READ,
    },
  ])(
    "stops a pinch step when touch is withdrawn without a hand-back while the $name",
    async ({ isHeld }) => {
      const { commands, zoom, reached, release, withdrawTouch } =
        makeHeldZoom(isHeld);
      await pinchDown(zoom, RESTING_VIEWPORT);

      const step = pinchSpread(zoom);
      await reached;
      withdrawTouch();
      commands.length = 0;
      release();
      await step;

      expect(commands.map(({ method }) => method)).toEqual([]);
      zoom.dispose();
    },
  );

  it("sends no correction and no final scale for a pinch lift handed back while the page settles", async () => {
    const { commands, zoom, reached, release, reports } = makeHeldZoom(
      (_call, params) =>
        String(params["expression"]).includes("?.settledVisualOffset("),
    );
    await pinchDown(zoom, RESTING_VIEWPORT);
    // The fake page pans as if drawn at 0.4, so this step, sent at 1, settles
    // off its target and needs a correction.
    await pinchSpread(zoom);

    const lift = zoom.afterTouchDispatched(
      { type: "touchEnd", touchPoints: [] },
      { ...SECOND_FINGER_PLAN, previousContactCount: 2, nextContactCount: 0 },
      1.02,
      1,
      1,
      false,
    );
    await reached;
    zoom.reset();
    commands.length = 0;
    release();
    await lift;

    expect({ sent: commands.map(({ method }) => method), reports }).toEqual({
      sent: [],
      reports: [{ pageScaleFactor: 2, ended: false }],
    });
    zoom.dispose();
  });

  it("ends a pinch step whose wheel turn is never answered when the page commits, and takes the next finger", async () => {
    const body = makeElement({
      localName: "body",
      parentElement: makeElement({ localName: "html" }),
    });
    const harness = new TouchZoomVmHarness({
      guestWidth: 390,
      guestHeight: 844,
      contentWidth: 390,
      contentHeight: 844,
      viewportMeta: "width=device-width, initial-scale=1",
      elementAt: () => body,
    });
    const release = await harness.ready();
    const reached = Promise.withResolvers<void>();
    const answer = harness.webContents.debugger.sendCommand;
    harness.webContents.debugger.sendCommand = (method, params, sessionId) => {
      const sent = answer(method, params, sessionId);
      if (params["type"] !== "mouseWheel") return sent;
      reached.resolve();
      return new Promise(() => undefined);
    };
    const step = (
      type: "touchStart" | "touchMove" | "touchEnd",
      points: Parameters<typeof dispatchTouch>[2],
    ) => dispatchTouch(harness.session, type, points, null, 1);
    await step("touchStart", [{ id: 1, x: 150, y: 400 }]);
    await step("touchStart", [
      { id: 1, x: 150, y: 400 },
      { id: 2, x: 250, y: 400 },
    ]);
    const spread = step("touchMove", [
      { id: 1, x: 100, y: 400 },
      { id: 2, x: 300, y: 400 },
    ]);
    await reached.promise;

    harness.session.notifyTouchNavigationStarted();
    harness.session.notifyDocumentCommitted();

    await expect(spread).resolves.toMatchObject({ ok: true });
    await step("touchEnd", []);
    await expect(
      step("touchStart", [{ id: 3, x: 150, y: 400 }]),
    ).resolves.toEqual({ kind: "cdpDispatchTouchEvent", ok: true });
    expect(harness.touchEventsSent().at(-1)?.params["type"]).toBe("touchStart");
    release();
    harness.session.dispose();
  });
});

describe("a gesture on a tab that meets a page load", () => {
  /** A tab a phone has, on a page a pinch and a double tap can zoom. */
  async function zoomable() {
    const body = makeElement({
      localName: "body",
      parentElement: makeElement({ localName: "html" }),
    });
    const harness = new TouchZoomVmHarness({
      guestWidth: 390,
      guestHeight: 844,
      contentWidth: 390,
      contentHeight: 844,
      // A double tap does nothing on a page as wide as the device.
      viewportMeta: null,
      elementAt: () => body,
    });
    await harness.ready();
    harness.webContents.debugger.commands.length = 0;
    const step = (
      type: "touchStart" | "touchMove" | "touchEnd",
      points: Parameters<typeof dispatchTouch>[2],
      seconds: number,
    ) => dispatchTouch(harness.session, type, points, seconds, 1);
    const tap = async (seconds: number): Promise<void> => {
      await step("touchStart", [{ id: 1, x: 200, y: 300 }], seconds);
      await step("touchEnd", [], seconds + 0.05);
    };
    const startLoad = (): void => {
      harness.pageChanging = true;
      harness.session.notifyTouchNavigationStarted();
    };
    /** The load ends and the page stays, as after a 204. */
    const stopLoad = (): void => {
      harness.pageChanging = false;
    };
    return { harness, step, tap, startLoad, stopLoad };
  }

  const FIRST = { id: 1, x: 150, y: 400 };
  const SECOND = { id: 2, x: 250, y: 400 };
  const SPREAD = [
    { id: 1, x: 100, y: 400 },
    { id: 2, x: 300, y: 400 },
  ];

  it("starts no pinch from two fingers that met the load, also once it has stopped, and takes the next pinch", async () => {
    const tab = await zoomable();
    tab.startLoad();
    await tab.step("touchStart", [FIRST], 1);
    await tab.step("touchStart", [FIRST, SECOND], 1.01);
    tab.stopLoad();

    await tab.step("touchMove", SPREAD, 1.02);

    expect(tab.harness.scaleCommandsSent()).toEqual([]);
    expect(tab.harness.pageScaleEvents).toEqual([]);
    await tab.step("touchEnd", [], 1.03);
    await tab.step("touchStart", [FIRST], 2);
    await tab.step("touchStart", [FIRST, SECOND], 2.01);
    await tab.step("touchMove", SPREAD, 2.02);
    expect(tab.harness.scaleCommandsSent()).not.toEqual([]);
  });

  it("does not take the first tap after a tap made during the load for the second of a double tap", async () => {
    const tab = await zoomable();
    tab.startLoad();
    await tab.tap(1);
    tab.stopLoad();

    await tab.tap(1.1);

    expect(tab.harness.scaleCommandsSent()).toEqual([]);
    // The two taps after it are a double tap.
    await tab.tap(1.2);
    expect(tab.harness.scaleCommandsSent()).not.toEqual([]);
  });
});

describe("DesktopTouchZoom on an embedded page", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const SESSION = "session-embed";
  const ON_EMBED: DesktopTouchPlan = {
    ...SECOND_FINGER_PLAN,
    recipient: {
      kind: "oopif",
      session: { sessionId: SESSION, isLive: () => true },
    },
    sessionId: SESSION,
    // Read from the fake page at each step, which the zoom moves.
    viewport: null,
  };

  /** One step of fingers at `xs`, as the debug session gives it to the zoom. */
  async function step(
    zoom: DesktopTouchZoom,
    plan: DesktopTouchPlan,
    type: "touchStart" | "touchMove" | "touchEnd",
    xs: readonly number[],
    counts: readonly [number, number],
    atSeconds: number,
  ) {
    const input = {
      type,
      touchPoints: xs.map((x, index) => ({ id: index + 1, x, y: 400 })),
    };
    const stepPlan = {
      ...plan,
      previousContactCount: counts[0],
      nextContactCount: counts[1],
    };
    const { suppressRawTouch } = await zoom.beforeTouchDispatch(
      input,
      stepPlan,
    );
    // The fake page scrolls by a wheel's delta over 0.4, the guest's scale.
    const outcome = await zoom.afterTouchDispatched(
      input,
      stepPlan,
      atSeconds,
      0.4,
      1,
      false,
    );
    return { suppressRawTouch, outcome };
  }

  /** Two fingers land 100 apart; `spread` puts them 200 apart. */
  async function fingersDown(zoom: DesktopTouchZoom) {
    await step(zoom, ON_EMBED, "touchStart", [150, 250], [0, 2], 1);
    return () => step(zoom, ON_EMBED, "touchMove", [100, 300], [2, 2], 1.01);
  }

  const cancelSessions = (commands: readonly RecordedCommand[]) =>
    commands
      .filter(({ params }) => params["type"] === "touchCancel")
      .map(({ sessionId }) => sessionId);

  it("zooms once the embedded page lets go, cancels there, and keeps the rest of the gesture from it", async () => {
    const { commands, port } = makeZoomPort();
    let isFree = false;
    const zoom = new DesktopTouchZoom({
      ...port,
      isEmbedPinchFree: () => isFree,
    });
    const spread = await fingersDown(zoom);

    await expect(spread()).resolves.toEqual({
      suppressRawTouch: false,
      outcome: {},
    });
    expect(appliedScales(commands)).toEqual([]);
    expect(cancelSessions(commands)).toEqual([]);

    isFree = true;
    await expect(spread()).resolves.toMatchObject({
      outcome: { pageScaleFactor: 2 },
    });
    expect(cancelSessions(commands)).toEqual([SESSION]);
    // The tab's page is told that it heard no finger.
    expect(
      commands
        .map(({ params }) => String(params["expression"]))
        .filter((expression) => expression.includes("?.pinchPolicy("))
        .at(-1),
    ).toContain(", true) ?? null");
    await expect(spread()).resolves.toMatchObject({ suppressRawTouch: true });
    await expect(
      step(zoom, ON_EMBED, "touchEnd", [], [2, 0], 1.05),
    ).resolves.toMatchObject({ suppressRawTouch: true });
    zoom.dispose();
  });

  it("does not zoom when the tab's own page refuses", async () => {
    const { commands, port } = makeZoomPort();
    let questions = 0;
    const zoom = new DesktopTouchZoom({
      ...port,
      sendCommand: async (method, params, sessionId) => {
        const sent = await port.sendCommand(method, params, sessionId);
        // The first one, at the landing, is allowed.
        return String(params["expression"]).includes("?.pinchPolicy(") &&
          (questions += 1) > 1
          ? {
              result: {
                value: {
                  allowed: false,
                  isKept: false,
                  minScale: 1,
                  maxScale: 5,
                },
              },
            }
          : sent;
      },
    });
    const spread = await fingersDown(zoom);

    await spread();

    expect(appliedScales(commands)).toEqual([]);
    expect(cancelSessions(commands)).toEqual([]);
    zoom.dispose();
  });

  it.each([
    {
      refused: "while the move still waits for its own answer",
      moveHeldAt: "question",
      applied: [],
      cancels: [],
      outcome: {},
      told: [],
    },
    {
      refused: "while the move reads the viewport again, after its cancel",
      moveHeldAt: "read",
      applied: [],
      cancels: [SESSION],
      outcome: {},
      told: [],
    },
    {
      refused: "while the move's scale is being applied",
      moveHeldAt: "scale",
      applied: [2],
      cancels: [SESSION],
      outcome: { pageScaleFactor: 2 },
      told: [{ pageScaleFactor: 2, ended: false }],
    },
  ])(
    "takes the landing's refusal, given $refused, only for a zoom not yet made",
    async ({ moveHeldAt, applied, cancels, outcome, told }) => {
      const { commands, port } = makeZoomPort();
      const answers: Array<(allowed: boolean) => void> = [];
      const held = makeAnswerHold();
      const zoom = new DesktopTouchZoom({
        ...port,
        sendCommand: (method, params, sessionId) => {
          const sent = port.sendCommand(method, params, sessionId);
          if (String(params["expression"]).includes("?.pinchPolicy(")) {
            const answer = Promise.withResolvers<Record<string, unknown>>();
            answers.push((allowed) =>
              answer.resolve({
                result: {
                  value: { allowed, isKept: false, minScale: 1, maxScale: 5 },
                },
              }),
            );
            return answer.promise;
          }
          return moveHeldAt === "scale" &&
            method === "Emulation.setPageScaleFactor"
            ? held.hold(sent)
            : sent;
        },
        readViewportMetrics: () => {
          const read = port.readViewportMetrics();
          return moveHeldAt === "read" && cancelSessions(commands).length > 0
            ? held.hold(read)
            : read;
        },
      });
      const reports: unknown[] = [];
      zoom.subscribe({
        pageScale: (pageScaleFactor, ended) =>
          reports.push({ pageScaleFactor, ended }),
        tapSettled: () => undefined,
      });
      const spread = await fingersDown(zoom);
      const move = spread();
      // The landing's question, then the move's.
      await vi.waitFor(() => expect(answers).toHaveLength(2));
      const [answerLanding, answerMove] = answers;
      const refuseLanding = async () => {
        answerLanding?.(false);
        await new Promise<void>((resolve) => setImmediate(resolve));
      };

      if (moveHeldAt === "question") {
        await refuseLanding();
        answerMove?.(true);
      } else {
        answerMove?.(true);
        await held.reached;
        await refuseLanding();
        held.release();
      }

      expect((await move).outcome).toEqual(outcome);
      expect(appliedScales(commands)).toEqual(applied);
      expect(cancelSessions(commands)).toEqual(cancels);
      expect(reports).toEqual(told);
      zoom.dispose();
    },
  );

  it.each([
    { pinch: "on the tab's page", isEmbedded: false, allowed: false },
    { pinch: "on an embedded page", isEmbedded: true, allowed: true },
  ])(
    "counts the tab page's refused two-finger moves only for a pinch $pinch",
    async ({ isEmbedded, allowed }) => {
      const body = makeElement({ localName: "body" });
      const harness = new TouchZoomVmHarness({
        guestWidth: 390,
        guestHeight: 844,
        contentWidth: 390,
        contentHeight: 844,
        viewportMeta: "width=device-width, initial-scale=1",
        elementAt: () => body,
        onTouchEvent: (_type, count) => count >= 2,
      });
      const release = await harness.ready();
      const fingers = [
        { id: 1, x: 100, y: 200 },
        { id: 2, x: 200, y: 200 },
      ];
      await dispatchTouch(
        harness.session,
        "touchStart",
        fingers.slice(0, 1),
        1,
        1,
      );
      await dispatchTouch(harness.session, "touchStart", fingers, 1.01, 1);
      await dispatchTouch(harness.session, "touchMove", fingers, 1.02, 1);

      const answer = await harness.webContents.debugger.sendCommand(
        "Runtime.evaluate",
        {
          expression: `globalThis.traycerDesktopTouchZoom?.pinchPolicy(100, 200, 200, 200, false, ${isEmbedded})`,
        },
        undefined,
      );

      // The fake page answers with the script's own promise.
      const value = Reflect.get(
        Object(Reflect.get(Object(answer), "result")),
        "value",
      );
      await expect(value).resolves.toMatchObject({ allowed });
      release();
    },
  );

  it("zooms without the answer to its cancel in the embedded page", async () => {
    const { port } = makeZoomPort();
    const zoom = new DesktopTouchZoom({
      ...port,
      cancelTouch: () => new Promise<void>(() => undefined),
    });
    const spread = await fingersDown(zoom);

    await expect(spread()).resolves.toMatchObject({
      outcome: { pageScaleFactor: 2 },
    });
    zoom.dispose();
  });

  it("moves the page under the one finger a pinch leaves", async () => {
    const { commands, port } = makeZoomPort();
    const zoom = new DesktopTouchZoom(port);
    await (
      await fingersDown(zoom)
    )();
    await step(zoom, ON_EMBED, "touchEnd", [300], [2, 1], 1.02);
    await step(zoom, ON_EMBED, "touchMove", [100], [1, 1], 1.03);
    commands.length = 0;

    await step(zoom, ON_EMBED, "touchMove", [60], [1, 1], 1.04);

    expect(commands.map(({ params }) => params["type"])).toContain(
      "mouseWheel",
    );
    zoom.dispose();
  });

  it("takes no tap of its own from a finger on an embedded page after one whose lift never came", async () => {
    vi.useFakeTimers();
    const { port } = makeZoomPort();
    const zoom = new DesktopTouchZoom(port);
    let settled = 0;
    zoom.subscribe({
      pageScale: () => undefined,
      tapSettled: () => {
        settled += 1;
      },
    });
    // A long press took the lift of this finger on the tab's page.
    await step(zoom, SECOND_FINGER_PLAN, "touchStart", [100], [0, 1], 1);

    await step(zoom, ON_EMBED, "touchStart", [100], [0, 1], 2);
    const lift = await step(zoom, ON_EMBED, "touchEnd", [], [1, 0], 2.03);
    await vi.runAllTimersAsync();

    expect(lift.outcome).toEqual({});
    expect(settled).toBe(0);
    zoom.dispose();
  });

  it.each([
    { taps: "two on the embedded page", on: [ON_EMBED, ON_EMBED] },
    {
      taps: "one on the embedded page between two on the tab's",
      on: [SECOND_FINGER_PLAN, ON_EMBED, SECOND_FINGER_PLAN],
    },
  ])("takes no double tap from quick taps: $taps", async ({ on }) => {
    const { commands, port } = makeZoomPort();
    const zoom = new DesktopTouchZoom(port);
    let atSeconds = 1;

    for (const plan of on) {
      await step(zoom, plan, "touchStart", [100], [0, 1], atSeconds);
      await step(zoom, plan, "touchEnd", [], [1, 0], atSeconds + 0.03);
      atSeconds += 0.08;
    }

    expect(
      commands.filter(({ params }) => isDoubleTapPolicyCall(params)),
    ).toEqual([]);
    expect(appliedScales(commands)).toEqual([]);
    zoom.dispose();
  });

  interface BusyPinch {
    readonly commands: readonly RecordedCommand[];
    readonly zoom: DesktopTouchZoom;
    readonly reports: ReadonlyArray<readonly [number, boolean]>;
    readonly page: { isFree: boolean; isKept: boolean };
    readonly move: (
      xs: readonly [number, number],
    ) => Promise<DesktopTouchDispatchOutcome>;
    /** As `move`, with both fingers at `y`, 400 where they landed. */
    readonly moveAt: (
      xs: readonly [number, number],
      y: number,
    ) => Promise<DesktopTouchDispatchOutcome>;
    /** What the debug session has done before a step. */
    readonly catchUp: (
      type: DesktopTouchInput["type"],
    ) => Promise<DesktopTouchDispatchOutcome>;
    /** The page says that the pinch is the tab's. */
    readonly takes: () => void;
    /** The page says that it handles the fingers itself. */
    readonly keeps: () => void;
    readonly report: () => void;
    readonly land: () => Promise<unknown>;
    readonly lift: () => Promise<unknown>;
    /** Keeps the tab page's answer to the next question about a pinch. */
    readonly holdQuestion: () => HeldQuestion;
    /** Keeps the embedded page's answer to the lift's next question. */
    readonly holdLiftQuestion: () => PromiseWithResolvers<void>;
  }

  interface PinchPolicyAnswer {
    readonly allowed: boolean;
    readonly isKept: boolean;
    readonly minScale: number;
    readonly maxScale: number;
  }

  interface HeldQuestion {
    readonly asked: Promise<void>;
    readonly answer: (value: PinchPolicyAnswer | null) => void;
  }

  const REFUSES = { allowed: false, isKept: false, minScale: 1, maxScale: 5 };

  /** A busy embedded page that no finger is on yet. */
  function busyPage(now: () => number): BusyPinch {
    const { commands, port, reportEmbed } = makeZoomPort();
    const page = { isFree: false, isKept: false };
    const heldQuestions: Array<() => Promise<unknown>> = [];
    const heldLiftQuestions: Array<Promise<void>> = [];
    const zoom = new DesktopTouchZoom({
      ...port,
      now,
      isEmbedPinchFree: () => page.isFree,
      hasEmbedKept: () => page.isKept,
      sendCommand: (method, params, sessionId) => {
        const answer = port.sendCommand(method, params, sessionId);
        if (String(params["expression"]).includes("?.pinchPolicy(")) {
          const heldQuestion = heldQuestions.shift();
          if (heldQuestion !== undefined) return heldQuestion();
        }
        if (params["expression"] === "0") {
          const held = heldLiftQuestions.shift();
          if (held !== undefined) return held;
        }
        return answer;
      },
    });
    const reports: Array<readonly [number, boolean]> = [];
    zoom.subscribe({
      pageScale: (pageScaleFactor, ended) =>
        reports.push([pageScaleFactor, ended]),
      tapSettled: () => undefined,
    });
    const moveAt = (xs: readonly [number, number], y: number) =>
      zoom.afterTouchDispatched(
        {
          type: "touchMove",
          touchPoints: xs.map((x, index) => ({ id: index + 1, x, y })),
        },
        { ...ON_EMBED, previousContactCount: 2 },
        1.01,
        0.4,
        1,
        false,
      );
    return {
      land: () => step(zoom, ON_EMBED, "touchStart", [150, 250], [0, 2], 1),
      lift: () => step(zoom, ON_EMBED, "touchEnd", [], [2, 0], 1.005),
      holdQuestion: () => {
        const asked = Promise.withResolvers<void>();
        const answered = Promise.withResolvers<PinchPolicyAnswer | null>();
        heldQuestions.push(async () => {
          asked.resolve();
          return { result: { value: await answered.promise } };
        });
        return { asked: asked.promise, answer: answered.resolve };
      },
      holdLiftQuestion: () => {
        const answered = Promise.withResolvers<void>();
        heldLiftQuestions.push(answered.promise);
        return answered;
      },
      commands,
      zoom,
      reports,
      page,
      catchUp: (type) => zoom.catchUpBefore(type, () => undefined),
      move: (xs) => moveAt(xs, 400),
      moveAt,
      takes: () => {
        page.isFree = true;
        reportEmbed();
      },
      keeps: () => {
        page.isKept = true;
        reportEmbed();
      },
      report: reportEmbed,
    };
  }

  /**
   * A pinch on an embedded page that is busy: two fingers 100 apart have
   * landed, and the page has not said yet whose they are.
   */
  async function busyPinch(now: () => number): Promise<BusyPinch> {
    const tab = busyPage(now);
    await tab.land();
    return tab;
  }

  /** Lets all that an answer sets off run. */
  const settled = () => new Promise((resolve) => setImmediate(resolve));

  const SPREAD = [100, 300] as const;
  const at = () => 1000;

  it("zooms at the lift to the last move's scale when the page leaves the pinch after it was answered, and tells the phone as an ordinary step does", async () => {
    const pinch = async (isLate: boolean) => {
      const tab = await busyPinch(at);
      if (!isLate) tab.page.isFree = true;
      const moved = await tab.move(SPREAD);
      if (isLate) tab.takes();
      await settled();
      const scalesByLift = appliedScales(tab.commands);
      const caughtUp = await tab.catchUp("touchEnd");
      await step(tab.zoom, ON_EMBED, "touchEnd", [], [2, 0], 1.05);
      tab.zoom.dispose();
      return { tab, moved, caughtUp, scalesByLift };
    };
    const ordinary = await pinch(false);

    const late = await pinch(true);

    expect(late.scalesByLift).toEqual([]);
    expect(appliedScales(late.tab.commands)).toEqual([2]);
    expect(ordinary.moved).toEqual({ pageScaleFactor: 2 });
    expect(late.caughtUp).toEqual(ordinary.moved);
    expect(cancelSessions(late.tab.commands)).toEqual([SESSION]);
    expect(late.tab.reports).toEqual(ordinary.tab.reports);
    expect(late.tab.reports.map(([, ended]) => ended)).toEqual([false, true]);
  });

  it.each([
    {
      after: "a second finger that followed the first",
      xs: [150, 250],
      scales: [],
    },
    {
      after: "a second finger that went the other way",
      xs: [75, 325],
      scales: [2.5],
    },
  ] as const)(
    "leaves an undone move to the next one, whose places were measured before the page's word: $after",
    async ({ xs, scales }) => {
      const tab = await busyPinch(at);
      await tab.move(SPREAD);
      tab.takes();

      await expect(tab.catchUp("touchMove")).resolves.toEqual({});
      await tab.move(xs);
      await tab.catchUp("touchEnd");

      expect(appliedScales(tab.commands)).toEqual(scales);
      tab.zoom.dispose();
    },
  );

  it.each([
    {
      when: "the fingers went only 16 px apart",
      run: async (tab: BusyPinch) => {
        await tab.move([142, 258]);
        tab.takes();
      },
    },
    {
      when: "the page had kept the fingers by the move",
      run: async (tab: BusyPinch) => {
        tab.page.isKept = true;
        await tab.move(SPREAD);
        tab.takes();
      },
    },
    {
      when: "the page kept the fingers after the move",
      run: async (tab: BusyPinch) => {
        await tab.move(SPREAD);
        tab.keeps();
      },
    },
    {
      when: "a later move, sent with the undone one, has the fingers back",
      run: async (tab: BusyPinch) => {
        await Promise.all([tab.move(SPREAD), tab.move([145, 255])]);
        tab.takes();
      },
    },
  ])("zooms nothing at the lift when $when", async ({ run }) => {
    const tab = await busyPinch(at);

    await run(tab);

    await expect(tab.catchUp("touchEnd")).resolves.toEqual({});
    expect(appliedScales(tab.commands)).toEqual([]);
    tab.zoom.dispose();
  });

  it("zooms nothing for a lift that was given back", async () => {
    const tab = await busyPinch(at);
    await tab.move(SPREAD);
    tab.takes();

    const caughtUp = tab.zoom.catchUpBefore("touchEnd", () => {
      throw new Error("given back");
    });

    await expect(caughtUp).resolves.toEqual({});
    expect(appliedScales(tab.commands)).toEqual([]);
    tab.zoom.dispose();
  });

  it("lets a waiting lift go at once and zooms nothing when the gesture is cleared before the page's word", async () => {
    vi.useFakeTimers();
    const tab = await busyPinch(() => Date.now());
    await tab.move(SPREAD);
    const waiting = tab.catchUp("touchEnd");

    tab.zoom.navigationStarted();

    // The 50 ms never pass.
    await expect(waiting).resolves.toEqual({});
    tab.takes();
    await tab.catchUp("touchEnd");
    expect(appliedScales(tab.commands)).toEqual([]);
    tab.zoom.dispose();
  });

  it("doesn't zoom the next pinch for a move left undone in one that was cleared", async () => {
    const tab = await busyPinch(at);
    await tab.move(SPREAD);

    tab.zoom.navigationStarted();
    await tab.land();
    tab.takes();
    await tab.catchUp("touchEnd");

    expect(appliedScales(tab.commands)).toEqual([]);
    tab.zoom.dispose();
  });

  it("zooms late only once, to the newest of the moves", async () => {
    const tab = await busyPinch(at);
    await tab.move(SPREAD);
    await tab.move([75, 325]);
    tab.takes();
    tab.report();

    await tab.catchUp("touchEnd");
    await tab.catchUp("touchEnd");

    expect(appliedScales(tab.commands)).toEqual([2.5]);
    tab.zoom.dispose();
  });

  it("keeps the zoom at the lift when the page's word comes between the answers to moves sent together", async () => {
    const tab = await busyPinch(at);
    // Both are past this before the first is answered.
    await tab.catchUp("touchMove");
    await tab.catchUp("touchMove");
    await tab.move(SPREAD);
    tab.takes();
    await tab.move([75, 325]);

    await expect(tab.catchUp("touchEnd")).resolves.toEqual({});

    expect(appliedScales(tab.commands)).toEqual([2.5]);
    tab.zoom.dispose();
  });

  it("holds up no lift while no move is left undone", async () => {
    vi.useFakeTimers();
    const tab = await busyPinch(() => Date.now());

    // No time passes.
    await expect(tab.catchUp("touchEnd")).resolves.toEqual({});
    tab.zoom.dispose();
  });

  it("holds up no later move for a move that is left undone, and forgets it", async () => {
    vi.useFakeTimers();
    const tab = await busyPinch(() => Date.now());
    await tab.move(SPREAD);

    // No time passes.
    await tab.catchUp("touchMove");

    tab.takes();
    await tab.catchUp("touchEnd");
    expect(appliedScales(tab.commands)).toEqual([]);
    tab.zoom.dispose();
  });

  it.each([
    {
      until: "the page leaves the pinch",
      end: (tab: BusyPinch) => {
        tab.takes();
        return Promise.resolve();
      },
      scales: [2],
    },
    {
      until: "the page keeps the fingers",
      end: (tab: BusyPinch) => {
        tab.keeps();
        return Promise.resolve();
      },
      scales: [],
    },
    {
      until: "50 ms after the page answered the first move",
      end: async () => {
        await vi.advanceTimersByTimeAsync(1);
      },
      scales: [],
    },
  ])("holds a lift up until $until", async ({ end, scales }) => {
    vi.useFakeTimers();
    const tab = await busyPinch(() => Date.now());
    await tab.move([120, 280]);
    await vi.advanceTimersByTimeAsync(30);
    await tab.move(SPREAD);
    let isDone = false;
    const waiting = tab.catchUp("touchEnd").then(() => {
      isDone = true;
    });
    await vi.advanceTimersByTimeAsync(19);
    expect(isDone).toBe(false);

    await end(tab);
    await vi.advanceTimersByTimeAsync(0);

    expect(isDone).toBe(true);
    await waiting;
    // The page's word after that comes too late.
    tab.takes();
    await tab.catchUp("touchEnd");
    expect(appliedScales(tab.commands)).toEqual(scales);
    tab.zoom.dispose();
  });

  /** A lift that waits for a page whose answer to its question is out. */
  async function waitingLift() {
    vi.useFakeTimers();
    const tab = await busyPinch(() => Date.now());
    const { resolve: answer, promise: answered } = tab.holdLiftQuestion();
    await tab.move(SPREAD);
    const lift = { isDone: false };
    const waiting = tab.catchUp("touchEnd").then(() => {
      lift.isDone = true;
    });
    return { tab, answer, answered, lift, waiting };
  }

  it("zooms when the page leaves the pinch while its answer to the lift's question is still out after 50 ms", async () => {
    const { tab, lift, waiting } = await waitingLift();
    await vi.advanceTimersByTimeAsync(80);
    expect(lift.isDone).toBe(false);

    tab.takes();
    await vi.advanceTimersByTimeAsync(0);

    expect(lift.isDone).toBe(true);
    await waiting;
    expect(appliedScales(tab.commands)).toEqual([2]);
    tab.zoom.dispose();
  });

  it("lets a lift go 16 ms after a late answer when the page says nothing", async () => {
    const { tab, answer, lift, waiting } = await waitingLift();
    await vi.advanceTimersByTimeAsync(80);

    answer();
    await vi.advanceTimersByTimeAsync(15);
    expect(lift.isDone).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(lift.isDone).toBe(true);
    await waiting;
    tab.takes();
    await tab.catchUp("touchEnd");
    expect(appliedScales(tab.commands)).toEqual([]);
    tab.zoom.dispose();
  });

  it("lets a lift go after 500 ms when the page never answers", async () => {
    const { tab, lift, waiting } = await waitingLift();

    await vi.advanceTimersByTimeAsync(499);
    expect(lift.isDone).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(lift.isDone).toBe(true);
    await waiting;
    expect(appliedScales(tab.commands)).toEqual([]);
    tab.zoom.dispose();
  });

  it("lets a lift go at the page's answer when a newer move has replaced the step", async () => {
    const { tab, answer, lift, waiting } = await waitingLift();
    await tab.move([75, 325]);
    await vi.advanceTimersByTimeAsync(80);
    expect(lift.isDone).toBe(false);

    answer();
    await vi.advanceTimersByTimeAsync(0);

    expect(lift.isDone).toBe(true);
    await waiting;
    expect(appliedScales(tab.commands)).toEqual([]);
    tab.zoom.dispose();
  });

  it("asks the lift's question of the embedded page, not of the tab's", async () => {
    const { tab, answer, waiting } = await waitingLift();

    expect(
      tab.commands
        .filter(({ params }) => params["expression"] === "0")
        .map(({ method, sessionId }) => ({ method, sessionId })),
    ).toEqual([{ method: "Runtime.evaluate", sessionId: SESSION }]);

    answer();
    await vi.advanceTimersByTimeAsync(50);
    await waiting;
    tab.zoom.dispose();
  });

  it("lets a lift go at once when the gesture is cleared while its question is out, and a late answer changes nothing", async () => {
    const { tab, answer, answered, lift, waiting } = await waitingLift();
    // Stay in this turn so unrelated real callbacks cannot add fake timers.
    vi.advanceTimersByTime(5);
    expect(lift.isDone).toBe(false);
    expect(vi.getTimerCount()).toBe(1);

    tab.zoom.navigationStarted();
    await waiting;
    expect(lift.isDone).toBe(true);
    const sent = tab.commands.length;
    answer();
    await answered;
    expect(vi.getTimerCount()).toBe(0);
    expect(tab.commands).toHaveLength(sent);
    expect(appliedScales(tab.commands)).toEqual([]);
    tab.zoom.dispose();
  });

  it("asks nothing and lets a lift go 50 ms after the first move's answer when the fingers went further than their distance changed", async () => {
    vi.useFakeTimers();
    const tab = await busyPinch(() => Date.now());
    tab.holdLiftQuestion();
    // In the window, the middle goes 100 up and the distance grows by 20.
    await tab.moveAt([125, 275], 150);
    let isDone = false;
    const waiting = tab.catchUp("touchEnd").then(() => {
      isDone = true;
    });

    await vi.advanceTimersByTimeAsync(49);
    expect(isDone).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(isDone).toBe(true);
    await waiting;
    expect(
      tab.commands.filter(({ params }) => params["expression"] === "0"),
    ).toEqual([]);
    tab.takes();
    await tab.catchUp("touchEnd");
    expect(appliedScales(tab.commands)).toEqual([]);
    tab.zoom.dispose();
  });

  it("starts a fresh gesture with the landing after a lift that waited", async () => {
    const { tab, waiting } = await waitingLift();
    await vi.advanceTimersByTimeAsync(500);
    await waiting;
    await tab.lift();

    await expect(tab.land()).resolves.toMatchObject({
      suppressRawTouch: false,
    });
    await tab.move(SPREAD);
    tab.takes();
    await tab.catchUp("touchEnd");

    expect(appliedScales(tab.commands)).toEqual([2]);
    tab.zoom.dispose();
  });

  it("lets a waiting lift go and ends the pinch for good when the tab's own page refuses after a move", async () => {
    vi.useFakeTimers();
    const tab = busyPage(() => Date.now());
    const question = tab.holdQuestion();
    await tab.land();
    await question.asked;
    await tab.move(SPREAD);
    const waiting = tab.catchUp("touchEnd");

    question.answer(REFUSES);

    // The 50 ms never pass.
    await expect(waiting).resolves.toEqual({});
    await tab.move([75, 325]);
    tab.takes();
    await tab.catchUp("touchEnd");
    await tab.move([50, 350]);
    expect(appliedScales(tab.commands)).toEqual([]);
    tab.zoom.dispose();
  });

  it("keeps the next pinch when the tab's own page refuses an earlier one late", async () => {
    const tab = busyPage(at);
    const question = tab.holdQuestion();
    await tab.land();
    await question.asked;
    await tab.lift();
    await tab.land();
    await tab.move(SPREAD);

    question.answer(REFUSES);
    await settled();
    tab.takes();
    await tab.catchUp("touchEnd");

    expect(appliedScales(tab.commands)).toEqual([2]);
    tab.zoom.dispose();
  });

  it("still zooms late when the tab's own page has no answer", async () => {
    const tab = busyPage(at);
    const question = tab.holdQuestion();
    await tab.land();
    await question.asked;
    await tab.move(SPREAD);

    question.answer(null);
    await settled();
    tab.takes();
    await tab.catchUp("touchEnd");

    expect(appliedScales(tab.commands)).toEqual([2]);
    tab.zoom.dispose();
  });
});

describe("one finger dragging a zoomed page a phone holds", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A page zoomed to 2 that the window draws `windowScale` large. */
  async function zoomedTab(refusesTheMove: boolean, windowScale: number) {
    const harness = createHarness();
    const debug = harness.webContents.debugger;
    Object.defineProperty(harness.webContents, "mainFrame", {
      value: {
        processId: 1,
        isDestroyed: () => false,
        framesInSubtree: [{ processId: 1, isDestroyed: () => false }],
      },
    });
    let scrolled = 0;
    debug.onSendCommand = (command) => {
      if (command.params["type"] === "mouseWheel")
        scrolled += Number(command.params["deltaY"] ?? 0);
      if (command.method === "Page.getLayoutMetrics")
        debug.responses.set(command.method, {
          cssVisualViewport: {
            pageX: 0,
            pageY: scrolled,
            offsetX: 0,
            offsetY: 0,
            scale: 2,
            clientWidth: 200,
            clientHeight: 300,
          },
          cssLayoutViewport: { clientWidth: 400, clientHeight: 600 },
          cssContentSize: { width: 400, height: 4000 },
        });
    };
    debug.responses.set("DOM.getNodeForLocation", {
      frameId: "root",
      backendNodeId: 1,
    });
    debug.responses.set("Page.createIsolatedWorld", { executionContextId: 3 });
    debug.responses.set("Runtime.evaluate:moveHeard.then", {
      result: { value: refusesTheMove },
    });
    debug.responses.set("DOM.resolveNode", { object: { objectId: "under" } });
    debug.responses.set("Runtime.callFunctionOn", plainJudgement("top"));
    const lease = harness.session.acquire();
    await lease.ready();
    await harness.session.setTouchEmulation(true);
    debug.commands.length = 0;
    let seconds = 1;
    /** A finger at `y` of the phone's tile, 16 ms after the last step. */
    const step = async (
      type: "touchStart" | "touchMove" | "touchEnd",
      y: number,
    ): Promise<void> => {
      seconds += 0.016;
      await dispatchTouch(
        harness.session,
        type,
        type === "touchEnd" ? [] : [{ id: 1, x: 50, y: y / 2 }],
        seconds,
        windowScale,
      );
    };
    const sent = () =>
      debug.commands
        .filter((command) => command.method === "Input.dispatchTouchEvent")
        .map((command) => command.params);
    const wheels = () =>
      debug.commands.filter(
        (command) => command.params["type"] === "mouseWheel",
      );
    return { harness, debug, step, sent, wheels };
  }

  it("puts the script that hears its fingers in again after a lost connection that no renewal brought back", async () => {
    const tab = await zoomedTab(false, 0.5);
    const added = () =>
      tab.debug.commands.filter(
        ({ method, params }) =>
          method === "Page.addScriptToEvaluateOnNewDocument" &&
          params["worldName"] === "traycerDesktopZoomedDrag",
      ).length;
    await tab.step("touchStart", 300);
    await tab.step("touchEnd", 300);
    expect(added()).toBe(1);

    tab.debug.emitDetach("external detach");
    await tab.harness.session.acquire().ready();
    await tab.harness.session.setTouchEmulation(true);
    await tab.step("touchStart", 300);

    expect(added()).toBe(2);
  });

  it.each([{ zoom: 0.8 }, { zoom: 1.25 }])(
    "sends the page just past Chromium's slop as the window draws it, at window zoom $zoom",
    async ({ zoom }) => {
      const tab = await zoomedTab(false, 0.5);
      vi.spyOn(tab.harness.webContents, "getZoomFactor").mockReturnValue(zoom);
      await tab.harness.session.setViewportDensityOverride({
        width: 390,
        height: 844,
        deviceScaleFactor: 2.5,
        scale: 1.5,
        boxScale: 1.5,
      });
      await tab.step("touchStart", 300);

      await tab.step("touchMove", 260);

      // The page is zoomed to 2, and a point is sent by the density over the zoom.
      const [landing, ahead] = tab.sent().map(firstY);
      const tilePx = ((Number(landing) - Number(ahead)) * 2) / (1.5 / zoom);
      // The window draws a px of the tile 0.5 * 1.5 large, whatever its zoom:
      // 15 px of the window, and 2 of the tile.
      expect(tilePx * 0.5 * 1.5).toBeCloseTo(15 + 2 * 0.5 * 1.5);
    },
  );

  it.each([
    {
      page: "zoomed to 2, drawn at half size",
      pageZoom: 2,
      windowScale: 0.5,
      sent: ["touchStart", "touchMove", "touchCancel"],
    },
    {
      page: "zoomed to 0.8, drawn at full size",
      pageZoom: 0.8,
      windowScale: 1,
      sent: ["touchStart", "touchMove"],
    },
  ])(
    "judges a drag by the window's scale alone on a page $page without a density",
    async ({ pageZoom, windowScale, sent }) => {
      const tab = await zoomedTab(false, windowScale);
      vi.spyOn(tab.harness.webContents, "getZoomFactor").mockReturnValue(
        pageZoom,
      );
      await tab.step("touchStart", 300);

      await tab.step("touchMove", 260);

      expect(tab.sent().map((params) => params["type"])).toEqual(sent);
    },
  );

  it("moves the page with wheels after one far move and a cancel, and sends no lift", async () => {
    const tab = await zoomedTab(false, 0.5);
    await tab.step("touchStart", 300);
    await tab.step("touchMove", 290);
    await tab.step("touchMove", 280);
    await tab.step("touchMove", 260);
    await tab.step("touchEnd", 260);

    expect(tab.sent()).toMatchObject([
      { type: "touchStart" },
      { type: "touchMove", touchPoints: [{ y: 145 }] },
      { type: "touchMove", touchPoints: [{ y: 134 }] },
      { type: "touchCancel", touchPoints: [] },
    ]);
    expect(tab.wheels()[0]?.params).toMatchObject({
      x: 416,
      y: 616,
      deltaY: 3,
    });
  });

  it.each([
    {
      cause: "a wheel turn",
      ends: true,
      act: (session: BrowserDebugSession) =>
        session.dispatch(ROOT_TARGET, {
          kind: "cdpDispatchMouseEvent",
          type: "mouseWheel",
          x: 1,
          y: 1,
          button: null,
          clickCount: null,
          deltaX: 0,
          deltaY: 1,
        }),
    },
    {
      cause: "a click",
      ends: true,
      act: (session: BrowserDebugSession) =>
        session.dispatch(ROOT_TARGET, {
          kind: "cdpDispatchMouseEvent",
          type: "mousePressed",
          x: 1,
          y: 1,
          button: "left",
          clickCount: 1,
          deltaX: null,
          deltaY: null,
        }),
    },
    {
      cause: "the mouse only moving",
      ends: false,
      act: (session: BrowserDebugSession) =>
        session.dispatch(ROOT_TARGET, {
          kind: "cdpDispatchMouseEvent",
          type: "mouseMoved",
          x: 1,
          y: 1,
          button: null,
          clickCount: null,
          deltaX: null,
          deltaY: null,
        }),
    },
    {
      cause: "a new page size",
      ends: true,
      act: (session: BrowserDebugSession) =>
        session.dispatch(ROOT_TARGET, {
          kind: "cdpSetDeviceMetricsOverride",
          width: 390,
          height: 844,
          deviceScaleFactor: 3,
          mobile: true,
        }),
    },
    {
      cause: "a new density override",
      ends: true,
      act: (session: BrowserDebugSession) =>
        session.setViewportDensityOverride(null),
    },
    {
      cause: "a hand-back",
      ends: true,
      // Held before it turns touch off, which would end a glide by itself.
      act: async (session: BrowserDebugSession, debug: FakeDebugger) => {
        debug.deferResponse("Emulation.setPageScaleFactor", undefined);
        void session.resetTouchViewport();
        await debug.until(() =>
          debug.commands.some(
            (command) => command.method === "Emulation.setPageScaleFactor",
          ),
        );
      },
    },
    {
      cause: "a new page",
      ends: true,
      act: (session: BrowserDebugSession) =>
        Promise.resolve(session.notifyTouchNavigationStarted()),
    },
  ])("glides after the lift, and $cause: ends it $ends", async (row) => {
    vi.useFakeTimers();
    const tab = await zoomedTab(false, 0.5);
    await tab.step("touchStart", 300);
    for (const y of [284, 268, 252, 236, 220]) await tab.step("touchMove", y);
    await tab.step("touchEnd", 220);
    await vi.advanceTimersByTimeAsync(50);

    await row.act(tab.harness.session, tab.debug);
    const before = tab.wheels().length;
    await vi.advanceTimersByTimeAsync(200);

    expect(tab.wheels().length === before).toBe(row.ends);
  });

  it("still lifts the finger when the place owed to the page is refused, and takes the next tap as a first finger", async () => {
    const tab = await zoomedTab(true, 0.5);
    const key = "Input.dispatchTouchEvent:root";
    let refused = 0;
    const answer = tab.debug.onSendCommand;
    tab.debug.onSendCommand = (command) => {
      answer?.(command);
      const [point] = Array.isArray(command.params["touchPoints"])
        ? command.params["touchPoints"]
        : [];
      // The finger's own place, 275 on the tile.
      if (isRecord(point) && point["y"] === 137.5) {
        refused += 1;
        tab.debug.failures.set(key, new Error("Invalid parameters"));
      } else tab.debug.failures.delete(key);
    };
    await tab.step("touchStart", 300);
    await tab.step("touchMove", 280);
    await tab.step("touchMove", 275);

    await tab.step("touchEnd", 275);

    expect(refused).toBe(1);
    expect(tab.sent().at(-1)).toMatchObject({ type: "touchEnd" });

    tab.debug.commands.length = 0;
    await tab.step("touchStart", 300);
    await tab.step("touchEnd", 300);
    expect(tab.sent().map((params) => params["type"])).toEqual([
      "touchStart",
      "touchEnd",
    ]);
    expect(
      tab.debug.commands.filter(
        (command) => command.method === "DOM.getNodeForLocation",
      ),
    ).not.toEqual([]);
  });
});

/** Where a sent touch step put its first finger down the page. */
function firstY(params: Record<string, unknown>): number {
  const points = params["touchPoints"];
  const [point] = Array.isArray(points) ? points : [];
  return isRecord(point) ? Number(point["y"]) : Number.NaN;
}

describe("DesktopTouchZoom.tabPinch", () => {
  interface PinchPolicyValue {
    readonly allowed: boolean;
    readonly isKept: boolean;
    readonly minScale: number;
    readonly maxScale: number;
  }

  const OOPIF_PLAN: DesktopTouchPlan = {
    ...SECOND_FINGER_PLAN,
    recipient: {
      kind: "oopif",
      session: { sessionId: "oopif-1", isLive: () => true },
    },
    sessionId: "oopif-1",
    localPoints: [
      { id: 1, x: 150, y: 400 },
      { id: 2, x: 250, y: 400 },
    ],
    rootFrameId: "oopif-1",
  };

  const MOVE_PLAN: DesktopTouchPlan = {
    ...OOPIF_PLAN,
    previousContactCount: 2,
    viewport: null,
  };

  const SPREAD_MOVE: DesktopTouchInput = {
    type: "touchMove",
    touchPoints: [
      { id: 1, x: 100, y: 400 },
      { id: 2, x: 300, y: 400 },
    ],
  };

  const flushPolicy = () =>
    new Promise<void>((resolve) => setImmediate(resolve));

  function makePolicyZoom(policy: PinchPolicyValue): {
    readonly zoom: DesktopTouchZoom;
    readonly setTouchApplied: (applied: boolean) => void;
  } {
    const { port } = makeZoomPort();
    let touchApplied = true;
    const zoom = new DesktopTouchZoom({
      ...port,
      isTouchApplied: () => touchApplied,
      sendCommand: async (method, params, sessionId) => {
        if (
          method === "Runtime.evaluate" &&
          String(params["expression"]).includes("?.pinchPolicy(")
        ) {
          return { result: { value: policy } };
        }
        return port.sendCommand(method, params, sessionId);
      },
    });
    return {
      zoom,
      setTouchApplied: (applied) => {
        touchApplied = applied;
      },
    };
  }

  it("waits before two fingers are measured, when they are too near, on other steps, and after a lift", async () => {
    const { zoom } = makePolicyZoom({
      allowed: true,
      isKept: false,
      minScale: 1,
      maxScale: 5,
    });

    expect(zoom.tabPinch(SPREAD_MOVE, MOVE_PLAN, 1)).toBe("waits");

    await zoom.afterTouchDispatched(
      { type: "touchStart", touchPoints: [{ id: 1, x: 150, y: 400 }] },
      { ...OOPIF_PLAN, previousContactCount: 0, nextContactCount: 1 },
      1,
      1,
      1,
      false,
    );
    expect(zoom.tabPinch(SPREAD_MOVE, MOVE_PLAN, 1)).toBe("waits");

    // Span 10 is below the 12 DIP threshold.
    await zoom.afterTouchDispatched(
      {
        type: "touchStart",
        touchPoints: [
          { id: 1, x: 195, y: 400 },
          { id: 2, x: 205, y: 400 },
        ],
      },
      OOPIF_PLAN,
      1.01,
      1,
      1,
      false,
    );
    expect(zoom.tabPinch(SPREAD_MOVE, MOVE_PLAN, 1)).toBe("waits");

    await pinchDown(zoom, RESTING_VIEWPORT);
    expect(zoom.tabPinch(SPREAD_MOVE, MOVE_PLAN, 1)).toBe("takes");
    expect(
      zoom.tabPinch({ ...SPREAD_MOVE, type: "touchStart" }, OOPIF_PLAN, 1),
    ).toBe("waits");
    expect(
      zoom.tabPinch(
        { ...SPREAD_MOVE, type: "touchEnd" },
        { ...MOVE_PLAN, nextContactCount: 0 },
        1,
      ),
    ).toBe("waits");
    expect(
      zoom.tabPinch(
        { type: "touchMove", touchPoints: [{ id: 1, x: 100, y: 400 }] },
        MOVE_PLAN,
        1,
      ),
    ).toBe("waits");
    expect(
      zoom.tabPinch(
        {
          type: "touchMove",
          touchPoints: [
            { id: 1, x: 100, y: 400 },
            { id: 2, x: 300, y: 400 },
            { id: 3, x: 350, y: 400 },
          ],
        },
        { ...MOVE_PLAN, nextContactCount: 3 },
        1,
      ),
    ).toBe("waits");

    await zoom.afterTouchDispatched(
      { type: "touchEnd", touchPoints: [{ id: 2, x: 250, y: 400 }] },
      { ...MOVE_PLAN, nextContactCount: 1 },
      1.02,
      1,
      1,
      false,
    );
    expect(zoom.tabPinch(SPREAD_MOVE, MOVE_PLAN, 1)).toBe("waits");

    await pinchDown(zoom, RESTING_VIEWPORT);
    expect(zoom.tabPinch(SPREAD_MOVE, MOVE_PLAN, 1)).toBe("takes");
    await zoom.afterTouchDispatched(
      { type: "touchEnd", touchPoints: [] },
      { ...MOVE_PLAN, nextContactCount: 0 },
      1.03,
      1,
      1,
      false,
    );
    expect(zoom.tabPinch(SPREAD_MOVE, MOVE_PLAN, 1)).toBe("waits");
  });

  it("stores minScale from an embedded page's touchStart policy, waiting below 0.005 and taking at or above it, or past the limit", async () => {
    const { zoom } = makePolicyZoom({
      allowed: true,
      isKept: false,
      minScale: 1,
      maxScale: 3,
    });
    await zoom.beforeTouchDispatch(
      {
        type: "touchStart",
        touchPoints: [
          { id: 1, x: 150, y: 400 },
          { id: 2, x: 250, y: 400 },
        ],
      },
      OOPIF_PLAN,
    );
    await zoom.afterTouchDispatched(
      {
        type: "touchStart",
        touchPoints: [
          { id: 1, x: 150, y: 400 },
          { id: 2, x: 250, y: 400 },
        ],
      },
      OOPIF_PLAN,
      1,
      1,
      1,
      false,
    );
    await flushPolicy();

    // Closing asks for 0.6, past minScale 1.
    expect(
      zoom.tabPinch(
        {
          type: "touchMove",
          touchPoints: [
            { id: 1, x: 170, y: 400 },
            { id: 2, x: 230, y: 400 },
          ],
        },
        MOVE_PLAN,
        1,
      ),
    ).toBe("takes");
    // Same span asks for 1.
    expect(
      zoom.tabPinch(
        {
          type: "touchMove",
          touchPoints: [
            { id: 1, x: 150, y: 400 },
            { id: 2, x: 250, y: 400 },
          ],
        },
        MOVE_PLAN,
        1,
      ),
    ).toBe("waits");
    // Span 100.4 asks for 1.004, under the 0.005 step.
    expect(
      zoom.tabPinch(
        {
          type: "touchMove",
          touchPoints: [
            { id: 1, x: 149.8, y: 400 },
            { id: 2, x: 250.2, y: 400 },
          ],
        },
        MOVE_PLAN,
        1,
      ),
    ).toBe("waits");
    // Span 100.6 asks for 1.006, over the 0.005 step.
    expect(
      zoom.tabPinch(
        {
          type: "touchMove",
          touchPoints: [
            { id: 1, x: 149.7, y: 400 },
            { id: 2, x: 250.3, y: 400 },
          ],
        },
        MOVE_PLAN,
        1,
      ),
    ).toBe("takes");
  });

  it("stores maxScale from an embedded page's touchStart policy, waiting at maxScale and taking past it or when closing", async () => {
    const { zoom } = makePolicyZoom({
      allowed: true,
      isKept: false,
      minScale: 1,
      maxScale: 2,
    });
    const zoomedViewport: DesktopTouchViewportMetrics = {
      ...RESTING_VIEWPORT,
      scale: 2,
      clientWidth: 195,
      clientHeight: 422,
    };
    const startPlan: DesktopTouchPlan = {
      ...OOPIF_PLAN,
      pageScale: 2,
      viewport: zoomedViewport,
    };
    const movePlan: DesktopTouchPlan = { ...MOVE_PLAN, pageScale: 2 };
    const downPoints = [
      { id: 1, x: 75, y: 400 },
      { id: 2, x: 125, y: 400 },
    ];
    await zoom.beforeTouchDispatch(
      { type: "touchStart", touchPoints: downPoints },
      startPlan,
    );
    await zoom.afterTouchDispatched(
      { type: "touchStart", touchPoints: downPoints },
      startPlan,
      1,
      1,
      1,
      false,
    );
    await flushPolicy();

    // Spreading asks for 4, past maxScale 2.
    expect(
      zoom.tabPinch(
        {
          type: "touchMove",
          touchPoints: [
            { id: 1, x: 50, y: 400 },
            { id: 2, x: 150, y: 400 },
          ],
        },
        movePlan,
        1,
      ),
    ).toBe("takes");
    // Unchanged visual-viewport span at pageScale 2 stays at scale 2.
    expect(
      zoom.tabPinch(
        { type: "touchMove", touchPoints: downPoints },
        movePlan,
        1,
      ),
    ).toBe("waits");
    // Closing within [1, 2] asks for 1.2.
    expect(
      zoom.tabPinch(
        {
          type: "touchMove",
          touchPoints: [
            { id: 1, x: 85, y: 400 },
            { id: 2, x: 115, y: 400 },
          ],
        },
        movePlan,
        1,
      ),
    ).toBe("takes");
  });

  it("leaves when the policy refuses, when the plan is plain, or when touch is off", async () => {
    const refused = makePolicyZoom({
      allowed: false,
      isKept: false,
      minScale: 1,
      maxScale: 1,
    });
    const downPoints = [
      { id: 1, x: 150, y: 400 },
      { id: 2, x: 250, y: 400 },
    ];
    await refused.zoom.beforeTouchDispatch(
      { type: "touchStart", touchPoints: downPoints },
      OOPIF_PLAN,
    );
    await refused.zoom.afterTouchDispatched(
      { type: "touchStart", touchPoints: downPoints },
      OOPIF_PLAN,
      1,
      1,
      1,
      false,
    );
    await flushPolicy();
    expect(refused.zoom.tabPinch(SPREAD_MOVE, MOVE_PLAN, 1)).toBe("leaves");

    const allowed = makePolicyZoom({
      allowed: true,
      isKept: false,
      minScale: 1,
      maxScale: 5,
    });
    await pinchDown(allowed.zoom, RESTING_VIEWPORT);
    expect(allowed.zoom.tabPinch(SPREAD_MOVE, MOVE_PLAN, 1)).toBe("takes");
    expect(
      allowed.zoom.tabPinch(SPREAD_MOVE, { ...MOVE_PLAN, isPlain: true }, 1),
    ).toBe("leaves");

    allowed.setTouchApplied(false);
    expect(allowed.zoom.tabPinch(SPREAD_MOVE, MOVE_PLAN, 1)).toBe("leaves");
  });

  it("waits on a paired drifting swipe without advancing FingerPair state, then takes when fingers spread", async () => {
    const { zoom } = makePolicyZoom({
      allowed: true,
      isKept: false,
      minScale: 1,
      maxScale: 5,
    });
    const pairedStart: DesktopTouchPlan = { ...OOPIF_PLAN, isPaired: true };
    const pairedMove: DesktopTouchPlan = { ...MOVE_PLAN, isPaired: true };
    await zoom.afterTouchDispatched(
      {
        type: "touchStart",
        touchPoints: [
          { id: 1, x: 150, y: 400 },
          { id: 2, x: 250, y: 400 },
        ],
      },
      pairedStart,
      1,
      1,
      1,
      false,
    );

    // Parallel swipe with small drift: scale would change (103/100 = 1.03),
    // yet FingerPair says scroll so tabPinch must stay "waits".
    const driftStep: DesktopTouchInput = {
      type: "touchMove",
      touchPoints: [
        { id: 1, x: 148.5, y: 360 },
        { id: 2, x: 251.5, y: 360 },
      ],
    };
    expect(zoom.tabPinch(driftStep, pairedMove, 0.5)).toBe("waits");
    // Calling tabPinch twice must not mutate FingerPair state.
    expect(zoom.tabPinch(driftStep, pairedMove, 0.5)).toBe("waits");

    // Once the fingers spread apart cleanly, the tab takes them, but not
    // before its page has answered.
    const spreadStep: DesktopTouchInput = {
      type: "touchMove",
      touchPoints: [
        { id: 1, x: 130, y: 360 },
        { id: 2, x: 270, y: 360 },
      ],
    };
    expect(zoom.tabPinch(spreadStep, pairedMove, 0.5)).toBe("asks");
    await flushPolicy();
    expect(zoom.tabPinch(spreadStep, pairedMove, 0.5)).toBe("takes");
    zoom.dispose();
  });
});

describe("DesktopTouchZoom with paired two-finger steps", () => {
  const DRIFTING_SWIPE_TILE_STEPS: ReadonlyArray<
    readonly [
      { readonly x: number; readonly y: number },
      { readonly x: number; readonly y: number },
    ]
  > = Array.from({ length: 5 }, (_, index) => {
    const stepIndex = index + 1;
    const y = 400 - 40 * stepIndex;
    return [
      { x: 150 - 1.5 * stepIndex, y },
      { x: 250 + 1.5 * stepIndex, y },
    ] as const;
  });

  async function runPairStep(
    zoom: DesktopTouchZoom,
    plan: DesktopTouchPlan,
    type: "touchStart" | "touchMove" | "touchEnd",
    points: ReadonlyArray<{ readonly x: number; readonly y: number }>,
    counts: readonly [number, number],
    atSeconds: number,
  ) {
    const scale = plan.pageScale;
    const input: DesktopTouchInput = {
      type,
      touchPoints: points.map((pt, index) => ({
        id: index + 1,
        x: pt.x / scale,
        y: pt.y / scale,
      })),
    };
    const stepPlan: DesktopTouchPlan = {
      ...plan,
      previousContactCount: counts[0],
      nextContactCount: counts[1],
    };
    const { suppressRawTouch } = await zoom.beforeTouchDispatch(
      input,
      stepPlan,
    );
    const outcome = await zoom.afterTouchDispatched(
      input,
      stepPlan,
      atSeconds,
      1,
      1,
      false,
    );
    return { suppressRawTouch, outcome };
  }

  function cancelsSent(commands: readonly RecordedCommand[]): number {
    return commands.filter(
      ({ method, params }) =>
        method === "Input.dispatchTouchEvent" &&
        params["type"] === "touchCancel",
    ).length;
  }

  function scrollLayoutsSent(
    commands: readonly RecordedCommand[],
  ): ReadonlyArray<string> {
    return commands
      .filter(
        ({ method, params }) =>
          method === "Runtime.evaluate" &&
          String(params["expression"]).includes("?.scrollLayout("),
      )
      .map(({ params }) => String(params["expression"]));
  }

  async function runDriftingSwipe(isPaired: boolean, initialScale: number) {
    const { commands, port } = makeZoomPort();
    if (initialScale !== 1) {
      await port.sendCommand(
        "Emulation.setPageScaleFactor",
        { pageScaleFactor: initialScale },
        undefined,
      );
      commands.length = 0;
    }
    const viewport: DesktopTouchViewportMetrics = {
      ...RESTING_VIEWPORT,
      scale: initialScale,
      clientWidth: 390 / initialScale,
      clientHeight: 844 / initialScale,
    };
    const plan: DesktopTouchPlan = {
      ...SECOND_FINGER_PLAN,
      isPaired,
      pageScale: initialScale,
      viewport,
    };
    const zoom = new DesktopTouchZoom(port);
    await runPairStep(
      zoom,
      plan,
      "touchStart",
      [
        { x: 150, y: 400 },
        { x: 250, y: 400 },
      ],
      [1, 2],
      1,
    );
    const suppressed: boolean[] = [];
    const outcomes: DesktopTouchDispatchOutcome[] = [];
    for (let i = 0; i < DRIFTING_SWIPE_TILE_STEPS.length; i += 1) {
      const points = DRIFTING_SWIPE_TILE_STEPS[i];
      if (points === undefined) continue;
      const res = await runPairStep(
        zoom,
        plan,
        "touchMove",
        points,
        [2, 2],
        1.01 + i * 0.01,
      );
      suppressed.push(res.suppressRawTouch);
      outcomes.push(res.outcome);
    }
    zoom.dispose();
    return {
      cancels: cancelsSent(commands),
      scales: appliedScales(commands),
      suppressed,
      outcomes,
    };
  }

  it("leaves a swipe with 15 px of drift to Chromium without zooming when isPaired is true, while isPaired false takes over", async () => {
    const paired = await runDriftingSwipe(true, 1);
    const unpaired = await runDriftingSwipe(false, 1);

    expect(paired).toEqual({
      cancels: 0,
      scales: [],
      suppressed: [false, false, false, false, false],
      outcomes: [{}, {}, {}, {}, {}],
    });
    expect(unpaired.cancels).toBe(1);
    expect(unpaired.suppressed).toEqual([false, true, true, true, true]);
    expect(unpaired.scales).toHaveLength(5);
    expect(Number(unpaired.scales.at(-1))).toBeCloseTo(1.15, 5);
  });

  it("takes over a pinch at the first step that parts the fingers, as with isPaired false", async () => {
    const runPinch = async (isPaired: boolean) => {
      const { commands, port } = makeZoomPort();
      const plan: DesktopTouchPlan = { ...SECOND_FINGER_PLAN, isPaired };
      const zoom = new DesktopTouchZoom(port);
      await runPairStep(
        zoom,
        plan,
        "touchStart",
        [
          { x: 150, y: 400 },
          { x: 250, y: 400 },
        ],
        [1, 2],
        1,
      );
      const firstMove = await runPairStep(
        zoom,
        plan,
        "touchMove",
        [
          { x: 100, y: 400 },
          { x: 300, y: 400 },
        ],
        [2, 2],
        1.01,
      );
      const cancelsAtFirstMove = cancelsSent(commands);
      const secondMove = await runPairStep(
        zoom,
        plan,
        "touchMove",
        [
          { x: 75, y: 400 },
          { x: 325, y: 400 },
        ],
        [2, 2],
        1.02,
      );
      zoom.dispose();
      return {
        firstMove,
        cancelsAtFirstMove,
        secondMove,
        scales: appliedScales(commands),
      };
    };

    const paired = await runPinch(true);
    const unpaired = await runPinch(false);

    expect(paired).toEqual({
      firstMove: { suppressRawTouch: false, outcome: { pageScaleFactor: 2 } },
      cancelsAtFirstMove: 1,
      secondMove: {
        suppressRawTouch: true,
        outcome: { pageScaleFactor: 2.5 },
      },
      scales: [2, 2.5],
    });
    expect(paired).toEqual(unpaired);
  });

  async function swipeThenLatePinch(
    hasTabScrolled: boolean,
    planMovePageY: number,
    livePageY: number,
  ) {
    const { commands, port } = makeZoomPort();
    let viewportReads = 0;
    let readsBeforeCancel = 0;
    let currentScale = 1;
    const zoom = new DesktopTouchZoom({
      ...port,
      hasTabScrolled: () => hasTabScrolled,
      sendCommand: async (method, params, sessionId) => {
        if (method === "Emulation.setPageScaleFactor") {
          currentScale = Number(params["pageScaleFactor"]);
        }
        return port.sendCommand(method, params, sessionId);
      },
      readViewportMetrics: async () => {
        viewportReads += 1;
        if (cancelsSent(commands) === 0) readsBeforeCancel += 1;
        return {
          ...RESTING_VIEWPORT,
          pageY: livePageY,
          scale: currentScale,
          clientWidth: 390 / currentScale,
          clientHeight: 844 / currentScale,
          contentHeight: 2400,
        };
      },
    });
    const landingPlan: DesktopTouchPlan = {
      ...SECOND_FINGER_PLAN,
      isPaired: true,
      viewport: { ...RESTING_VIEWPORT, pageY: 0, contentHeight: 2400 },
    };
    const movePlan: DesktopTouchPlan = {
      ...SECOND_FINGER_PLAN,
      isPaired: true,
      viewport: {
        ...RESTING_VIEWPORT,
        pageY: planMovePageY,
        contentHeight: 2400,
      },
    };

    await runPairStep(
      zoom,
      landingPlan,
      "touchStart",
      [
        { x: 150, y: 400 },
        { x: 250, y: 400 },
      ],
      [1, 2],
      1,
    );
    for (const [index, y] of [350, 300, 250, 200].entries()) {
      await runPairStep(
        zoom,
        movePlan,
        "touchMove",
        [
          { x: 150, y },
          { x: 250, y },
        ],
        [2, 2],
        1.01 + index * 0.01,
      );
    }

    const lateStart = await runPairStep(
      zoom,
      movePlan,
      "touchMove",
      [
        { x: 137.5, y: 200 },
        { x: 262.5, y: 200 },
      ],
      [2, 2],
      1.06,
    );
    const readsAtLateStart = viewportReads;
    const zoomStep = await runPairStep(
      zoom,
      movePlan,
      "touchMove",
      [
        { x: 75, y: 200 },
        { x: 325, y: 200 },
      ],
      [2, 2],
      1.07,
    );
    zoom.dispose();
    return {
      lateStart,
      readsAtLateStart,
      readsBeforeCancel,
      viewportReads,
      zoomStep,
      scales: appliedScales(commands),
      scrollLayouts: scrollLayoutsSent(commands),
    };
  }

  it("reads the page's place again after a swipe that scrolled the tab and keeps the point now under the fingers", async () => {
    const result = await swipeThenLatePinch(true, 300, 500);

    // At landing (pageY 0, y 400) docY was 400; stale plan (pageY 300, y 200)
    // would give 500; live read (pageY 500, y 200) gives docY 700, so scale 2
    // scrolls layout to 700 - 200 / 2 = 600.
    expect(result.lateStart).toEqual({ suppressRawTouch: false, outcome: {} });
    expect(result.readsAtLateStart).toBe(1);
    expect(result.readsBeforeCancel).toBe(1);
    expect(result.viewportReads).toBe(2);
    expect(result.scales).toEqual([2]);
    expect(result.scrollLayouts).toEqual([
      "globalThis.traycerDesktopTouchZoom?.scrollLayout(0, 600) ?? false",
    ]);
  });

  it("reads nothing again when hasTabScrolled is false while still re-anchoring at the current fingers", async () => {
    const result = await swipeThenLatePinch(false, 0, 500);

    // Without a re-read, plan.viewport (pageY 0) is used; re-anchoring at
    // current fingers (y 200, span 125) sets docY = 200 and scale = 250 / 125 = 2,
    // scrolling layout to 200 - 200 / 2 = 100 rather than jumping back to landing 400.
    expect(result.lateStart).toEqual({ suppressRawTouch: false, outcome: {} });
    expect(result.readsAtLateStart).toBe(0);
    expect(result.readsBeforeCancel).toBe(0);
    expect(result.viewportReads).toBe(1);
    expect(result.scales).toEqual([2]);
    expect(result.scrollLayouts).toEqual([
      "globalThis.traycerDesktopTouchZoom?.scrollLayout(0, 100) ?? false",
    ]);
  });

  it("takes over as today when the page is already zoomed", async () => {
    const paired = await runDriftingSwipe(true, 2);
    const unpaired = await runDriftingSwipe(false, 2);

    expect(paired.cancels).toBe(1);
    expect(paired.suppressed).toEqual([false, true, true, true, true]);
    expect(paired.scales).toHaveLength(5);
    expect(Number(paired.scales.at(-1))).toBeCloseTo(2.3, 5);
    expect(paired).toEqual(unpaired);
  });

  const LANDING = [
    { x: 150, y: 400 },
    { x: 250, y: 400 },
  ];
  /** A swipe of 200 px, both fingers together. */
  const LONG_SWIPE = [350, 300, 250, 200].map((y) => [
    { x: 150, y },
    { x: 250, y },
  ]);
  const SPREAD = [
    { x: 137.5, y: 200 },
    { x: 262.5, y: 200 },
  ];
  const SPREAD_FURTHER = [
    { x: 75, y: 200 },
    { x: 325, y: 200 },
  ];

  const PAIRED_PAGES: ReadonlyArray<{
    readonly page: string;
    readonly plan: DesktopTouchPlan;
    /** Only the tab's own page is asked once more after its first move. */
    readonly asksAfterMove: boolean;
  }> = [
    {
      page: "the tab's own page",
      asksAfterMove: true,
      plan: { ...SECOND_FINGER_PLAN, isPaired: true },
    },
    {
      page: "an embedded page",
      asksAfterMove: false,
      plan: {
        ...SECOND_FINGER_PLAN,
        isPaired: true,
        recipient: {
          kind: "oopif",
          session: { sessionId: "session-embed", isLive: () => true },
        },
        sessionId: "session-embed",
      },
    },
  ];

  /** A page whose answer to a pinch question hangs on the question asked. */
  function makePinchPage(
    allows: (expression: string) => boolean | Promise<boolean>,
  ) {
    const { commands, port } = makeZoomPort();
    const questions: string[] = [];
    const zoom = new DesktopTouchZoom({
      ...port,
      isEmbedPinchFree: () => true,
      sendCommand: async (method, params, sessionId) => {
        const answer = await port.sendCommand(method, params, sessionId);
        const expression = String(params["expression"]);
        if (!expression.includes("?.pinchPolicy(")) return answer;
        questions.push(expression);
        const allowed = await allows(expression);
        return {
          result: {
            value: { allowed, isKept: false, minScale: 1, maxScale: 5 },
          },
        };
      },
    });
    return { commands, questions, zoom };
  }

  const isAtLanding = (expression: string): boolean =>
    expression.includes("?.pinchPolicy(150, 400, 250, 400, ");

  async function landAndSwipe(zoom: DesktopTouchZoom, plan: DesktopTouchPlan) {
    await runPairStep(zoom, plan, "touchStart", LANDING, [1, 2], 1);
    for (const [index, points] of LONG_SWIPE.entries()) {
      await runPairStep(
        zoom,
        plan,
        "touchMove",
        points,
        [2, 2],
        1.01 + index * 0.01,
      );
    }
  }

  it.each(PAIRED_PAGES)(
    "keeps a pinch refused at the landing refused after a long swipe on $page",
    async ({ plan, asksAfterMove }) => {
      const { commands, questions, zoom } = makePinchPage(
        (expression) => !isAtLanding(expression),
      );

      await landAndSwipe(zoom, plan);
      await runPairStep(zoom, plan, "touchMove", SPREAD, [2, 2], 1.06);
      await runPairStep(zoom, plan, "touchMove", SPREAD_FURTHER, [2, 2], 1.07);
      zoom.dispose();

      expect(cancelsSent(commands)).toBe(0);
      expect(appliedScales(commands)).toEqual([]);
      expect(questions.map(isAtLanding)).toEqual(
        asksAfterMove ? [true, false] : [true],
      );
    },
  );

  it.each(PAIRED_PAGES)(
    "waits for a refusal of the landing that comes during the late pinch on $page",
    async ({ plan, asksAfterMove }) => {
      const landing = Promise.withResolvers<boolean>();
      const { commands, questions, zoom } = makePinchPage((expression) =>
        isAtLanding(expression) ? landing.promise : true,
      );

      await landAndSwipe(zoom, plan);
      await runPairStep(zoom, plan, "touchMove", SPREAD, [2, 2], 1.06);
      const zoomStep = runPairStep(
        zoom,
        plan,
        "touchMove",
        SPREAD_FURTHER,
        [2, 2],
        1.07,
      );
      landing.resolve(false);
      await zoomStep;
      zoom.dispose();

      expect(questions).toHaveLength(asksAfterMove ? 3 : 2);
      expect(cancelsSent(commands)).toBe(0);
      expect(appliedScales(commands)).toEqual([]);
    },
  );

  it("zooms a late pinch allowed at the landing without asking about touch-action where the fingers ended", async () => {
    // As the page's script does: what is under the fingers now counts only
    // for a question that does not say they have landed.
    const { commands, questions, zoom } = makePinchPage(
      (expression) =>
        isAtLanding(expression) || expression.includes(", true) ?? null"),
    );
    const plan: DesktopTouchPlan = { ...SECOND_FINGER_PLAN, isPaired: true };

    await landAndSwipe(zoom, plan);
    await runPairStep(zoom, plan, "touchMove", SPREAD, [2, 2], 1.06);
    await runPairStep(zoom, plan, "touchMove", SPREAD_FURTHER, [2, 2], 1.07);
    zoom.dispose();

    expect(cancelsSent(commands)).toBe(1);
    expect(appliedScales(commands)).toEqual([2]);
    // The landing's, the one after the first move, and the pinch's.
    expect(questions).toHaveLength(3);
    expect(questions.at(-1)?.endsWith(", true) ?? null")).toBe(true);
  });

  it.each([
    {
      moves: "took no two-finger move",
      refusesPairMoves: false,
      landed: true,
    },
    {
      moves: "refused a two-finger move",
      refusesPairMoves: true,
      landed: false,
    },
  ])(
    "leaves touch-action out of the page's answer once the fingers have landed, when the page $moves",
    async ({ refusesPairMoves, landed }) => {
      const still = makeElement({ localName: "div", touchAction: "none" });
      const harness = new TouchZoomVmHarness({
        guestWidth: 390,
        guestHeight: 844,
        contentWidth: 390,
        contentHeight: 844,
        viewportMeta: "width=device-width, initial-scale=1",
        elementAt: () => still,
        onTouchEvent: (_type, count) => refusesPairMoves && count >= 2,
      });
      const release = await harness.ready();
      const fingers = [
        { id: 1, x: 100, y: 200 },
        { id: 2, x: 200, y: 200 },
      ];
      await dispatchTouch(
        harness.session,
        "touchStart",
        fingers.slice(0, 1),
        1,
        1,
      );
      await dispatchTouch(harness.session, "touchStart", fingers, 1.01, 1);
      await dispatchTouch(harness.session, "touchMove", fingers, 1.02, 1);

      const ask = async (lastArguments: string): Promise<unknown> => {
        const answer = await harness.webContents.debugger.sendCommand(
          "Runtime.evaluate",
          {
            expression: `globalThis.traycerDesktopTouchZoom?.pinchPolicy(100, 200, 200, 200, ${lastArguments})`,
          },
          undefined,
        );
        // The fake page answers with the script's own promise.
        return Reflect.get(
          Object(Reflect.get(Object(answer), "result")),
          "value",
        );
      };

      await expect(ask("false, false")).resolves.toMatchObject({
        allowed: false,
      });
      await expect(ask("false, false, true")).resolves.toMatchObject({
        allowed: landed,
      });
      release();
    },
  );

  it.each([
    {
      style: "touch-action: none",
      touchAction: "none",
      scalable: "",
      kept: true,
    },
    {
      style: "touch-action: pan-y",
      touchAction: "pan-y",
      scalable: "",
      kept: true,
    },
    {
      style: "user-scalable=no",
      touchAction: "auto",
      scalable: ", user-scalable=no",
      kept: false,
    },
  ])(
    "says whether the page takes the two fingers itself: $style",
    async ({ touchAction, scalable, kept }) => {
      const element = makeElement({ localName: "div", touchAction });
      const harness = new TouchZoomVmHarness({
        guestWidth: 390,
        guestHeight: 844,
        contentWidth: 390,
        contentHeight: 844,
        viewportMeta: `width=device-width, initial-scale=1${scalable}`,
        elementAt: () => element,
      });
      const release = await harness.ready();
      // Installs the page's script.
      await dispatchTouch(
        harness.session,
        "touchStart",
        [{ id: 1, x: 100, y: 200 }],
        1,
        1,
      );

      const answer = await harness.webContents.debugger.sendCommand(
        "Runtime.evaluate",
        {
          expression:
            "globalThis.traycerDesktopTouchZoom?.pinchPolicy(100, 200, 200, 200, false, false)",
        },
        undefined,
      );

      // The fake page answers with the script's own promise.
      await expect(
        Reflect.get(Object(Reflect.get(Object(answer), "result")), "value"),
      ).resolves.toMatchObject({ allowed: false, isKept: kept });
      release();
    },
  );

  it.each([
    {
      page: "the tab's own",
      when: "at the landing",
      args: "false, false",
      kept: true,
    },
    {
      page: "the tab's own",
      when: "after it",
      args: "false, false, true",
      kept: true,
    },
    {
      page: "an embedded",
      when: "at the landing",
      args: "false, true",
      kept: false,
    },
    {
      page: "an embedded",
      when: "after it",
      args: "false, true, true",
      kept: false,
    },
  ])(
    "counts the tab page's refused two-finger moves as keeping them only on its own page: $page one, asked $when",
    async ({ args, kept }) => {
      const body = makeElement({ localName: "body" });
      const harness = new TouchZoomVmHarness({
        guestWidth: 390,
        guestHeight: 844,
        contentWidth: 390,
        contentHeight: 844,
        viewportMeta: "width=device-width, initial-scale=1",
        elementAt: () => body,
        onTouchEvent: (_type, count) => count >= 2,
      });
      const release = await harness.ready();
      const fingers = [
        { id: 1, x: 100, y: 200 },
        { id: 2, x: 200, y: 200 },
      ];
      await dispatchTouch(
        harness.session,
        "touchStart",
        fingers.slice(0, 1),
        1,
        1,
      );
      await dispatchTouch(harness.session, "touchStart", fingers, 1.01, 1);
      await dispatchTouch(harness.session, "touchMove", fingers, 1.02, 1);

      const answer = await harness.webContents.debugger.sendCommand(
        "Runtime.evaluate",
        {
          expression: `globalThis.traycerDesktopTouchZoom?.pinchPolicy(100, 200, 200, 200, ${args})`,
        },
        undefined,
      );

      // The fake page answers with the script's own promise.
      await expect(
        Reflect.get(Object(Reflect.get(Object(answer), "result")), "value"),
      ).resolves.toMatchObject({ isKept: kept });
      release();
    },
  );

  it("does not ask an older host's tab page at the landing", async () => {
    const { commands, questions, zoom } = makePinchPage(() => true);
    const plan: DesktopTouchPlan = { ...SECOND_FINGER_PLAN, isPaired: false };

    await runPairStep(zoom, plan, "touchStart", LANDING, [1, 2], 1);
    expect(questions).toEqual([]);
    await runPairStep(zoom, plan, "touchMove", SPREAD_FURTHER, [2, 2], 1.01);
    zoom.dispose();

    expect(appliedScales(commands)).toHaveLength(1);
    expect(questions).toHaveLength(1);
    expect(questions[0]?.endsWith(", false, false) ?? null")).toBe(true);
  });

  /** Two fingers land 100 apart on a page seen at `scale`, `layoutWidth` wide. */
  async function landOnPage(scale: number, layoutWidth: number) {
    const { commands, port } = makeZoomPort();
    await port.sendCommand(
      "Emulation.setPageScaleFactor",
      { pageScaleFactor: scale },
      undefined,
    );
    commands.length = 0;
    const plan: DesktopTouchPlan = {
      ...SECOND_FINGER_PLAN,
      isPaired: true,
      pageScale: scale,
      viewport: {
        ...RESTING_VIEWPORT,
        scale,
        clientWidth: 390 / scale,
        clientHeight: 844 / scale,
        layoutWidth,
        contentWidth: layoutWidth,
      },
    };
    const zoom = new DesktopTouchZoom(port);
    await runPairStep(zoom, plan, "touchStart", LANDING, [1, 2], 1);
    /** Both fingers `by` px to the left of where they landed. */
    const swipe = (by: number, atSeconds: number) =>
      runPairStep(
        zoom,
        plan,
        "touchMove",
        LANDING.map(({ x, y }) => ({ x: x - by, y })),
        [2, 2],
        atSeconds,
      );
    const wheels = () =>
      commands
        .filter(({ params }) => params["type"] === "mouseWheel")
        .map(({ params }) => [params["deltaX"], params["deltaY"]]);
    return { commands, zoom, swipe, wheels };
  }

  it.each([
    { page: "a zoomed page", scale: 2, layoutWidth: 390 },
    { page: "a page wider than the tab", scale: 1, layoutWidth: 780 },
  ])(
    "takes over two fingers that go one way on $page, moving the view with them at its scale",
    async ({ scale, layoutWidth }) => {
      const { commands, zoom, swipe, wheels } = await landOnPage(
        scale,
        layoutWidth,
      );

      const first = await swipe(20, 1.01);
      const second = await swipe(40, 1.02);
      zoom.dispose();

      expect(cancelsSent(commands)).toBe(1);
      expect(first.outcome).toEqual({ pageScaleFactor: scale });
      expect(second.suppressRawTouch).toBe(true);
      expect(appliedScales(commands)).toEqual([scale, scale]);
      // The view goes 20 px of the tab each time, as the fingers did.
      expect(wheels()).toEqual([
        [20, 0],
        [20, 0],
      ]);
    },
  );

  it("leaves the same swipe to Chromium on a page that is not zoomed", async () => {
    const { commands, zoom, swipe, wheels } = await landOnPage(1, 390);

    const first = await swipe(20, 1.01);
    const second = await swipe(40, 1.02);
    zoom.dispose();

    expect([first, second]).toEqual([
      { suppressRawTouch: false, outcome: {} },
      { suppressRawTouch: false, outcome: {} },
    ]);
    expect(cancelsSent(commands)).toBe(0);
    expect(appliedScales(commands)).toEqual([]);
    expect(wheels()).toEqual([]);
  });

  it("does not take a zoomed page's swipe over until the fingers' middle has moved 0.5 px", async () => {
    const { commands, zoom, swipe } = await landOnPage(2, 390);

    await swipe(0.375, 1.01);
    expect(cancelsSent(commands)).toBe(0);
    expect(appliedScales(commands)).toEqual([]);
    await swipe(1, 1.02);
    zoom.dispose();

    expect(cancelsSent(commands)).toBe(1);
    expect(appliedScales(commands)).toEqual([2]);
  });
});
