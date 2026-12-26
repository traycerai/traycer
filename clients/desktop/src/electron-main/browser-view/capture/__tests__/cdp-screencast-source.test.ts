import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserViewDebugger } from "../../browser-view-port";
import type { BrowserDebugLease } from "../../debug/browser-debug-session";
import {
  CdpScreencastSource,
  PAINT_HOLDING_LIMIT_MS,
  PAINT_REPORT_WAIT_MS,
  RECOVERY_FENCE_MS,
  RETIRE_WAIT_MAX_MS,
  type NativeCaptureDrawSignal,
} from "../cdp-screencast-source";
import type {
  NativeCaptureDrawState,
  NativeCaptureNavigationEvent,
  NativeCaptureSourceSink,
} from "../native-capture-source";
import { BROWSER_DOCUMENT_SCOPE_BINDING } from "@traycer/protocol/host/browser/document-observer";
import type { NativeCaptureParams } from "@traycer/protocol/host/browser/contracts";

interface DeferredStart {
  readonly promise: Promise<unknown>;
  readonly resolve: () => void;
  readonly reject: (reason: Error) => void;
}

const PAGE_ANSWERED_METHODS: ReadonlySet<string> = new Set([
  "Page.enable",
  "Runtime.addBinding",
  "Runtime.enable",
  "Page.addScriptToEvaluateOnNewDocument",
]);

class FakeDebugger implements BrowserViewDebugger {
  readonly commands: Array<{
    method: string;
    params: Record<string, unknown>;
    sessionId: string | undefined;
  }> = [];
  readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  private readonly startWaiters: Array<{
    readonly expectedCount: number;
    readonly resolve: () => void;
  }> = [];
  private readonly changeWaiters: Array<() => void> = [];
  private deferredStart: DeferredStart | null = null;
  /** What `Page.getFrameTree` answers, in order; `{}` once they run out. */
  readonly frameTrees: Array<Promise<unknown>> = [];
  /** Every capture session attached, in order. */
  readonly sessions: string[] = [];
  /** While set, an attach answers only once it resolves. */
  attachGate: Promise<void> | null = null;
  /** The attach (counting from 1) that fails, if any. */
  failTargetAttachAt: number | null = null;
  private targetAttaches = 0;
  /**
   * While set, `Page.enable` and the page focus observer's install answer
   * only once it resolves, as they do while a JavaScript dialog is up.
   */
  enableGate: Promise<void> | null = null;
  /**
   * One per `Runtime.evaluate`, in order: that evaluate answers only once its
   * gate settles, and fails if the gate rejects.
   */
  readonly evaluateGates: Array<Promise<void>> = [];
  /**
   * What each `Runtime.evaluate` answers as its value, in order, once its
   * gate lets it answer: whether the page has shown a first paint. An
   * evaluate with no answer queued answers `{}`.
   */
  readonly evaluateValues: boolean[] = [];
  /** The context each `Page.createIsolatedWorld` answers, in order. */
  readonly worlds: number[] = [];
  /** How each `Page.captureScreenshot` answers, in order; then with a picture. */
  readonly shots: Array<Promise<unknown>> = [];
  /** Methods that answer with an error, once `enableGate` lets them answer. */
  readonly refused = new Set<string>();
  private scriptsAdded = 0;
  /** While set, a script registration answers only once it resolves. */
  scriptGate: Promise<void> | null = null;
  attachCalls = 0;
  failAttachAt: number | null = null;
  attached = true;
  isAttached(): boolean {
    return this.attached;
  }
  attach(): void {
    this.attachCalls += 1;
    if (this.attachCalls === this.failAttachAt) {
      throw new Error("debugger attach failed");
    }
    this.attached = true;
  }
  detach(): void {
    this.attached = false;
  }
  async sendCommand(
    method: string,
    params: Record<string, unknown>,
    sessionId: string | undefined,
  ): Promise<unknown> {
    this.commands.push({ method, params, sessionId });
    this.changed();
    if (method === "Target.detachFromTarget") {
      // Chromium reports the detach before it answers the command.
      this.emit(
        "message",
        {},
        "Target.detachedFromTarget",
        { sessionId: params.sessionId },
        undefined,
      );
    }
    this.unanswered += 1;
    try {
      return await this.answer(method);
    } finally {
      this.unanswered -= 1;
      this.changed();
    }
  }
  /** Commands sent and not yet answered. */
  pending(): number {
    return this.unanswered;
  }
  /** Resolves once `predicate` holds, checked at each command sent or answered and each listener change. */
  async until(predicate: () => boolean): Promise<void> {
    while (!predicate()) {
      await new Promise<void>((resolve) => this.changeWaiters.push(resolve));
    }
  }
  private changed(): void {
    for (const resolve of this.changeWaiters.splice(0)) resolve();
  }
  private unanswered = 0;
  private async answer(method: string): Promise<unknown> {
    if (method === "Page.getFrameTree") return this.frameTrees.shift() ?? {};
    if (method === "Target.getTargetInfo") {
      return { targetInfo: { targetId: "guest", type: "webview" } };
    }
    if (PAGE_ANSWERED_METHODS.has(method) && this.enableGate !== null) {
      await this.enableGate;
    }
    if (this.refused.has(method)) throw new Error(`${method} refused`);
    if (method === "Page.addScriptToEvaluateOnNewDocument") {
      if (this.scriptGate !== null) await this.scriptGate;
      this.scriptsAdded += 1;
      return { identifier: `script-${String(this.scriptsAdded)}` };
    }
    if (method === "Runtime.evaluate") {
      const evaluateGate = this.evaluateGates.shift();
      if (evaluateGate !== undefined) await evaluateGate;
      const value = this.evaluateValues.shift();
      if (value !== undefined) return { result: { type: "boolean", value } };
    }
    if (method === "Page.createIsolatedWorld") {
      const executionContextId = this.worlds.shift();
      return executionContextId === undefined ? {} : { executionContextId };
    }
    if (method === "Page.captureScreenshot") {
      return this.shots.shift() ?? { data: "AQI=" };
    }
    if (method === "Target.attachToTarget") {
      this.targetAttaches += 1;
      const failing = this.targetAttaches === this.failTargetAttachAt;
      const gate = this.attachGate;
      if (gate !== null) await gate;
      if (failing) throw new Error("attach failed");
      const sessionId = `capture-${String(this.sessions.length + 1)}`;
      this.sessions.push(sessionId);
      return { sessionId };
    }
    if (method === "Page.startScreencast") {
      const count = this.startsSent();
      for (const waiter of this.startWaiters.splice(0)) {
        if (count >= waiter.expectedCount) waiter.resolve();
        else this.startWaiters.push(waiter);
      }
      const deferred = this.deferredStart;
      if (deferred !== null) {
        this.deferredStart = null;
        return deferred.promise;
      }
    }
    return {};
  }
  deferNextStart(): DeferredStart {
    let resolve!: () => void;
    let reject!: (reason: Error) => void;
    const promise = new Promise<unknown>((resolvePromise, rejectPromise) => {
      resolve = () => resolvePromise({});
      reject = (reason) => rejectPromise(reason);
    });
    const deferred = { promise, resolve, reject };
    this.deferredStart = deferred;
    return deferred;
  }
  /** Starts on the session the capture is on now, which ones before a settled layout do not count. */
  private startsBefore = 0;
  startsSent(): number {
    return (
      this.commands.filter(
        (command) => command.method === "Page.startScreencast",
      ).length - this.startsBefore
    );
  }
  private evaluatesBefore = 0;
  private settledAt = 0;
  /** The commands sent from the settled cast session's start on. */
  sinceSettle(): FakeDebugger["commands"] {
    return this.commands.slice(this.settledAt);
  }
  /** The layout probes sent since {@link countFromNow}. */
  evaluatesSent(): FakeDebugger["commands"] {
    return this.commands
      .filter((command) => command.method === "Runtime.evaluate")
      .slice(this.evaluatesBefore);
  }
  /** Counts the screencast just started as the capture's first start, and no probe sent so far. */
  countFromNow(): void {
    this.startsBefore =
      this.commands.filter(
        (command) => command.method === "Page.startScreencast",
      ).length - 1;
    this.settledAt = this.commands.findLastIndex(
      (command) => command.method === "Page.startScreencast",
    );
    this.evaluatesBefore = this.commands.filter(
      (command) => command.method === "Runtime.evaluate",
    ).length;
  }
  waitForStarts(expectedCount: number): Promise<void> {
    const count = this.startsSent();
    if (count >= expectedCount) return Promise.resolve();
    return new Promise((resolve) => {
      this.startWaiters.push({ expectedCount, resolve });
    });
  }
  on(event: string, listener: (...args: unknown[]) => void): void {
    const set = this.listeners.get(event) ?? new Set();
    set.add(listener);
    this.listeners.set(event, set);
    this.changed();
  }
  off(event: string, listener: (...args: unknown[]) => void): void {
    this.listeners.get(event)?.delete(listener);
    this.changed();
  }
  emit(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(event) ?? []) listener(...args);
  }
  /** The session the capture's latest screencast started on. */
  cast(): string {
    return this.latestSessionOf("Page.startScreencast");
  }
  /** The session the capture's page events come on. */
  events(): string {
    return this.latestSessionOf("Page.enable");
  }
  private latestSessionOf(method: string): string {
    return (
      this.commands.findLast((command) => command.method === method)
        ?.sessionId ?? "none"
    );
  }
}

const params: NativeCaptureParams = {
  quality: 71,
  maxFramesPerSecond: 30,
  maxWidth: 800,
  maxHeight: 600,
};
const metadata = {
  offsetTop: 0,
  pageScaleFactor: 1,
  deviceWidth: 800.4,
  deviceHeight: 600.2,
  scrollOffsetX: 0,
  scrollOffsetY: 0,
};

function frameTree(loaderId: string): Promise<unknown> {
  return Promise.resolve({ frameTree: { frame: { id: "top", loaderId } } });
}

function deferredFrameTree(loaderId: string): {
  readonly reply: Promise<unknown>;
  readonly resolve: () => void;
} {
  let resolve!: () => void;
  const reply = new Promise<unknown>((resolveReply) => {
    resolve = () =>
      resolveReply({ frameTree: { frame: { id: "top", loaderId } } });
  });
  return { reply, resolve };
}

function gate(): {
  readonly promise: Promise<void>;
  readonly open: () => void;
} {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

function failingGate(): {
  readonly promise: Promise<void>;
  readonly fail: (reason: Error) => void;
} {
  let fail!: (reason: Error) => void;
  const promise = new Promise<void>((_resolve, reject) => {
    fail = reject;
  });
  return { promise, fail };
}

function dialogEvent(
  debuggerPort: FakeDebugger,
  method: "Page.javascriptDialogOpening" | "Page.javascriptDialogClosed",
  session: string,
): void {
  debuggerPort.emit("message", {}, method, {}, session);
}

async function waitForScreencastStarts(
  debuggerPort: FakeDebugger,
  count: number | undefined,
): Promise<void> {
  const expectedCount = count ?? 1;
  await debuggerPort.waitForStarts(expectedCount);
  expect(debuggerPort.startsSent()).toBe(expectedCount);
}

async function waitForMessageListener(
  debuggerPort: FakeDebugger,
): Promise<void> {
  await debuggerPort.until(
    () => debuggerPort.listeners.get("message") !== undefined,
  );
  expect(debuggerPort.listeners.get("message")?.size).toBe(1);
}

interface SetupOptions {
  drawState?: NativeCaptureDrawState;
  guestGone?: () => boolean;
  dialogsUnrelayed?: () => boolean;
  pageZoom?: number | (() => number);
  isRescaling?: () => boolean;
  /** The source's monotonic clock, `performance.now` unless a test sets it. */
  monotonicMs?: () => number;
  deviceWidth?: number;
  deviceHeight?: number;
  navigation?: { outstanding: number; committedAtMs: number | null };
  attachGate?: Promise<void>;
  enableGate?: Promise<void>;
  failTargetAttachAt?: number;
  /** Stops the capture from inside its failure report, as a producer does. */
  stopOnFailure?: boolean;
  /** Observes the page's text focus, reporting its readiness here. */
  textFocusReady?: (supported: boolean) => void;
  /** Counts the focus observations the page reports. */
  textFocusObserved?: () => void;
  /** The page's size while an override pins it. */
  landedSize?: { readonly width: number; readonly height: number };
}

function setup(options: SetupOptions) {
  const debuggerPort = new FakeDebugger();
  debuggerPort.attachGate = options.attachGate ?? null;
  debuggerPort.enableGate = options.enableGate ?? null;
  debuggerPort.failTargetAttachAt = options.failTargetAttachAt ?? null;
  const navigationListeners = new Set<
    (event: NativeCaptureNavigationEvent) => void
  >();
  debuggerPort.attach();
  let renewing = false;
  const renewedListeners = new Set<(attached: boolean) => void>();
  let drawState = options.drawState ?? "drawing";
  let drawListener: (() => void) | null = null;
  const signal: NativeCaptureDrawSignal = {
    current: () => drawState,
    subscribe: (listener) => {
      drawListener = listener;
      return () => {
        drawListener = null;
      };
    },
  };
  const frames: Array<{ dpr: number; width: number; height: number }> = [];
  const generations: number[] = [];
  const views: number[] = [];
  /** How many commands had been sent at each repaint of the guest. */
  const invalidations: number[] = [];
  const claimed: string[] = [];
  const payloads: string[] = [];
  const states: NativeCaptureDrawState[] = [];
  const failures: string[] = [];
  let resolveFailure!: (reason: string) => void;
  const failureSignal = new Promise<string>((resolve) => {
    resolveFailure = resolve;
  });
  let released = 0;
  let drawReleased = 0;
  let stoppedAtCommand: number | null = null;
  const source = new CdpScreencastSource({
    debugger: () => (options.guestGone?.() ? null : debuggerPort),
    acquireDebugger: () =>
      ({
        ready: async () => undefined,
        release: () => {
          released += 1;
        },
      }) satisfies BrowserDebugLease,
    holdDrawn: () => ({
      release: () => {
        drawReleased += 1;
      },
    }),
    drawSignal: signal,
    devicePixelRatio: () => 2,
    invalidate: () => {
      invalidations.push(debuggerPort.commands.length);
    },
    pageZoom: () =>
      typeof options.pageZoom === "function"
        ? options.pageZoom()
        : (options.pageZoom ?? 1),
    isRescaling: options.isRescaling ?? (() => false),
    landedSize: () => options.landedSize ?? null,
    dialogsUnrelayed: options.dialogsUnrelayed ?? (() => false),
    monotonicMs: options.monotonicMs ?? (() => performance.now()),
    claimSession: (sessionId) => claimed.push(sessionId),
    renewals: {
      isRenewing: () => renewing,
      onRenewed: (listener) => {
        renewedListeners.add(listener);
        return () => {
          renewedListeners.delete(listener);
        };
      },
    },
    navigations: {
      current: () =>
        options.navigation ?? { outstanding: 0, committedAtMs: null },
      subscribe: (listener) => {
        navigationListeners.add(listener);
        return () => {
          navigationListeners.delete(listener);
        };
      },
    },
  });
  const sink: NativeCaptureSourceSink = {
    frame: (frame) => {
      frames.push({
        dpr: frame.logicalViewport.dpr,
        width: frame.logicalViewport.width,
        height: frame.logicalViewport.height,
      });
      payloads.push(Buffer.from(frame.jpeg).toString("utf8"));
      generations.push(frame.navigationGeneration);
      views.push(frame.viewGeneration);
    },
    drawState: (state) => states.push(state),
    failed: (reason) => {
      failures.push(reason);
      resolveFailure(reason);
      if (options.stopOnFailure !== true) return;
      stoppedAtCommand = debuggerPort.commands.length;
      source.stop();
    },
  };
  if (options.textFocusReady !== undefined) {
    source.enableTextFocus((observation) => {
      if (observation !== null) options.textFocusObserved?.();
    }, options.textFocusReady);
  }
  source.start(params, sink);
  const emitFrame = (
    timestamp: number | undefined,
    data: string,
    session: string,
    view: Partial<typeof metadata>,
  ): void => {
    const frameMetadata =
      timestamp === undefined
        ? {
            ...metadata,
            deviceWidth: options.deviceWidth ?? metadata.deviceWidth,
            deviceHeight: options.deviceHeight ?? metadata.deviceHeight,
            ...view,
          }
        : {
            ...metadata,
            deviceWidth: options.deviceWidth ?? metadata.deviceWidth,
            deviceHeight: options.deviceHeight ?? metadata.deviceHeight,
            ...view,
            timestamp,
          };
    debuggerPort.emit(
      "message",
      {},
      "Page.screencastFrame",
      { sessionId: 12, data, metadata: frameMetadata },
      session,
    );
  };
  return {
    debuggerPort,
    source,
    frames,
    generations,
    views,
    invalidations,
    claimed,
    payloads,
    states,
    failures,
    waitForFailure: () => failureSignal,
    draw: (state: NativeCaptureDrawState) => {
      drawState = state;
      drawListener?.();
    },
    frame: (timestamp: number | undefined) =>
      emitFrame(timestamp, "AQI=", debuggerPort.cast(), {}),
    /**
     * The capture's first frame waits for the guest's layout, and a fresh
     * cast session takes the picture. Sends that frame, lets the wait end,
     * and counts the fresh session's start as the capture's first.
     */
    settle: async () => {
      const startsBefore = debuggerPort.startsSent();
      emitFrame(undefined, "AQI=", debuggerPort.cast(), {});
      await debuggerPort.waitForStarts(startsBefore + 1);
      debuggerPort.countFromNow();
      invalidations.length = 0;
    },
    /** A frame whose metadata differs from the default by `view`. */
    frameShowing: (timestamp: number, view: Partial<typeof metadata>) =>
      emitFrame(timestamp, "AQI=", debuggerPort.cast(), view),
    /** A frame on a session the capture may have replaced. */
    frameOn: (session: string, timestamp: number) =>
      emitFrame(timestamp, "AQI=", session, {}),
    navigate: (event: NativeCaptureNavigationEvent) => {
      for (const listener of Array.from(navigationListeners)) listener(event);
    },
    /** Chromium ends one of the capture's sessions on its own. */
    endSession: (sessionId: string) => {
      debuggerPort.emit(
        "message",
        {},
        "Target.detachedFromTarget",
        { sessionId },
        undefined,
      );
    },
    detached: () =>
      debuggerPort.commands
        .filter((command) => command.method === "Target.detachFromTarget")
        .map((command) => command.params.sessionId),
    painted: (loaderId: string, name: string) => {
      debuggerPort.emit(
        "message",
        {},
        "Page.lifecycleEvent",
        { frameId: "top", loaderId, name, timestamp: 1 },
        debuggerPort.events(),
      );
    },
    frameWithData: (timestamp: number | undefined, data: string) =>
      emitFrame(timestamp, data, debuggerPort.cast(), {}),
    drawListener: () => drawListener,
    counts: () => ({ released, drawReleased }),
    /** Commands sent since a failure stopped the capture. */
    sentAfterStop: () =>
      stoppedAtCommand === null
        ? []
        : debuggerPort.commands.slice(stoppedAtCommand),
    renew: () => {
      renewing = true;
      debuggerPort.attached = false;
      debuggerPort.emit("detach");
      renewing = false;
      let attached = false;
      try {
        debuggerPort.attach();
        attached = true;
      } catch {
        attached = false;
      }
      for (const listener of Array.from(renewedListeners)) listener(attached);
    },
  };
}

describe("CdpScreencastSource", () => {
  afterEach(() => vi.useRealTimers());

  it("starts screencast with every captured frame requested", async () => {
    const h = setup({});
    await waitForScreencastStarts(h.debuggerPort, undefined);
    expect(
      h.debuggerPort.commands.find(
        (command) => command.method === "Page.startScreencast",
      )?.params,
    ).toMatchObject({ everyNthFrame: 1, quality: 71 });
    h.source.stop();
  });

  it("fails capture when a screencast start fails without a renewal", async () => {
    const h = setup({});
    await waitForScreencastStarts(h.debuggerPort, undefined);
    const deferredStart = h.debuggerPort.deferNextStart();
    h.source.configure({ ...params, maxFramesPerSecond: 20 });
    await waitForScreencastStarts(h.debuggerPort, 2);

    deferredStart.reject(new Error("start rejected"));
    await expect(deferredStart.promise).rejects.toThrow("start rejected");
    await expect(h.waitForFailure()).resolves.toBe("capture_failed");
    expect(h.failures).toEqual(["capture_failed"]);
    h.source.stop();
  });

  describe("a start refused while a navigation replaces the page", () => {
    /**
     * Ends a scroll, which opens a fresh session, and refuses the start there.
     * Resolves to that session once the refusal has been handled.
     */
    async function refuseStartAfterScroll(h: {
      readonly debuggerPort: FakeDebugger;
      readonly source: CdpScreencastSource;
    }): Promise<string> {
      const start = h.debuggerPort.deferNextStart();
      h.source.guestScrolled(true);
      await waitForScreencastStarts(h.debuggerPort, 2);
      const session = h.debuggerPort.cast();
      start.reject(new Error("Not attached to an active page"));
      // The refusal is handled in microtasks, all run by the next timer turn.
      await vi.advanceTimersByTimeAsync(0);
      return session;
    }

    it("captures on a fresh session once the document committed afterwards paints", async () => {
      vi.useFakeTimers();
      const h = setup({});
      await h.debuggerPort.waitForStarts(1);
      await h.settle();
      h.navigate("start");
      const refused = await refuseStartAfterScroll(h);

      h.debuggerPort.frameTrees.push(frameTree("next"));
      h.navigate("commit");
      h.painted("next", "firstPaint");

      await waitForScreencastStarts(h.debuggerPort, 3);
      expect(h.debuggerPort.cast()).not.toBe(refused);
      expect(h.failures).toEqual([]);
      h.source.stop();
    });

    it("starts again when the navigation stops without committing", async () => {
      vi.useFakeTimers();
      const h = setup({});
      await h.debuggerPort.waitForStarts(1);
      await h.settle();
      h.navigate("start");
      await refuseStartAfterScroll(h);

      h.navigate("stop");

      await waitForScreencastStarts(h.debuggerPort, 3);
      expect(h.failures).toEqual([]);
      h.source.stop();
    });

    it("captures on a fresh session once a document committed before it paints", async () => {
      vi.useFakeTimers();
      const h = setup({});
      await h.debuggerPort.waitForStarts(1);
      await h.settle();
      h.navigate("start");
      h.debuggerPort.frameTrees.push(frameTree("next"));
      h.navigate("commit");
      const refused = await refuseStartAfterScroll(h);

      h.painted("next", "firstPaint");

      await waitForScreencastStarts(h.debuggerPort, 3);
      expect(h.debuggerPort.cast()).not.toBe(refused);
      expect(h.failures).toEqual([]);
      h.source.stop();
    });
  });

  it("ignores an in-flight start rejected by renewal and captures a fresh frame", async () => {
    const h = setup({});
    await waitForScreencastStarts(h.debuggerPort, undefined);
    await h.settle();
    const deferredStart = h.debuggerPort.deferNextStart();
    h.source.configure({ ...params, maxFramesPerSecond: 20 });
    await waitForScreencastStarts(h.debuggerPort, 2);

    h.renew();
    await waitForScreencastStarts(h.debuggerPort, 3);
    deferredStart.reject(new Error("retired start rejected"));
    await expect(deferredStart.promise).rejects.toThrow(
      "retired start rejected",
    );
    h.frame(Date.now() / 1_000);

    expect(h.failures).toEqual([]);
    expect(h.frames).toHaveLength(1);
    h.source.stop();
  });

  it("captures on sessions of its own, claimed: page events on one, the screencast on another, taking frames from no other and acknowledging on it with rounded viewport metadata", async () => {
    const h = setup({});
    await waitForScreencastStarts(h.debuggerPort, undefined);
    expect(h.claimed).toEqual(["capture-1", "capture-2"]);
    expect(
      h.debuggerPort.commands.map((command) => [
        command.method,
        command.sessionId,
      ]),
    ).toEqual([
      ["Target.getTargetInfo", undefined],
      ["Target.getTargetInfo", undefined],
      ["Target.attachToTarget", undefined],
      ["Target.attachToTarget", undefined],
      ["Page.enable", "capture-1"],
      ["Page.setLifecycleEventsEnabled", "capture-1"],
      ["Page.startScreencast", "capture-2"],
    ]);
    expect(
      h.debuggerPort.commands.find(
        (command) => command.method === "Target.attachToTarget",
      )?.params,
    ).toEqual({ targetId: "guest", flatten: true });
    await h.settle();
    // The guest's own session (an agent's), an out-of-process iframe's, and
    // the capture's events session.
    for (const other of ["", "oopif", "capture-1"]) {
      h.debuggerPort.emit(
        "message",
        {},
        "Page.screencastFrame",
        { sessionId: 10, data: "AQI=", metadata },
        other,
      );
    }
    expect(h.frames).toEqual([]);
    h.debuggerPort.emit(
      "message",
      {},
      "Page.screencastFrame",
      { sessionId: 11, data: "AQI=", metadata },
      "capture-3",
    );
    expect(h.debuggerPort.commands.at(-1)).toMatchObject({
      method: "Page.screencastFrameAck",
      params: { sessionId: 11 },
      sessionId: "capture-3",
    });
    expect(h.frames).toEqual([{ dpr: 2, width: 800, height: 600 }]);
    await h.debuggerPort.until(() => h.debuggerPort.pending() === 0);
    expect(h.debuggerPort.pending()).toBe(0);
    h.source.stop();
    expect(h.debuggerPort.commands.slice(-2)).toEqual([
      {
        method: "Target.detachFromTarget",
        params: { sessionId: "capture-1" },
        sessionId: undefined,
      },
      {
        method: "Target.detachFromTarget",
        params: { sessionId: "capture-3" },
        sessionId: undefined,
      },
    ]);
  });

  it("opens a fresh session when Chromium ends one of its own, and no other session's end", async () => {
    const h = setup({});
    await waitForScreencastStarts(h.debuggerPort, undefined);
    await h.settle();
    const targetQueries = (): number =>
      h.debuggerPort.commands.filter(
        (command) => command.method === "Target.getTargetInfo",
      ).length;
    const queriesBefore = targetQueries();
    h.debuggerPort.emit(
      "message",
      {},
      "Target.detachedFromTarget",
      { sessionId: "oopif" },
      "",
    );
    // Opening a session asks for the target at once.
    expect(targetQueries()).toBe(queriesBefore);

    h.debuggerPort.emit(
      "message",
      {},
      "Target.detachedFromTarget",
      { sessionId: "capture-3" },
      "",
    );
    await waitForScreencastStarts(h.debuggerPort, 2);
    expect(h.debuggerPort.cast()).toBe("capture-4");
    h.frame(Date.now() / 1_000);
    expect(h.frames).toHaveLength(1);

    h.debuggerPort.emit(
      "message",
      {},
      "Target.detachedFromTarget",
      { sessionId: "capture-1" },
      "",
    );
    await h.debuggerPort.until(() => h.debuggerPort.events() === "capture-5");
    expect(h.debuggerPort.events()).toBe("capture-5");
    expect(targetQueries()).toBe(queriesBefore + 2);
    // The screencast's session is still there.
    expect(h.debuggerPort.startsSent()).toBe(2);
    expect(
      h.debuggerPort
        .sinceSettle()
        .some((command) => command.method === "Target.detachFromTarget"),
    ).toBe(false);
    h.source.stop();
  });

  it("detaches sessions whose attach lands after the capture stopped, and sends nothing on them", async () => {
    let open!: () => void;
    const debuggerGate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const h = setup({ attachGate: debuggerGate });
    await h.debuggerPort.until(
      () =>
        h.debuggerPort.commands.filter(
          (command) => command.method === "Target.attachToTarget",
        ).length >= 2,
    );
    expect(
      h.debuggerPort.commands.filter(
        (command) => command.method === "Target.attachToTarget",
      ),
    ).toHaveLength(2);
    h.source.stop();
    open();

    await h.debuggerPort.until(
      () =>
        h.debuggerPort.commands.filter(
          (command) => command.method === "Target.detachFromTarget",
        ).length >= 2,
    );
    expect(
      h.debuggerPort.commands
        .filter((command) => command.method === "Target.detachFromTarget")
        .map((command) => command.params.sessionId),
    ).toEqual(["capture-1", "capture-2"]);
    expect(
      h.debuggerPort.commands.some(
        (command) => command.sessionId !== undefined,
      ),
    ).toBe(false);
  });

  it("restarts screencast when configured", async () => {
    const h = setup({});
    await waitForScreencastStarts(h.debuggerPort, undefined);
    h.source.configure({ ...params, maxFramesPerSecond: 20 });
    await waitForScreencastStarts(h.debuggerPort, 2);
    expect(
      h.debuggerPort.commands.filter(
        (command) => command.method === "Page.startScreencast",
      ),
    ).toHaveLength(2);
    h.source.stop();
  });

  it("stops screencast immediately when the draw signal becomes blocked", async () => {
    const h = setup({});
    await waitForScreencastStarts(h.debuggerPort, undefined);
    h.draw("blocked");
    expect(
      h.debuggerPort.commands.filter(
        (command) => command.method === "Page.stopScreencast",
      ),
    ).toHaveLength(1);
    h.frame(1);
    expect(h.frames).toEqual([]);
    h.source.stop();
  });

  it("starts once on return to drawing", async () => {
    const h = setup({});
    await waitForScreencastStarts(h.debuggerPort, undefined);
    h.draw("blocked");
    h.draw("drawing");
    await waitForScreencastStarts(h.debuggerPort, 2);
    expect(h.states).toEqual(["blocked", "drawing"]);
    expect(
      h.debuggerPort.commands.filter(
        (command) => command.method === "Page.startScreencast",
      ),
    ).toHaveLength(2);
    h.source.stop();
  });

  it("keeps block and frame floors after the first fresh frame", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    h.draw("blocked");
    h.draw("drawing");
    await h.debuggerPort.waitForStarts(2);

    vi.setSystemTime(new Date(10_500));
    h.frame(10.5);
    expect(h.frames).toEqual([{ dpr: 2, width: 800, height: 600 }]);
    h.frame(9.999);
    h.frame(10.25);
    expect(h.frames).toHaveLength(1);
    h.source.stop();
  });

  it("drops an out-of-order frame when the floor is not ahead of the clock", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(100_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();

    h.frame(100);
    h.frame(99.9);

    expect(h.frames).toEqual([{ dpr: 2, width: 800, height: 600 }]);
    expect(
      h.debuggerPort
        .sinceSettle()
        .filter(
          (command) =>
            command.method === "Page.stopScreencast" ||
            command.method === "Page.startScreencast",
        ),
    ).toEqual([expect.objectContaining({ method: "Page.startScreencast" })]);
    h.source.stop();
  });

  it("restarts after a quantization-sized floor gap once the clock passes it", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();

    h.frame(10.0005);
    const commandCountBeforeOlderFrame = h.debuggerPort.commands.length;
    h.frame(9.99);

    expect(h.frames).toEqual([{ dpr: 2, width: 800, height: 600 }]);
    expect(
      h.debuggerPort.commands
        .slice(commandCountBeforeOlderFrame)
        .filter(
          (command) =>
            command.method === "Page.stopScreencast" ||
            command.method === "Page.startScreencast",
        ),
    ).toEqual([]);
    await vi.advanceTimersByTimeAsync(2);
    await h.debuggerPort.waitForStarts(2);
    expect(
      h.debuggerPort.commands
        .slice(commandCountBeforeOlderFrame)
        .map((command) => command.method)
        .filter(
          (method) =>
            method === "Page.stopScreencast" ||
            method === "Page.startScreencast",
        ),
    ).toEqual(["Page.stopScreencast", "Page.startScreencast"]);
    h.frame(Date.now() / 1_000);
    expect(h.frames).toHaveLength(2);
    h.source.stop();
  });

  it("recovers through the gap after a clock step and raises the floor at the pre-step mark", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(100_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    h.frameWithData(100, "QQ==");
    await vi.advanceTimersByTimeAsync(10);
    vi.setSystemTime(new Date(99_750));
    const commandCountBeforeStep = h.debuggerPort.commands.length;
    vi.setSystemTime(new Date(99_850));
    h.frameWithData(99.8, "Qw==");
    await h.debuggerPort.waitForStarts(2);
    expect(h.payloads).toEqual(["A"]);
    expect(
      h.debuggerPort.commands
        .slice(commandCountBeforeStep)
        .map((command) => command.method)
        .filter(
          (method) =>
            method === "Page.stopScreencast" ||
            method === "Page.startScreencast",
        ),
    ).toEqual(["Page.startScreencast"]);

    vi.setSystemTime(new Date(99_860));
    h.frameWithData(99.86, "RA==");
    vi.setSystemTime(new Date(99_950));
    h.frameWithData(99.9, "Qg==");
    expect(h.payloads).toEqual(["A", "D", "B"]);

    await vi.advanceTimersByTimeAsync(170);
    await h.debuggerPort.waitForStarts(3);
    expect(
      h.debuggerPort.commands
        .slice(commandCountBeforeStep)
        .map((command) => command.method)
        .filter(
          (method) =>
            method === "Page.stopScreencast" ||
            method === "Page.startScreencast",
        ),
    ).toEqual([
      "Page.startScreencast",
      "Page.stopScreencast",
      "Page.startScreencast",
    ]);
    h.frameWithData(100.003, "WA==");
    h.frameWithData(99.95, "Rg==");
    h.frameWithData(Date.now() / 1_000, "RQ==");
    expect(h.payloads).toEqual(["A", "D", "B", "E"]);
    h.source.stop();
  });

  it("keeps the pre-step restart when an unseen encode arrives before it", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(100_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    h.frameWithData(100, "QQ==");
    await vi.advanceTimersByTimeAsync(10);
    vi.setSystemTime(new Date(99_750));
    vi.setSystemTime(new Date(99_850));
    h.frameWithData(99.8, "Qw==");
    await h.debuggerPort.waitForStarts(2);

    vi.setSystemTime(new Date(100_005));
    h.frameWithData(100.003, "WA==");
    expect(h.payloads).toEqual(["A", "X"]);
    await vi.advanceTimersByTimeAsync(170);
    await h.debuggerPort.waitForStarts(3);
    expect(
      h.debuggerPort
        .sinceSettle()
        .filter(
          (command) =>
            command.method === "Page.stopScreencast" ||
            command.method === "Page.startScreencast",
        )
        .map((command) => command.method),
    ).toEqual([
      "Page.startScreencast",
      "Page.startScreencast",
      "Page.stopScreencast",
      "Page.startScreencast",
    ]);
    h.frameWithData(Date.now() / 1_000, "RQ==");
    h.frameWithData(100.003, "Rg==");
    expect(h.payloads).toEqual(["A", "X", "E"]);
    h.source.stop();
  });

  it("rearms a large pre-step wait at the capped interval", async () => {
    vi.useFakeTimers();
    const initialWallMs = 1_800_000_000_000;
    const monthMs = 30 * 24 * 60 * 60 * 1_000;
    vi.setSystemTime(new Date(initialWallMs));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    h.frame(initialWallMs / 1_000);
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
    vi.setSystemTime(new Date(initialWallMs - monthMs));
    const stepStamp = Date.now() / 1_000;
    const commandCountBeforeStep = h.debuggerPort.commands.length;
    h.frame(stepStamp);
    const delaysAfterStep = setTimeoutSpy.mock.calls.map(
      ([, delay]) => delay ?? 0,
    );
    // The pre-step wait, the recovery fence, and the replaced session's
    // limit on its commands still unanswered.
    expect(delaysAfterStep).toEqual([60_000, 1_000, RETIRE_WAIT_MAX_MS]);
    await h.debuggerPort.waitForStarts(2);
    h.frame(stepStamp);
    setTimeoutSpy.mockClear();

    await vi.advanceTimersByTimeAsync(60_000);
    expect(
      h.debuggerPort.commands
        .slice(commandCountBeforeStep)
        .map((command) => command.method)
        .filter(
          (method) =>
            method === "Page.stopScreencast" ||
            method === "Page.startScreencast",
        ),
    ).toEqual(["Page.startScreencast"]);
    expect(setTimeoutSpy.mock.calls.map(([, delay]) => delay ?? 0)).toEqual([
      60_000,
    ]);
    expect(vi.getTimerCount()).toBe(1);
    const callsAfterFirstRearm = setTimeoutSpy.mock.calls.length;
    await vi.advanceTimersByTimeAsync(1);
    expect(setTimeoutSpy.mock.calls).toHaveLength(callsAfterFirstRearm);

    await vi.advanceTimersByTimeAsync(239_999);
    const scheduledDelays = setTimeoutSpy.mock.calls.map(
      ([, delay]) => delay ?? 0,
    );
    expect(scheduledDelays).toEqual([60_000, 60_000, 60_000, 60_000, 60_000]);
    expect(
      h.debuggerPort.commands
        .slice(commandCountBeforeStep)
        .map((command) => command.method)
        .filter(
          (method) =>
            method === "Page.stopScreencast" ||
            method === "Page.startScreencast",
        ),
    ).toEqual(["Page.startScreencast"]);
    h.source.stop();
  });

  it("marks a precision-window floor for a restart after the clock passes it", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(100_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    h.frame(100);
    vi.setSystemTime(new Date(99_994));
    vi.setSystemTime(new Date(99_996));
    const commandCountBeforeOlderFrame = h.debuggerPort.commands.length;
    h.frame(99.995);
    expect(h.frames).toHaveLength(1);
    expect(
      h.debuggerPort.commands
        .slice(commandCountBeforeOlderFrame)
        .map((command) => command.method)
        .filter(
          (method) =>
            method === "Page.stopScreencast" ||
            method === "Page.startScreencast",
        ),
    ).toEqual([]);

    await vi.advanceTimersByTimeAsync(6);
    await h.debuggerPort.waitForStarts(2);
    expect(
      h.debuggerPort.commands
        .slice(commandCountBeforeOlderFrame)
        .map((command) => command.method)
        .filter(
          (method) =>
            method === "Page.stopScreencast" ||
            method === "Page.startScreencast",
        ),
    ).toEqual(["Page.stopScreencast", "Page.startScreencast"]);
    h.frame(Date.now() / 1_000);
    expect(h.frames).toHaveLength(2);
    h.source.stop();
  });

  it("refreshes the wall-ahead baseline when a pre-step restart fires", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(100_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    h.frame(100);
    await vi.advanceTimersByTimeAsync(10);
    vi.setSystemTime(new Date(99_750));
    vi.setSystemTime(new Date(99_850));
    h.frame(99.8);
    await h.debuggerPort.waitForStarts(2);

    vi.setSystemTime(new Date(99_860));
    h.frame(99.86);
    vi.setSystemTime(new Date(99_950));
    h.frame(99.9);
    await vi.advanceTimersByTimeAsync(170);
    await h.debuggerPort.waitForStarts(3);

    vi.setSystemTime(new Date(99_900));
    const commandCountBeforeSecondStep = h.debuggerPort.commands.length;
    h.frame(99.9);
    await h.debuggerPort.waitForStarts(4);
    expect(
      h.debuggerPort.commands
        .slice(commandCountBeforeSecondStep)
        .map((command) => command.method)
        .filter(
          (method) =>
            method === "Page.stopScreencast" ||
            method === "Page.startScreencast",
        ),
    ).toEqual(["Page.startScreencast"]);

    await vi.advanceTimersByTimeAsync(230);
    await h.debuggerPort.waitForStarts(5);
    expect(
      h.debuggerPort.commands
        .slice(commandCountBeforeSecondStep)
        .map((command) => command.method)
        .filter(
          (method) =>
            method === "Page.stopScreencast" ||
            method === "Page.startScreencast",
        ),
    ).toEqual([
      "Page.startScreencast",
      "Page.stopScreencast",
      "Page.startScreencast",
    ]);
    h.source.stop();
  });

  it("restarts immediately for a stamp ahead of the clock, then restarts again after it", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(100_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    const commandCountBeforeStep = h.debuggerPort.commands.length;
    h.frame(100.5);
    await h.debuggerPort.waitForStarts(2);
    expect(
      h.debuggerPort.commands
        .slice(commandCountBeforeStep)
        .map((command) => command.method)
        .filter(
          (method) =>
            method === "Page.stopScreencast" ||
            method === "Page.startScreencast",
        ),
    ).toEqual(["Page.startScreencast"]);
    expect(h.frames).toEqual([]);
    h.frame(100);
    expect(h.frames).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(501);
    await h.debuggerPort.waitForStarts(3);
    expect(
      h.debuggerPort.commands
        .slice(commandCountBeforeStep)
        .map((command) => command.method)
        .filter(
          (method) =>
            method === "Page.stopScreencast" ||
            method === "Page.startScreencast",
        ),
    ).toEqual([
      "Page.startScreencast",
      "Page.stopScreencast",
      "Page.startScreencast",
    ]);
    h.source.stop();
  });

  it("cancels the pre-step restart when a fresher frame is accepted", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(100_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    h.frame(100);
    vi.setSystemTime(new Date(99_750));
    const commandCountBeforeStep = h.debuggerPort.commands.length;
    h.frame(99.75);
    await h.debuggerPort.waitForStarts(2);
    vi.setSystemTime(new Date(100_001));
    h.frame(100.001);
    expect(h.frames).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(300);
    expect(
      h.debuggerPort.commands
        .slice(commandCountBeforeStep)
        .map((command) => command.method)
        .filter(
          (method) =>
            method === "Page.stopScreencast" ||
            method === "Page.startScreencast",
        ),
    ).toEqual(["Page.startScreencast"]);
    h.source.stop();
  });

  it("cancels a pending pre-step restart on stop", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(100_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    h.frame(100);
    vi.setSystemTime(new Date(99_750));
    h.frame(99.75);
    await h.debuggerPort.waitForStarts(2);
    // The start answers, so the screencast's session has nothing to wait on.
    await h.debuggerPort.until(() => h.debuggerPort.pending() === 0);
    expect(h.debuggerPort.pending()).toBe(0);
    h.source.stop();
    expect(vi.getTimerCount()).toBe(0);
    const commandCountAfterStop = h.debuggerPort.commands.length;
    await vi.advanceTimersByTimeAsync(300);
    expect(h.debuggerPort.commands).toHaveLength(commandCountAfterStop);
  });

  it("reschedules the pre-step restart when its timer fires before the wall clock", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(100_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    h.frame(100);
    vi.setSystemTime(new Date(99_750));
    const commandCountBeforeStep = h.debuggerPort.commands.length;
    h.frame(99.75);
    await h.debuggerPort.waitForStarts(2);
    h.frame(99.75);

    vi.setSystemTime(new Date(99_000));
    await vi.advanceTimersByTimeAsync(251);
    expect(
      h.debuggerPort.commands
        .slice(commandCountBeforeStep)
        .map((command) => command.method)
        .filter(
          (method) =>
            method === "Page.stopScreencast" ||
            method === "Page.startScreencast",
        ),
    ).toEqual(["Page.startScreencast"]);
    vi.setSystemTime(new Date(100_001));
    await vi.advanceTimersByTimeAsync(1_002);
    await h.debuggerPort.waitForStarts(3);
    expect(
      h.debuggerPort.commands
        .slice(commandCountBeforeStep)
        .map((command) => command.method)
        .filter(
          (method) =>
            method === "Page.stopScreencast" ||
            method === "Page.startScreencast",
        ),
    ).toEqual([
      "Page.startScreencast",
      "Page.stopScreencast",
      "Page.startScreencast",
    ]);
    h.source.stop();
  });

  it("keeps the floor when recovery expires and restarts the screencast", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    h.frame(10);
    h.draw("blocked");
    h.draw("drawing");
    await h.debuggerPort.waitForStarts(2);
    const commandCountBeforeTimeout = h.debuggerPort.commands.length;

    await vi.advanceTimersByTimeAsync(999);
    expect(h.debuggerPort.commands).toHaveLength(commandCountBeforeTimeout);
    await vi.advanceTimersByTimeAsync(1);
    expect(
      h.debuggerPort.commands
        .slice(commandCountBeforeTimeout)
        .map((command) => command.method),
    ).toEqual(["Page.stopScreencast", "Page.startScreencast"]);
    h.frame(9);
    expect(h.frames).toHaveLength(1);
    h.frame(11);
    expect(h.frames).toEqual([
      { dpr: 2, width: 800, height: 600 },
      { dpr: 2, width: 800, height: 600 },
    ]);
    h.source.stop();
  });

  it("resets the floor when the system clock steps behind it", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_000_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();

    h.frame(1_000);
    vi.setSystemTime(new Date(400_000));
    const commandCountBeforeClockStep = h.debuggerPort.commands.length;
    h.frame(400);
    expect(h.frames).toHaveLength(1);
    await h.debuggerPort.waitForStarts(2);
    expect(
      h.debuggerPort.commands
        .slice(commandCountBeforeClockStep)
        .map((command) => command.method)
        .filter(
          (method) =>
            method === "Page.stopScreencast" ||
            method === "Page.startScreencast",
        ),
    ).toEqual(["Page.startScreencast"]);
    vi.setSystemTime(new Date(400_500));
    h.frame(400.5);

    expect(h.frames).toHaveLength(2);
    h.source.stop();
  });

  it("replaces the cast after a wall clock step and ignores its delayed encode", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_000_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    const oldSession = h.debuggerPort.cast();
    h.frame(1_000);
    expect(h.frames).toHaveLength(1);

    vi.setSystemTime(new Date(400_000));
    h.frame(400);
    await h.debuggerPort.waitForStarts(2);
    const newSession = h.debuggerPort.cast();
    expect(newSession).not.toBe(oldSession);

    vi.setSystemTime(new Date(401_000));
    h.frameOn(oldSession, 400.5);
    expect(h.frames).toHaveLength(1);
    h.frameOn(newSession, 401);
    expect(h.frames).toHaveLength(2);
    h.source.stop();
  });

  it("clears a scroll mark when a clock step opens a fresh cast", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_000_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();

    h.frame(1_000);
    expect(h.frames).toHaveLength(1);
    h.source.guestScrolled(false);
    expect(h.source.newestViewGeneration()).toBeNull();

    vi.setSystemTime(new Date(400_000));
    h.frame(400);
    await h.debuggerPort.waitForStarts(2);
    const newSession = h.debuggerPort.cast();

    vi.setSystemTime(new Date(400_500));
    h.frameOn(newSession, 400.5);
    expect(h.frames).toHaveLength(2);
    expect(h.source.newestViewGeneration()).not.toBeNull();
    h.source.stop();
  });

  it("waits past stamp precision before treating a frame as post-scroll", async () => {
    vi.useFakeTimers();
    const timeMs = 1_000_000;
    vi.setSystemTime(new Date(timeMs));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();

    h.frame(timeMs / 1_000);
    expect(h.source.newestViewGeneration()).toBe(0);
    h.source.guestScrolled(false);
    expect(h.source.newestViewGeneration()).toBeNull();

    h.frame(timeMs / 1_000 + 0.0005);
    expect(h.source.newestViewGeneration()).toBeNull();

    vi.setSystemTime(new Date(timeMs + 20));
    h.frame((timeMs + 20) / 1_000);
    expect(h.source.newestViewGeneration()).not.toBeNull();
    h.source.stop();
  });

  it("replaces the cast at gesture end and trusts its first unstamped frame", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_000_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    const oldSession = h.debuggerPort.cast();
    h.frame(1_000);
    expect(h.frames).toHaveLength(1);

    h.source.guestScrolled(true);
    await h.debuggerPort.waitForStarts(2);
    const newSession = h.debuggerPort.cast();
    expect(newSession).not.toBe(oldSession);
    expect(h.debuggerPort.commands).toContainEqual({
      method: "Target.detachFromTarget",
      params: { sessionId: oldSession },
      sessionId: undefined,
    });

    h.frameOn(oldSession, 1_000.02);
    expect(h.frames).toHaveLength(1);
    h.frame(undefined);
    expect(h.frames).toHaveLength(2);
    expect(h.source.newestViewGeneration()).not.toBeNull();
    h.source.stop();
  });

  it("starts a fresh recovery fence when another block interrupts the first", async () => {
    vi.useFakeTimers();
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    h.draw("blocked");
    h.draw("drawing");
    await h.debuggerPort.waitForStarts(2);
    await vi.advanceTimersByTimeAsync(500);

    h.draw("blocked");
    h.draw("drawing");
    await h.debuggerPort.waitForStarts(3);
    const commandCountBeforeRecovery = h.debuggerPort.commands.length;

    await vi.advanceTimersByTimeAsync(500);
    expect(h.debuggerPort.commands).toHaveLength(commandCountBeforeRecovery);
    await vi.advanceTimersByTimeAsync(500);
    expect(
      h.debuggerPort.commands
        .slice(commandCountBeforeRecovery)
        .map((command) => command.method),
    ).toEqual(["Page.stopScreencast", "Page.startScreencast"]);
    h.source.stop();
  });

  it("clears a pending recovery fence when stopped", async () => {
    vi.useFakeTimers();
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    h.draw("blocked");
    h.draw("drawing");
    await h.debuggerPort.waitForStarts(2);
    await h.debuggerPort.until(() => h.debuggerPort.pending() === 0);
    expect(h.debuggerPort.pending()).toBe(0);
    h.source.stop();
    const commandCountAfterStop = h.debuggerPort.commands.length;

    await vi.advanceTimersByTimeAsync(1_000);

    expect(h.debuggerPort.commands).toHaveLength(commandCountAfterStop);
  });

  it("sends no frame while its guest is rescaled, and sends them again afterwards", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(100_000));
    let rescaling = false;
    const h = setup({ isRescaling: () => rescaling });
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    h.frame(100);
    rescaling = true;
    vi.setSystemTime(new Date(100_100));
    h.frame(100.1);
    expect(h.frames).toHaveLength(1);

    rescaling = false;
    vi.setSystemTime(new Date(100_200));
    h.frame(100.2);

    expect(h.frames).toHaveLength(2);
    h.source.stop();
  });

  it("restarts once its guest is rescaled, keeping the newest view current and dropping frames taken before", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(100_000));
    let pageZoom = 1;
    const h = setup({ pageZoom: () => pageZoom });
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    h.frame(100);
    const commandsBefore = h.debuggerPort.commands.length;
    vi.setSystemTime(new Date(100_100));

    // The rescale moved the page zoom, which is no layout change.
    pageZoom = 1.25;
    h.source.rescaled();

    expect(h.source.newestViewGeneration()).toBe(0);
    await h.debuggerPort.waitForStarts(2);
    expect(
      h.debuggerPort.commands
        .slice(commandsBefore)
        .map((command) => command.method)
        .filter(
          (method) =>
            method === "Page.stopScreencast" ||
            method === "Page.startScreencast",
        ),
    ).toEqual(["Page.stopScreencast", "Page.startScreencast"]);
    h.frame(100.05);
    expect(h.frames).toHaveLength(1);
    vi.setSystemTime(new Date(100_200));
    h.frame(100.2);
    expect(h.views).toEqual([0, 1]);
    h.source.stop();
  });

  it.each([
    {
      label: "1 px off the landed size reports the landed size",
      pageZoom: 1,
      landedSize: { width: 412, height: 751 },
      box: { deviceWidth: 413, deviceHeight: 752 },
      reported: { width: 412, height: 751 },
    },
    {
      label: "2 px off the landed size reports what it measured",
      pageZoom: 1,
      landedSize: { width: 412, height: 751 },
      box: { deviceWidth: 414, deviceHeight: 753 },
      reported: { width: 414, height: 753 },
    },
    {
      label: "with no landed size reports its own rounded",
      pageZoom: 1.25,
      landedSize: undefined,
      box: { deviceWidth: 516, deviceHeight: 939 },
      reported: { width: 413, height: 751 },
    },
  ])(
    "a frame whose box measures $label",
    async ({ pageZoom, landedSize, box, reported }) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(100_000));
      const h = setup({ pageZoom: () => pageZoom, landedSize, ...box });
      await h.debuggerPort.waitForStarts(1);
      await h.settle();

      h.frame(100);

      expect(h.frames).toEqual([expect.objectContaining(reported)]);
      h.source.stop();
    },
  );

  it("retires the view on show when the layout is lost, and accepts a later frame at the same zoom as a new view", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(100_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    h.frame(100);
    expect(h.source.newestViewGeneration()).toBe(0);
    vi.setSystemTime(new Date(100_100));

    h.source.layoutLost();

    expect(h.source.newestViewGeneration()).toBeNull();
    await h.debuggerPort.waitForStarts(2);
    vi.setSystemTime(new Date(100_200));
    h.frame(100.2);
    expect(h.views).toEqual([0, 1]);
    expect(h.source.newestViewGeneration()).toBe(1);
    h.source.stop();
  });

  it("takes no layout as lost before it knows a zoom", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(100_000));
    let pageZoom = 1;
    const attach = gate();
    const h = setup({ pageZoom: () => pageZoom, attachGate: attach.promise });

    h.source.layoutLost();

    // The zoom the first frame is checked against is read at the first start.
    pageZoom = 1.25;
    attach.open();
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    h.frame(100);
    expect(h.frames).toHaveLength(1);
    h.source.stop();
  });

  it("leaves nothing running when the layout is lost after stop", async () => {
    vi.useFakeTimers();
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    h.source.stop();
    const commands = h.debuggerPort.commands.length;
    const timers = vi.getTimerCount();

    h.source.layoutLost();

    expect(vi.getTimerCount()).toBe(timers);
    expect(h.debuggerPort.commands).toHaveLength(commands);
  });

  it("drops and restarts on a page zoom change before sending the new viewport", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(100_000));
    let pageZoom = 1;
    const h = setup({
      pageZoom: () => pageZoom,
      deviceWidth: 800,
      deviceHeight: 500,
    });
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    h.frame(100);
    expect(h.source.newestViewGeneration()).toBe(0);
    pageZoom = 1.25;
    const commandCountBeforeZoomFrame = h.debuggerPort.commands.length;
    vi.setSystemTime(new Date(100_100));
    h.frame(100.1);
    expect(h.frames).toEqual([{ dpr: 2, width: 800, height: 500 }]);
    await h.debuggerPort.waitForStarts(2);
    // A frame that saw the zoom retires the view until the restart's frame.
    expect(h.source.newestViewGeneration()).toBeNull();
    expect(
      h.debuggerPort.commands
        .slice(commandCountBeforeZoomFrame)
        .map((command) => command.method)
        .filter(
          (method) =>
            method === "Page.stopScreencast" ||
            method === "Page.startScreencast",
        ),
    ).toEqual(["Page.stopScreencast", "Page.startScreencast"]);
    h.frame(99.9);
    vi.setSystemTime(new Date(100_200));
    h.frame(100.2);
    expect(h.frames).toEqual([
      { dpr: 2, width: 800, height: 500 },
      { dpr: 2, width: 640, height: 400 },
    ]);
    expect(h.views).toEqual([0, 1]);
    expect(h.source.newestViewGeneration()).toBe(1);
    h.source.stop();
  });

  it("retires the view on a zoom change the send reads, even one reverted before any frame, and takes a fresh picture", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(100_000));
    let pageZoom = 1;
    const h = setup({
      pageZoom: () => pageZoom,
      deviceWidth: 800,
      deviceHeight: 500,
    });
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    h.frame(100);
    pageZoom = 1.25;
    expect(h.source.newestViewGeneration()).toBeNull();
    // The page may have moved its content at the passing zoom.
    pageZoom = 1;
    expect(h.source.newestViewGeneration()).toBeNull();
    // An idle page sends nothing on its own: the capture restarts.
    await h.debuggerPort.waitForStarts(2);
    vi.setSystemTime(new Date(100_100));
    h.frame(100.1);
    expect(h.views).toEqual([0, 1]);
    expect(h.source.newestViewGeneration()).toBe(1);
    h.source.stop();
  });

  it("names a fresh view from a zoom restart's frame, even one that maps input as before", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(100_000));
    let pageZoom = 1;
    const h = setup({
      pageZoom: () => pageZoom,
      deviceWidth: 800,
      deviceHeight: 500,
    });
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    h.frame(100);
    pageZoom = 1.25;
    vi.setSystemTime(new Date(100_100));
    h.frameShowing(100.1, { deviceWidth: 1000, deviceHeight: 625 });
    await h.debuggerPort.waitForStarts(2);
    vi.setSystemTime(new Date(100_200));
    // The window grew with the zoom: the same CSS size as before, at a new
    // device size, so the picture waits for the guest's layout.
    h.frameShowing(100.2, { deviceWidth: 1000, deviceHeight: 625 });
    expect(h.frames.map((frame) => frame.width)).toEqual([800]);
    await h.debuggerPort.waitForStarts(3);
    vi.setSystemTime(new Date(100_300));
    h.frameShowing(100.3, { deviceWidth: 1000, deviceHeight: 625 });
    expect(h.frames.map((frame) => frame.width)).toEqual([800, 800]);
    expect(h.views).toEqual([0, 1]);
    expect(h.source.newestViewGeneration()).toBe(1);
    h.source.stop();
  });

  it("forwards a frame once the layout is settled, when page zoom has not changed", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(100_000));
    const h = setup({ deviceWidth: 800, deviceHeight: 500 });
    await h.debuggerPort.waitForStarts(1);
    await h.settle();

    h.frame(100);

    expect(h.frames).toEqual([{ dpr: 2, width: 800, height: 500 }]);
    expect(
      h.debuggerPort.commands.filter(
        (command) => command.method === "Page.stopScreencast",
      ),
    ).toEqual([]);
    h.source.stop();
  });

  it("restarts and drops the first frame when zoom changed after the first start", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(100_000));
    let pageZoom = 1;
    const h = setup({
      pageZoom: () => pageZoom,
      deviceWidth: 800,
      deviceHeight: 500,
    });
    await h.debuggerPort.waitForStarts(1);
    pageZoom = 1.25;
    const commandCountBeforeFrame = h.debuggerPort.commands.length;

    vi.setSystemTime(new Date(100_100));
    h.frame(100.1);
    expect(h.frames).toEqual([]);
    await h.debuggerPort.waitForStarts(2);
    expect(
      h.debuggerPort.commands
        .slice(commandCountBeforeFrame)
        .map((command) => command.method)
        .filter(
          (method) =>
            method === "Page.stopScreencast" ||
            method === "Page.startScreencast",
        ),
    ).toEqual(["Page.stopScreencast", "Page.startScreencast"]);
    h.source.stop();
  });

  it("forwards unstamped frames outside recovery and drops them during recovery", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(100_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    h.frame(undefined);
    expect(h.frames).toHaveLength(1);
    h.draw("blocked");
    h.draw("drawing");
    await h.debuggerPort.waitForStarts(2);

    h.frame(undefined);

    expect(h.frames).toHaveLength(1);
    h.source.stop();
  });

  it("treats zero and non-finite page zoom as 1", async () => {
    for (const pageZoom of [0, Number.NaN]) {
      const h = setup({ pageZoom, deviceWidth: 800, deviceHeight: 500 });
      await waitForScreencastStarts(h.debuggerPort, undefined);
      await h.settle();
      h.frame(1);
      expect(h.frames).toEqual([{ dpr: 2, width: 800, height: 500 }]);
      h.source.stop();
    }
  });

  it("does not start screencast when capture begins while blocked", async () => {
    const h = setup({ drawState: "blocked" });
    await waitForMessageListener(h.debuggerPort);
    expect(
      h.debuggerPort.commands.filter(
        (command) => command.method === "Page.startScreencast",
      ),
    ).toHaveLength(0);
    h.draw("drawing");
    await waitForScreencastStarts(h.debuggerPort, 1);
    h.source.stop();
  });

  it("uses configuration received while blocked when drawing resumes", async () => {
    const h = setup({});
    await waitForScreencastStarts(h.debuggerPort, undefined);
    h.draw("blocked");
    h.source.configure({
      ...params,
      quality: 49,
      maxWidth: 640,
      maxHeight: 480,
    });
    expect(
      h.debuggerPort.commands.filter(
        (command) => command.method === "Page.startScreencast",
      ),
    ).toHaveLength(1);
    h.draw("drawing");
    await waitForScreencastStarts(h.debuggerPort, 2);
    expect(
      h.debuggerPort.commands
        .filter((command) => command.method === "Page.startScreencast")
        .at(-1)?.params,
    ).toMatchObject({ quality: 49, maxWidth: 640, maxHeight: 480 });
    h.source.stop();
  });

  it("drops frames after stopping a screencast and before its replacement starts", async () => {
    const h = setup({});
    await waitForScreencastStarts(h.debuggerPort, undefined);
    await h.settle();
    h.source.configure({ ...params, quality: 50 });
    expect(
      h.debuggerPort.commands.filter(
        (command) => command.method === "Page.stopScreencast",
      ),
    ).toHaveLength(1);
    h.frame(1);
    expect(h.frames).toEqual([]);
    await waitForScreencastStarts(h.debuggerPort, 2);
    h.frame(1);
    expect(h.frames).toHaveLength(1);
    h.source.stop();
  });

  it("stops screencast while an unrelayed JavaScript dialog is open", async () => {
    const h = setup({ dialogsUnrelayed: () => true });
    await waitForScreencastStarts(h.debuggerPort, undefined);
    h.debuggerPort.emit(
      "message",
      {},
      "Page.javascriptDialogOpening",
      {},
      h.debuggerPort.events(),
    );
    expect(
      h.debuggerPort.commands.filter(
        (command) => command.method === "Page.stopScreencast",
      ),
    ).toHaveLength(1);
    h.frame(1);
    expect(h.frames).toEqual([]);
    h.debuggerPort.emit(
      "message",
      {},
      "Page.javascriptDialogClosed",
      {},
      h.debuggerPort.events(),
    );
    expect(h.states).toEqual(["blocked", "drawing", "blocked", "drawing"]);
    expect(
      h.debuggerPort.commands.filter(
        (command) => command.method === "Page.startScreencast",
      ),
    ).toHaveLength(2);
    h.source.stop();
  });

  it("reports capture_failed when the debugger detaches while the guest remains", async () => {
    const h = setup({});
    await waitForScreencastStarts(h.debuggerPort, undefined);
    h.debuggerPort.emit("detach");
    expect(h.failures).toEqual(["capture_failed"]);
    h.source.stop();
  });

  it("fails capture when the renewed debugger attachment cannot be made", async () => {
    const h = setup({});
    await waitForScreencastStarts(h.debuggerPort, undefined);
    h.debuggerPort.failAttachAt = 2;

    h.renew();

    expect(h.debuggerPort.attached).toBe(false);
    expect(h.failures).toEqual(["capture_failed"]);
    h.source.stop();
  });

  it("reports guest_gone when the debugger detaches after guest destruction", async () => {
    let guestGone = false;
    const h = setup({ guestGone: () => guestGone });
    await waitForScreencastStarts(h.debuggerPort, undefined);
    guestGone = true;
    h.debuggerPort.emit("detach");
    expect(h.failures).toEqual(["guest_gone"]);
    h.source.stop();
  });

  it("keeps capture through a renewal on a fresh session of its own, and sends a fresh frame from it", async () => {
    const h = setup({});
    await waitForScreencastStarts(h.debuggerPort, undefined);
    await h.settle();
    const before = h.debuggerPort.commands.length;

    h.renew();

    await waitForScreencastStarts(h.debuggerPort, 2);
    expect(h.failures).toEqual([]);
    expect(h.claimed).toEqual([
      "capture-1",
      "capture-2",
      "capture-3",
      "capture-4",
      "capture-5",
    ]);
    // The old sessions went with the old attachment: nothing to detach.
    expect(
      h.debuggerPort.commands
        .slice(before)
        .map((command) => [command.method, command.sessionId]),
    ).toEqual([
      ["Target.getTargetInfo", undefined],
      ["Target.getTargetInfo", undefined],
      ["Target.attachToTarget", undefined],
      ["Target.attachToTarget", undefined],
      ["Page.enable", "capture-4"],
      ["Page.setLifecycleEventsEnabled", "capture-4"],
      ["Page.startScreencast", "capture-5"],
    ]);
    h.frame(Date.now() / 1_000);
    expect(h.frames).toHaveLength(1);
    h.source.stop();
  });

  it("does nothing when the debugger renews after capture has stopped", async () => {
    const h = setup({});
    await waitForScreencastStarts(h.debuggerPort, undefined);
    h.source.stop();
    const commandCount = h.debuggerPort.commands.length;

    h.renew();

    expect(h.debuggerPort.commands).toHaveLength(commandCount);
    expect(h.failures).toEqual([]);
  });

  it("keeps one navigation generation from a navigation's start to its commit, then gives every frame its own until one is captured after the new document's first paint", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    h.frame(9.99);
    h.frame(9.995);

    h.navigate("start");
    h.frame(9.996);
    h.frame(9.997);
    // The old document is still the one in use; a question to it has to wait.
    expect(h.source.documentGeneration()).toBe(0);
    expect(h.source.settledNavigationGeneration()).toBeNull();
    h.debuggerPort.frameTrees.push(frameTree("next"));
    h.navigate("commit");
    await vi.advanceTimersByTimeAsync(0);
    // Paint holding: the previous document's picture, after the commit.
    h.frame(9.998);
    h.frame(9.999);
    expect(h.generations).toEqual([0, 0, 0, 0, 1, 2]);
    expect(h.source.documentGeneration()).toBeNull();
    expect(h.source.settledNavigationGeneration()).toBeNull();

    vi.setSystemTime(new Date(10_100));
    h.painted("next", "firstPaint");
    await h.debuggerPort.waitForStarts(2);
    // Only the screencast's session is replaced.
    expect(h.debuggerPort.sessions).toEqual([
      "capture-1",
      "capture-2",
      "capture-3",
      "capture-4",
    ]);
    expect(h.debuggerPort.cast()).toBe("capture-4");
    expect(
      h.debuggerPort.commands.findLast(
        (command) => command.method === "Target.detachFromTarget",
      )?.params,
    ).toEqual({ sessionId: "capture-3" });
    // An encode the replaced session still delivers.
    h.frameOn("capture-3", 10.1);
    vi.setSystemTime(new Date(10_200));
    h.frame(10.15);
    h.frame(10.16);
    expect(h.generations).toEqual([0, 0, 0, 0, 1, 2, 3, 3]);
    expect(h.source.settledNavigationGeneration()).toBe(3);
    h.source.stop();
  });

  it("keeps one navigation generation while no navigation starts", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    h.frame(9.99);
    h.painted("other", "firstPaint");
    h.frame(9.995);

    expect(h.generations).toEqual([0, 0]);
    h.source.stop();
  });

  it("waits out paint holding when the committed document's first paint never comes", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    h.navigate("start");
    h.debuggerPort.frameTrees.push(frameTree("next"));
    h.navigate("commit");
    h.navigate("stop");
    await vi.advanceTimersByTimeAsync(0);
    // The previous document's paints settle nothing.
    h.painted("previous", "firstPaint");
    h.painted("previous", "firstContentfulPaint");
    h.painted("next", "load");
    await vi.advanceTimersByTimeAsync(PAINT_HOLDING_LIMIT_MS - 1);
    expect(h.debuggerPort.startsSent()).toBe(1);
    h.frame(14.9);
    h.frame(14.95);

    await vi.advanceTimersByTimeAsync(1);
    await h.debuggerPort.waitForStarts(2);
    vi.setSystemTime(new Date(15_100));
    h.frame(15.05);
    h.frame(15.06);
    expect(h.generations).toEqual([1, 2, 3, 3]);
    h.source.stop();
  });

  it("settles on a first paint that arrives before the guest names its document", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    h.navigate("start");
    const tree = deferredFrameTree("next");
    h.debuggerPort.frameTrees.push(tree.reply);
    h.navigate("commit");
    h.painted("next", "firstContentfulPaint");
    await vi.advanceTimersByTimeAsync(0);
    expect(h.debuggerPort.startsSent()).toBe(1);

    tree.resolve();
    await h.debuggerPort.waitForStarts(2);
    vi.setSystemTime(new Date(10_100));
    h.frame(10.05);
    h.frame(10.06);
    expect(h.generations).toEqual([1, 1]);
    h.source.stop();
  });

  it("settles at once on a first paint the guest told before the commit", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    h.navigate("start");
    h.painted("next", "firstPaint");
    h.debuggerPort.frameTrees.push(frameTree("next"));
    h.navigate("commit");
    // No time passes, so the paint-holding limit settles nothing here.
    await vi.advanceTimersByTimeAsync(0);
    expect(h.debuggerPort.startsSent()).toBe(2);

    vi.setSystemTime(new Date(10_100));
    h.frame(10.05);
    h.frame(10.06);
    expect(h.generations).toEqual([1, 1]);
    expect(h.source.settledNavigationGeneration()).toBe(1);
    h.source.stop();
  });

  it("keeps a paint told before its commit through a frame that settles the document before it", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    h.debuggerPort.frameTrees.push(frameTree("first"));
    h.navigate("commit");
    await vi.advanceTimersByTimeAsync(0);
    h.painted("first", "firstPaint");
    await h.debuggerPort.waitForStarts(2);
    h.navigate("start");
    h.painted("second", "firstPaint");
    vi.setSystemTime(new Date(10_100));
    h.frame(10.05);

    h.debuggerPort.frameTrees.push(frameTree("second"));
    h.navigate("commit");
    await vi.advanceTimersByTimeAsync(0);
    expect(h.debuggerPort.startsSent()).toBe(3);
    h.source.stop();
  });

  it("names the document from the latest commit's query, not an earlier one", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    const late = deferredFrameTree("first");
    h.debuggerPort.frameTrees.push(late.reply, frameTree("second"));
    h.navigate("commit");
    h.navigate("commit");
    await vi.advanceTimersByTimeAsync(0);
    late.resolve();
    await vi.advanceTimersByTimeAsync(0);
    h.painted("first", "firstPaint");
    await vi.advanceTimersByTimeAsync(0);
    h.frame(9.99);
    h.frame(9.995);

    expect(h.generations).toEqual([1, 2]);
    expect(h.debuggerPort.startsSent()).toBe(1);
    h.source.stop();
  });

  it("keeps a committed document's fence through a later navigation that is cancelled", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    h.navigate("start");
    h.debuggerPort.frameTrees.push(frameTree("first"));
    h.navigate("commit");
    await vi.advanceTimersByTimeAsync(0);
    // A second navigation starts and is cancelled while the first
    // document's picture is still held back.
    h.navigate("start");
    h.navigate("stop");
    h.frame(9.99);
    h.frame(9.995);
    expect(h.generations).toEqual([1, 2]);

    vi.setSystemTime(new Date(10_100));
    h.painted("first", "firstPaint");
    await h.debuggerPort.waitForStarts(2);
    vi.setSystemTime(new Date(10_200));
    h.frame(10.15);
    h.frame(10.16);
    expect(h.generations).toEqual([1, 2, 3, 3]);
    h.source.stop();
  });

  it.each([
    {
      events: ["start", "start", "ready", "commit"] as const,
      settled: 1,
    },
    // The second load began after the first was ready, so it is still to come.
    {
      events: ["start", "ready", "start", "commit"] as const,
      settled: null,
    },
  ])(
    "takes a ready navigation to have replaced those before it: after $events and the first paint it names $settled as settled",
    async ({ events, settled }) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(10_000));
      const h = setup({});
      await h.debuggerPort.waitForStarts(1);
      await h.settle();
      h.debuggerPort.frameTrees.push(frameTree("next"));

      for (const event of events) h.navigate(event);
      await vi.advanceTimersByTimeAsync(0);
      h.painted("next", "firstPaint");
      await h.debuggerPort.waitForStarts(2);
      vi.setSystemTime(new Date(10_100));
      h.frame(10.05);

      expect(h.source.documentGeneration()).toBe(1);
      expect(h.source.settledNavigationGeneration()).toBe(settled);
      h.source.stop();
    },
  );

  it("stays settled at a ready navigation when none is outstanding", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    h.frame(9.99);

    h.navigate("ready");

    expect(h.source.settledNavigationGeneration()).toBe(0);
    h.source.stop();
  });

  it("holds one number after an earlier navigation's first paint while a later one is outstanding, unsettled until that one ends", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    h.navigate("start");
    h.navigate("start");
    h.debuggerPort.frameTrees.push(frameTree("first"));
    h.navigate("commit");
    await vi.advanceTimersByTimeAsync(0);
    vi.setSystemTime(new Date(10_100));
    h.painted("first", "firstPaint");
    await h.debuggerPort.waitForStarts(2);
    vi.setSystemTime(new Date(10_200));
    h.frame(10.15);
    h.frame(10.16);
    expect(h.generations).toEqual([1, 1]);
    expect(h.source.documentGeneration()).toBe(1);
    expect(h.source.settledNavigationGeneration()).toBeNull();

    h.debuggerPort.frameTrees.push(frameTree("second"));
    h.navigate("commit");
    await vi.advanceTimersByTimeAsync(0);
    h.frame(10.17);
    vi.setSystemTime(new Date(10_300));
    h.painted("second", "firstContentfulPaint");
    await h.debuggerPort.waitForStarts(3);
    vi.setSystemTime(new Date(10_400));
    h.frame(10.35);
    h.frame(10.36);
    expect(h.generations).toEqual([1, 1, 2, 3, 3]);
    expect(h.source.settledNavigationGeneration()).toBe(3);
    h.source.stop();
  });

  it("gives every frame its own number through a second navigation that starts before the first document has painted, then shares one", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    h.navigate("start");
    h.debuggerPort.frameTrees.push(frameTree("first"));
    h.navigate("commit");
    await vi.advanceTimersByTimeAsync(0);
    h.frame(9.99);
    h.navigate("start");
    h.frame(9.995);
    expect(h.generations).toEqual([1, 2]);
    expect(h.source.documentGeneration()).toBeNull();

    vi.setSystemTime(new Date(10_100));
    h.painted("first", "firstPaint");
    await h.debuggerPort.waitForStarts(2);
    vi.setSystemTime(new Date(10_200));
    h.frame(10.15);
    h.frame(10.16);
    expect(h.generations).toEqual([1, 2, 3, 3]);
    expect(h.source.documentGeneration()).toBe(3);
    expect(h.source.settledNavigationGeneration()).toBeNull();
    h.source.stop();
  });

  it("keeps a recent commit's fence for a capture that starts during a later navigation: the stop lifts the navigation's hold, and frames are each their own generation while the fence is up", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({
      navigation: { outstanding: 1, committedAtMs: performance.now() },
    });
    await h.debuggerPort.waitForStarts(1);
    h.frame(9.98);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.frames).toEqual([]);
    expect(h.debuggerPort.startsSent()).toBe(1);

    h.navigate("stop");
    await h.debuggerPort.waitForStarts(2);
    h.frame(9.99);
    h.frame(9.995);

    expect(h.generations).toEqual([1, 2]);
    h.source.stop();
  });

  it("never takes a frame from a session it replaced, whatever its stamp", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    h.navigate("start");
    h.debuggerPort.frameTrees.push(frameTree("next"));
    h.navigate("commit");
    await vi.advanceTimersByTimeAsync(0);
    vi.setSystemTime(new Date(10_002));
    h.painted("next", "firstPaint");
    await h.debuggerPort.waitForStarts(2);
    vi.setSystemTime(new Date(10_006));
    h.frame(10.006);
    // An encode the old session queued while the clock briefly read ahead,
    // delivered once the clock has passed its stamp.
    vi.setSystemTime(new Date(10_055));
    h.frameOn("capture-2", 10.05);
    h.frame(10.054);

    expect(h.generations).toEqual([1, 1]);
    h.source.stop();
  });

  it("stabilizes on the fresh session's first frame, so an idle page needs no more", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    h.navigate("start");
    h.debuggerPort.frameTrees.push(frameTree("next"));
    h.navigate("commit");
    await vi.advanceTimersByTimeAsync(0);
    h.frame(9.99);
    h.painted("next", "firstPaint");
    await h.debuggerPort.waitForStarts(2);
    h.frame(9.995);
    await vi.advanceTimersByTimeAsync(PAINT_HOLDING_LIMIT_MS);
    vi.setSystemTime(new Date(20_000));
    h.frame(19.99);

    expect(h.generations).toEqual([1, 2, 2]);
    expect(h.debuggerPort.sessions).toEqual([
      "capture-1",
      "capture-2",
      "capture-3",
      "capture-4",
    ]);
    h.source.stop();
  });

  it("begins a navigation at a commit whose start it missed", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    h.frame(9.99);
    h.navigate("commit");
    h.frame(9.995);
    h.frame(9.996);

    expect(h.generations).toEqual([0, 1, 2]);
    h.source.stop();
  });

  it("ends a navigation that stops without committing, such as a 204, under the number it had and with nothing restarted", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    h.frame(10);
    const commandsBeforeNavigation = h.debuggerPort.commands.length;

    h.navigate("start");
    h.frame(10.001);
    expect(h.source.documentGeneration()).toBe(0);
    expect(h.source.settledNavigationGeneration()).toBeNull();
    h.navigate("stop");
    // Settled by the stop itself: a page that does not repaint sends no frame.
    expect(h.source.settledNavigationGeneration()).toBe(0);

    await vi.advanceTimersByTimeAsync(PAINT_HOLDING_LIMIT_MS);
    expect(
      h.debuggerPort.commands
        .slice(commandsBeforeNavigation)
        .filter(
          ({ method }) =>
            method === "Page.stopScreencast" ||
            method === "Page.startScreencast",
        ),
    ).toEqual([]);
    h.frame(10.002);
    expect(h.generations).toEqual([0, 0, 0]);
    h.source.stop();
  });

  it("lets a committed navigation fence replace the cast after stop", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    const cast = h.debuggerPort.cast();
    h.navigate("start");
    h.debuggerPort.frameTrees.push(frameTree("next"));
    h.navigate("commit");
    await vi.advanceTimersByTimeAsync(0);

    const commandsBeforeStop = h.debuggerPort.commands.length;
    h.navigate("stop");
    expect(
      h.debuggerPort.commands
        .slice(commandsBeforeStop)
        .filter(
          ({ method }) =>
            method === "Page.stopScreencast" ||
            method === "Page.startScreencast",
        ),
    ).toEqual([]);
    expect(h.debuggerPort.cast()).toBe(cast);

    await vi.advanceTimersByTimeAsync(PAINT_HOLDING_LIMIT_MS);
    await h.debuggerPort.waitForStarts(2);
    expect(h.debuggerPort.cast()).not.toBe(cast);
    h.source.stop();
  });

  it("holds a capture that starts during a navigation in flight until it stops, then sends frames of one generation", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({ navigation: { outstanding: 1, committedAtMs: null } });
    await h.debuggerPort.waitForStarts(1);
    h.frame(9.98);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.frames).toEqual([]);
    expect(h.debuggerPort.startsSent()).toBe(1);
    expect(h.source.settledNavigationGeneration()).toBeNull();

    h.navigate("stop");
    await h.debuggerPort.waitForStarts(2);
    h.frame(9.99);
    h.frame(9.995);

    expect(h.generations).toEqual([0, 0]);
    expect(h.source.settledNavigationGeneration()).toBe(0);
    h.source.stop();
  });

  it("holds a capture that starts during a navigation in flight through its commit, naming the old document until then", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({ navigation: { outstanding: 1, committedAtMs: null } });
    await h.debuggerPort.waitForStarts(1);
    h.frame(9.98);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.frames).toEqual([]);
    expect(h.source.documentGeneration()).toBe(0);
    expect(h.source.settledNavigationGeneration()).toBeNull();

    h.debuggerPort.frameTrees.push(frameTree("next"));
    h.navigate("commit");
    await vi.advanceTimersByTimeAsync(0);
    expect(h.source.documentGeneration()).toBeNull();
    expect(h.debuggerPort.startsSent()).toBe(1);

    vi.setSystemTime(new Date(10_100));
    h.painted("next", "firstPaint");
    await h.debuggerPort.waitForStarts(2);
    h.frame(10.05);
    h.frame(10.06);
    expect(h.generations).toEqual([1, 1]);
    expect(h.source.settledNavigationGeneration()).toBe(1);
    h.source.stop();
  });

  it("holds a capture that starts just after a commit only for its layout probe, and settles its generations when the probe finds the document painted", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({
      navigation: {
        outstanding: 0,
        committedAtMs: performance.now() - (PAINT_HOLDING_LIMIT_MS - 1_000),
      },
    });
    h.debuggerPort.evaluateValues.push(true);
    await h.debuggerPort.waitForStarts(1);
    h.frame(9.98);
    expect(h.frames).toEqual([]);

    await h.debuggerPort.waitForStarts(2);
    h.frame(9.99);

    expect(h.frames).toHaveLength(1);
    expect(h.invalidations).toHaveLength(1);
    expect(h.source.settledNavigationGeneration()).not.toBeNull();
    h.source.stop();
  });

  it("holds a capture that starts just after a commit only for its layout probe, and leaves its generations unsettled until the document's first paint when the probe finds none", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({
      navigation: {
        outstanding: 0,
        committedAtMs: performance.now() - (PAINT_HOLDING_LIMIT_MS - 1_000),
      },
    });
    h.debuggerPort.frameTrees.push(frameTree("next"));
    h.debuggerPort.evaluateValues.push(false);
    await h.debuggerPort.waitForStarts(1);
    h.frame(9.98);
    expect(h.frames).toEqual([]);

    await h.debuggerPort.waitForStarts(2);
    h.frame(9.99);
    h.frame(9.995);

    expect(h.frames).toHaveLength(2);
    expect(h.generations).toEqual([1, 2]);
    expect(h.source.settledNavigationGeneration()).toBeNull();

    h.painted("next", "firstPaint");
    await h.debuggerPort.waitForStarts(3);
    h.frame(10.01);
    expect(h.source.settledNavigationGeneration()).not.toBeNull();
    h.source.stop();
  });

  it("ignores a start rejected on a screencast session Chromium has since replaced, while the debugger stays attached", async () => {
    const h = setup({});
    await waitForScreencastStarts(h.debuggerPort, undefined);
    await h.settle();
    const deferredStart = h.debuggerPort.deferNextStart();
    h.source.configure({ ...params, maxFramesPerSecond: 20 });
    await waitForScreencastStarts(h.debuggerPort, 2);

    h.endSession("capture-3");
    await waitForScreencastStarts(h.debuggerPort, 3);
    expect(h.debuggerPort.cast()).toBe("capture-4");
    deferredStart.reject(new Error("the session is gone"));
    await expect(deferredStart.promise).rejects.toThrow("the session is gone");
    await h.debuggerPort.until(() => h.debuggerPort.pending() === 0);
    expect(h.debuggerPort.pending()).toBe(0);
    h.frame(Date.now() / 1_000);

    expect(h.debuggerPort.attached).toBe(true);
    expect(h.failures).toEqual([]);
    expect(h.frames).toHaveLength(1);
    h.source.stop();
  });

  it("keeps an unrelayed dialog's block across a screencast session replaced by a navigation", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({ dialogsUnrelayed: () => true });
    await h.debuggerPort.waitForStarts(1);
    h.navigate("start");
    h.debuggerPort.frameTrees.push(frameTree("next"));
    h.navigate("commit");
    await vi.advanceTimersByTimeAsync(0);
    h.debuggerPort.emit(
      "message",
      {},
      "Page.javascriptDialogOpening",
      {},
      "capture-1",
    );
    h.painted("next", "firstPaint");
    await vi.advanceTimersByTimeAsync(0);
    expect(h.debuggerPort.sessions).toEqual([
      "capture-1",
      "capture-2",
      "capture-3",
    ]);
    // The fresh screencast session starts nothing while the box is up.
    expect(
      h.debuggerPort.commands.filter(
        (command) => command.method === "Page.startScreencast",
      ),
    ).toHaveLength(1);
    h.frameOn("capture-3", 10);
    expect(h.frames).toEqual([]);

    h.debuggerPort.emit(
      "message",
      {},
      "Page.javascriptDialogClosed",
      {},
      "capture-1",
    );
    expect(h.states).toEqual(["blocked", "drawing", "blocked", "drawing"]);
    expect(h.debuggerPort.cast()).toBe("capture-3");
    h.source.stop();
  });

  it("detaches a replaced screencast session only once its start has answered, and sends it nothing more", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    const deferredStart = h.debuggerPort.deferNextStart();
    await h.debuggerPort.waitForStarts(1);
    h.navigate("start");
    h.debuggerPort.frameTrees.push(frameTree("next"));
    h.navigate("commit");
    await vi.advanceTimersByTimeAsync(0);
    h.painted("next", "firstPaint");
    await h.debuggerPort.waitForStarts(2);
    expect(h.debuggerPort.cast()).toBe("capture-3");
    const sentBefore = h.debuggerPort.commands.length;
    h.frameOn("capture-2", 10);
    expect(h.detached()).toEqual([]);

    deferredStart.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.detached()).toEqual(["capture-2"]);
    expect(
      h.debuggerPort.commands
        .slice(sentBefore)
        .filter((command) => command.sessionId === "capture-2"),
    ).toEqual([]);
    expect(h.frames).toEqual([]);
    h.source.stop();
  });

  it("detaches a session whose renderer never answers once the retirement limit passes", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await vi.advanceTimersByTimeAsync(0);
    // A frame-tree query the renderer never answers, on the events session.
    h.debuggerPort.frameTrees.push(new Promise<unknown>(() => undefined));
    h.navigate("commit");
    await vi.advanceTimersByTimeAsync(0);
    h.source.stop();
    expect(h.detached()).toEqual(["capture-2"]);

    await vi.advanceTimersByTimeAsync(RETIRE_WAIT_MAX_MS - 1);
    expect(h.detached()).toEqual(["capture-2"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.detached()).toEqual(["capture-2", "capture-1"]);
  });

  it("sends nothing for a retiring session the debugger's renewal took with it", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    const deferredStart = h.debuggerPort.deferNextStart();
    await h.debuggerPort.waitForStarts(1);
    h.navigate("start");
    h.debuggerPort.frameTrees.push(frameTree("next"));
    h.navigate("commit");
    await vi.advanceTimersByTimeAsync(0);
    h.painted("next", "firstPaint");
    await h.debuggerPort.waitForStarts(2);

    h.renew();
    deferredStart.reject(new Error("the debugger detached"));
    await vi.advanceTimersByTimeAsync(RETIRE_WAIT_MAX_MS);

    expect(h.detached()).toEqual([]);
    expect(h.failures).toEqual([]);
    h.source.stop();
  });

  it("names a document committed while its events session was still attaching", async () => {
    let open!: () => void;
    const debuggerGate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const h = setup({ attachGate: debuggerGate });
    await h.debuggerPort.until(
      () =>
        h.debuggerPort.commands.filter(
          (command) => command.method === "Target.attachToTarget",
        ).length >= 2,
    );
    expect(
      h.debuggerPort.commands.filter(
        (command) => command.method === "Target.attachToTarget",
      ),
    ).toHaveLength(2);
    h.navigate("start");
    h.debuggerPort.frameTrees.push(frameTree("next"));
    h.navigate("commit");
    h.debuggerPort.attachGate = null;
    open();
    await waitForScreencastStarts(h.debuggerPort, undefined);
    await h.debuggerPort.until(() => h.debuggerPort.pending() === 0);
    expect(h.debuggerPort.pending()).toBe(0);
    expect(
      h.debuggerPort.commands.filter(
        (command) => command.method === "Page.getFrameTree",
      ),
    ).toEqual([
      { method: "Page.getFrameTree", params: {}, sessionId: "capture-1" },
    ]);

    h.painted("next", "firstPaint");
    await waitForScreencastStarts(h.debuggerPort, 2);
    expect(h.debuggerPort.cast()).toBe("capture-3");
    h.source.stop();
  });

  it("forgets a retiring session Chromium ends on its own, detaching nothing for it", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    const deferredStart = h.debuggerPort.deferNextStart();
    await h.debuggerPort.waitForStarts(1);
    h.navigate("start");
    h.debuggerPort.frameTrees.push(frameTree("next"));
    h.navigate("commit");
    await vi.advanceTimersByTimeAsync(0);
    h.painted("next", "firstPaint");
    await h.debuggerPort.waitForStarts(2);

    h.endSession("capture-2");
    await vi.advanceTimersByTimeAsync(RETIRE_WAIT_MAX_MS);
    expect(h.detached()).toEqual([]);
    deferredStart.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.detached()).toEqual([]);
    expect(h.debuggerPort.cast()).toBe("capture-3");
    h.source.stop();
  });

  it("detaches a session accepted just before a failure stops the capture, and sends nothing on it after the stop", async () => {
    const opening = gate();
    const h = setup({
      attachGate: opening.promise,
      failTargetAttachAt: 2,
      stopOnFailure: true,
    });
    await h.debuggerPort.until(
      () =>
        h.debuggerPort.commands.filter(
          (command) => command.method === "Target.attachToTarget",
        ).length >= 2,
    );
    expect(
      h.debuggerPort.commands.filter(
        (command) => command.method === "Target.attachToTarget",
      ),
    ).toHaveLength(2);
    opening.open();

    await h.debuggerPort.until(
      () =>
        h.debuggerPort.commands.filter(
          (command) => command.method === "Target.detachFromTarget",
        ).length >= 1,
    );
    expect(h.detached()).toEqual(["capture-1"]);
    await h.debuggerPort.until(() => h.debuggerPort.pending() === 0);
    expect(h.debuggerPort.pending()).toBe(0);
    expect(h.failures).toEqual(["capture_failed"]);
    expect(
      h.sentAfterStop().filter((command) => command.sessionId !== undefined),
    ).toEqual([]);
  });

  it("reads blocked under unrelayed dialogs until its events session proves no dialog is up", async () => {
    const enabling = gate();
    const h = setup({
      dialogsUnrelayed: () => true,
      enableGate: enabling.promise,
    });
    await h.debuggerPort.until(() => h.debuggerPort.sessions.length === 2);
    expect(h.debuggerPort.sessions).toHaveLength(2);
    await h.debuggerPort.until(
      () =>
        h.debuggerPort.commands.filter(
          (command) => command.method === "Page.enable",
        ).length >= 1,
    );
    expect(
      h.debuggerPort.commands.filter(({ method }) => method === "Page.enable"),
    ).toHaveLength(1);
    expect(h.states).toEqual(["blocked"]);
    expect(
      h.debuggerPort.commands.filter(
        (command) => command.method === "Page.startScreencast",
      ),
    ).toEqual([]);

    enabling.open();
    await waitForScreencastStarts(h.debuggerPort, undefined);
    expect(h.states).toEqual(["blocked", "drawing"]);
    expect(h.debuggerPort.cast()).toBe("capture-2");
    h.source.stop();
  });

  it("reads blocked from the loss of its events session until the fresh one proves no dialog is up", async () => {
    const h = setup({ dialogsUnrelayed: () => true });
    await waitForScreencastStarts(h.debuggerPort, undefined);
    const enabling = gate();
    h.debuggerPort.enableGate = enabling.promise;

    // A dialog may open, or close, while no events session is there to say.
    h.endSession("capture-1");
    expect(h.states).toEqual(["blocked", "drawing", "blocked"]);
    await h.debuggerPort.until(() => h.debuggerPort.events() === "capture-3");
    expect(h.debuggerPort.events()).toBe("capture-3");
    h.frame(Date.now() / 1_000);
    expect(h.frames).toEqual([]);

    enabling.open();
    await waitForScreencastStarts(h.debuggerPort, 2);
    expect(h.states).toEqual(["blocked", "drawing", "blocked", "drawing"]);
    h.source.stop();
  });

  it("reads blocked through a debugger renewal until the fresh events session proves no dialog is up", async () => {
    const h = setup({ dialogsUnrelayed: () => true });
    await waitForScreencastStarts(h.debuggerPort, undefined);
    const enabling = gate();
    h.debuggerPort.enableGate = enabling.promise;

    h.renew();
    expect(h.states).toEqual(["blocked", "drawing", "blocked"]);
    await h.debuggerPort.until(() => h.debuggerPort.events() === "capture-3");
    expect(h.debuggerPort.events()).toBe("capture-3");
    expect(
      h.debuggerPort.commands.filter(
        (command) => command.method === "Page.startScreencast",
      ),
    ).toHaveLength(1);

    enabling.open();
    await waitForScreencastStarts(h.debuggerPort, 2);
    expect(h.states).toEqual(["blocked", "drawing", "blocked", "drawing"]);
    expect(h.failures).toEqual([]);
    h.source.stop();
  });

  it("keeps a dialog the fresh events session reports open through its enable answer, until the close", async () => {
    const h = setup({ dialogsUnrelayed: () => true });
    await waitForScreencastStarts(h.debuggerPort, undefined);
    const enabling = gate();
    h.debuggerPort.enableGate = enabling.promise;
    h.endSession("capture-1");
    await h.debuggerPort.until(() => h.debuggerPort.events() === "capture-3");
    expect(h.debuggerPort.events()).toBe("capture-3");

    dialogEvent(h.debuggerPort, "Page.javascriptDialogOpening", "capture-3");
    enabling.open();
    await h.debuggerPort.until(() => h.debuggerPort.pending() === 0);
    expect(h.debuggerPort.pending()).toBe(0);
    expect(h.states).toEqual(["blocked", "drawing", "blocked"]);

    dialogEvent(h.debuggerPort, "Page.javascriptDialogClosed", "capture-3");
    expect(h.states).toEqual(["blocked", "drawing", "blocked", "drawing"]);
    h.source.stop();
  });

  it("replaces an idle screencast session at a settle with one attach, and arms no recovery", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    h.navigate("start");
    h.debuggerPort.frameTrees.push(frameTree("next"));
    h.navigate("commit");
    await vi.advanceTimersByTimeAsync(0);
    h.painted("next", "firstPaint");
    await h.debuggerPort.waitForStarts(2);
    await vi.advanceTimersByTimeAsync(RECOVERY_FENCE_MS);

    expect(h.debuggerPort.sessions).toEqual([
      "capture-1",
      "capture-2",
      "capture-3",
    ]);
    expect(
      h.debuggerPort.commands
        .filter(
          (command) =>
            command.method === "Page.startScreencast" ||
            command.method === "Page.stopScreencast",
        )
        .map((command) => [command.method, command.sessionId]),
    ).toEqual([
      ["Page.startScreencast", "capture-2"],
      ["Page.startScreencast", "capture-3"],
    ]);
    h.source.stop();
  });

  it("takes no proof from an enable answer that lands after its events session was replaced", async () => {
    const answering = gate();
    const h = setup({
      dialogsUnrelayed: () => true,
      enableGate: answering.promise,
    });
    await h.debuggerPort.until(
      () =>
        h.debuggerPort.commands.filter(
          (command) => command.method === "Page.enable",
        ).length >= 1,
    );
    expect(
      h.debuggerPort.commands.filter(({ method }) => method === "Page.enable"),
    ).toHaveLength(1);
    const replacing = gate();
    h.debuggerPort.enableGate = replacing.promise;

    // The old enable is answered, and its session ends before the answer's
    // continuation runs.
    answering.open();
    h.endSession("capture-1");
    await h.debuggerPort.until(() => h.debuggerPort.events() === "capture-3");
    expect(h.debuggerPort.events()).toBe("capture-3");
    await h.debuggerPort.until(
      () =>
        h.debuggerPort.commands.filter(
          (command) => command.method === "Page.enable",
        ).length >= 2,
    );
    expect(
      h.debuggerPort.commands.filter(({ method }) => method === "Page.enable"),
    ).toHaveLength(2);
    expect(h.states).toEqual(["blocked"]);
    expect(
      h.debuggerPort.commands.filter(
        (command) => command.method === "Page.startScreencast",
      ),
    ).toEqual([]);

    replacing.open();
    await waitForScreencastStarts(h.debuggerPort, undefined);
    expect(h.states).toEqual(["blocked", "drawing"]);
    h.source.stop();
  });

  it("fails the capture when its events session refuses to enable, rather than staying blocked", async () => {
    const refusing = failingGate();
    const h = setup({
      dialogsUnrelayed: () => true,
      enableGate: refusing.promise,
    });
    await h.debuggerPort.until(
      () =>
        h.debuggerPort.commands.filter(
          (command) => command.method === "Page.enable",
        ).length >= 1,
    );
    expect(
      h.debuggerPort.commands.filter(({ method }) => method === "Page.enable"),
    ).toHaveLength(1);

    refusing.fail(new Error("enable refused"));
    await expect(h.waitForFailure()).resolves.toBe("capture_failed");
    expect(h.failures).toEqual(["capture_failed"]);
    h.source.stop();
  });

  it("ignores an enable refused on an events session it has since replaced", async () => {
    const refusing = failingGate();
    const h = setup({
      dialogsUnrelayed: () => true,
      enableGate: refusing.promise,
    });
    await h.debuggerPort.until(
      () =>
        h.debuggerPort.commands.filter(
          (command) => command.method === "Page.enable",
        ).length >= 1,
    );
    expect(
      h.debuggerPort.commands.filter(({ method }) => method === "Page.enable"),
    ).toHaveLength(1);
    h.debuggerPort.enableGate = null;
    h.endSession("capture-1");
    await waitForScreencastStarts(h.debuggerPort, undefined);

    refusing.fail(new Error("the session is gone"));
    await h.debuggerPort.until(() => h.debuggerPort.pending() === 0);
    expect(h.debuggerPort.pending()).toBe(0);
    expect(h.failures).toEqual([]);
    expect(h.states).toEqual(["blocked", "drawing"]);
    h.source.stop();
  });

  it("ignores an enable a debugger renewal rejects", async () => {
    const refusing = failingGate();
    const h = setup({
      dialogsUnrelayed: () => true,
      enableGate: refusing.promise,
    });
    await h.debuggerPort.until(
      () =>
        h.debuggerPort.commands.filter(
          (command) => command.method === "Page.enable",
        ).length >= 1,
    );
    expect(
      h.debuggerPort.commands.filter(({ method }) => method === "Page.enable"),
    ).toHaveLength(1);
    h.debuggerPort.enableGate = null;

    // Electron rejects every command in flight when the renewal detaches.
    h.renew();
    refusing.fail(new Error("the debugger detached"));
    await waitForScreencastStarts(h.debuggerPort, undefined);
    await h.debuggerPort.until(() => h.debuggerPort.pending() === 0);
    expect(h.debuggerPort.pending()).toBe(0);
    expect(h.failures).toEqual([]);
    expect(h.debuggerPort.events()).toBe("capture-3");
    h.source.stop();
  });

  it("names a settled navigation generation only while no navigation can change the document", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    h.frame(9.99);
    expect(h.source.settledNavigationGeneration()).toBe(0);

    h.navigate("start");
    expect(h.source.settledNavigationGeneration()).toBeNull();
    h.debuggerPort.frameTrees.push(frameTree("next"));
    h.navigate("commit");
    await vi.advanceTimersByTimeAsync(0);
    h.frame(9.995);
    expect(h.source.settledNavigationGeneration()).toBeNull();
    h.painted("next", "firstPaint");
    await h.debuggerPort.waitForStarts(2);
    // Settled, but no frame has shown the new document yet.
    expect(h.source.settledNavigationGeneration()).toBeNull();

    vi.setSystemTime(new Date(10_100));
    h.frame(10.05);
    expect(h.generations).toEqual([0, 1, 2]);
    expect(h.source.settledNavigationGeneration()).toBe(2);

    h.source.stop();
    expect(h.source.settledNavigationGeneration()).toBeNull();
  });

  it("names each frame's view: a repaint in place keeps it, and anything input maps through moves it", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    expect(h.source.newestViewGeneration()).toBeNull();
    h.frame(9.9);
    expect(h.source.newestViewGeneration()).toBe(0);
    // A repaint in place: only the timestamp differs.
    h.frame(9.91);
    h.frameShowing(9.92, { scrollOffsetY: 40 });
    h.frameShowing(9.93, { scrollOffsetY: 40 });
    h.frameShowing(9.94, { scrollOffsetX: 5, scrollOffsetY: 40 });
    // Back where it started is still a move.
    h.frame(9.95);
    h.frameShowing(9.96, { pageScaleFactor: 2 });
    h.frameShowing(9.97, { offsetTop: 10 });
    // Input maps through the CSS size, so a sub-pixel change that rounds to
    // the same size keeps the view, unless it rescales the offset.
    h.frameShowing(9.98, { offsetTop: 10, deviceHeight: 600.4 });
    h.frameShowing(9.985, { deviceHeight: 600.4 });
    h.frameShowing(9.99, { deviceHeight: 600.45 });
    expect(h.views).toEqual([0, 0, 1, 1, 2, 3, 4, 5, 6, 7, 7]);
    // A new device size waits for the guest's layout and a fresh cast
    // session, whose first frame is a new view; a further change does again.
    h.frameShowing(9.991, { deviceWidth: 700.4 });
    expect(h.views).toHaveLength(11);
    await h.debuggerPort.waitForStarts(2);
    h.frameShowing(9.9915, { deviceWidth: 700.4 });
    h.frameShowing(9.992, { deviceWidth: 700.4, deviceHeight: 500.2 });
    expect(h.views).toHaveLength(12);
    await h.debuggerPort.waitForStarts(3);
    h.frameShowing(9.9925, { deviceWidth: 700.4, deviceHeight: 500.2 });
    expect(h.views).toEqual([0, 0, 1, 1, 2, 3, 4, 5, 6, 7, 7, 8, 9]);
    expect(h.source.newestViewGeneration()).toBe(9);

    // A navigation moves it from its commit, even where the picture is the same.
    h.navigate("start");
    h.frameShowing(9.993, { deviceWidth: 700.4, deviceHeight: 500.2 });
    expect(h.views.at(-1)).toBe(9);
    h.navigate("commit");
    h.frameShowing(9.994, { deviceWidth: 700.4, deviceHeight: 500.2 });
    expect(h.views.at(-1)).toBe(10);
    expect(h.source.newestViewGeneration()).toBe(10);

    h.source.stop();
    expect(h.source.newestViewGeneration()).toBeNull();
  });

  describe("a frame of another device size waits for the guest's layout", () => {
    function evaluates(h: {
      readonly debuggerPort: FakeDebugger;
    }): FakeDebugger["commands"] {
      return h.debuggerPort.evaluatesSent();
    }

    /** The capture showing an 800x500 picture, a probe's answer still to come. */
    async function showing800x500(options: SetupOptions) {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(10_000));
      const h = setup({ deviceWidth: 800, deviceHeight: 500, ...options });
      await h.debuggerPort.waitForStarts(1);
      await h.settle();
      h.frame(9.9);
      expect(h.frames).toEqual([{ dpr: 2, width: 800, height: 500 }]);
      return h;
    }

    it("holds every frame until the guest has committed the layout, then repaints a fresh cast session and sends its first frame as a new view", async () => {
      const h = await showing800x500({ textFocusReady: () => undefined });
      h.debuggerPort.emit(
        "message",
        {},
        "Runtime.bindingCalled",
        {
          name: BROWSER_DOCUMENT_SCOPE_BINDING,
          payload: JSON.stringify({
            documentToken: "document-1",
            editable: true,
            revision: 1,
            lastNonEditableRevision: null,
            targetToken: null,
          }),
          executionContextId: 5,
        },
        h.debuggerPort.events(),
      );
      const commit = gate();
      h.debuggerPort.evaluateGates.push(commit.promise);

      h.frameShowing(9.91, { deviceWidth: 800, deviceHeight: 600 });
      h.frameShowing(9.92, { deviceWidth: 800, deviceHeight: 600 });

      expect(h.frames).toHaveLength(1);
      expect(evaluates(h)).toHaveLength(1);
      expect(evaluates(h)[0]).toMatchObject({
        sessionId: h.debuggerPort.events(),
        params: { awaitPromise: true, contextId: 5 },
      });
      expect(h.debuggerPort.sessions).toEqual([
        "capture-1",
        "capture-2",
        "capture-3",
      ]);
      expect(h.invalidations).toEqual([]);

      commit.open();
      await h.debuggerPort.waitForStarts(2);

      expect(h.debuggerPort.sessions).toEqual([
        "capture-1",
        "capture-2",
        "capture-3",
        "capture-4",
      ]);
      expect(h.invalidations).toHaveLength(1);
      const commands = h.debuggerPort.commands;
      const attached = commands.findLastIndex(
        (command) => command.method === "Target.attachToTarget",
      );
      const started = commands.findLastIndex(
        (command) => command.method === "Page.startScreencast",
      );
      expect(commands[started]?.sessionId).toBe("capture-4");
      expect(attached).toBeLessThan(h.invalidations[0] ?? -1);
      expect(h.invalidations[0] ?? Number.MAX_SAFE_INTEGER).toBeLessThanOrEqual(
        started,
      );

      // The retired session's frames are not the capture's.
      h.frameOn("capture-3", 9.93);
      expect(h.frames).toHaveLength(1);

      h.frameShowing(9.94, { deviceWidth: 800, deviceHeight: 600 });
      expect(h.frames).toEqual([
        { dpr: 2, width: 800, height: 500 },
        { dpr: 2, width: 800, height: 600 },
      ]);
      expect(h.views).toEqual([0, 1]);
      expect(h.source.newestViewGeneration()).toBe(1);
      h.source.stop();
    });

    it("probes again for a size that changes while the guest draws, and opens one fresh session after the last answer", async () => {
      const h = await showing800x500({});
      const first = gate();
      const second = gate();
      h.debuggerPort.evaluateGates.push(first.promise, second.promise);

      h.frameShowing(9.91, { deviceWidth: 800, deviceHeight: 600 });
      h.frameShowing(9.92, { deviceWidth: 700, deviceHeight: 600 });
      expect(evaluates(h)).toHaveLength(1);
      expect(evaluates(h)[0]?.params).not.toHaveProperty("contextId");

      first.open();
      await h.debuggerPort.until(() => evaluates(h).length === 2);
      expect(h.debuggerPort.sessions).toEqual([
        "capture-1",
        "capture-2",
        "capture-3",
      ]);
      expect(h.invalidations).toEqual([]);
      expect(h.frames).toHaveLength(1);

      second.open();
      await h.debuggerPort.waitForStarts(2);
      expect(h.debuggerPort.sessions).toEqual([
        "capture-1",
        "capture-2",
        "capture-3",
        "capture-4",
      ]);
      expect(h.invalidations).toHaveLength(1);

      h.frameShowing(9.93, { deviceWidth: 700, deviceHeight: 600 });
      expect(h.frames.map((frame) => frame.width)).toEqual([800, 700]);
      h.source.stop();
    });

    it("still opens the fresh session when the probe fails, so the wait never outlives its probe", async () => {
      const h = await showing800x500({});
      const probe = failingGate();
      h.debuggerPort.evaluateGates.push(probe.promise);

      h.frameShowing(9.91, { deviceWidth: 800, deviceHeight: 600 });
      expect(h.frames).toHaveLength(1);
      probe.fail(new Error("evaluate failed"));
      await h.debuggerPort.waitForStarts(2);

      expect(h.invalidations).toHaveLength(1);
      expect(h.failures).toEqual([]);
      h.frameShowing(9.92, { deviceWidth: 800, deviceHeight: 600 });
      expect(h.frames.map((frame) => frame.height)).toEqual([500, 600]);
      h.source.stop();
    });

    const GROWN = { deviceWidth: 800, deviceHeight: 600 };

    /** Lets what an answer set going finish. */
    async function settleAnswers(h: {
      readonly debuggerPort: FakeDebugger;
    }): Promise<void> {
      await h.debuggerPort.until(() => h.debuggerPort.pending() === 0);
      await vi.advanceTimersByTimeAsync(0);
    }

    function attaches(h: { readonly debuggerPort: FakeDebugger }): number {
      return h.debuggerPort.commands.filter(
        (command) => command.method === "Target.attachToTarget",
      ).length;
    }

    it("lifts the hold when the events session ends with the probe unanswered, and ignores the probe's late answer", async () => {
      const h = await showing800x500({});
      const probe = gate();
      h.debuggerPort.evaluateGates.push(probe.promise);
      h.frameShowing(9.91, GROWN);
      expect(h.frames).toHaveLength(1);
      const events = h.debuggerPort.events();

      h.endSession(events);
      await h.debuggerPort.waitForStarts(2);
      await h.debuggerPort.until(() => h.debuggerPort.events() !== events);

      expect(h.debuggerPort.sessions).toHaveLength(5);
      expect(h.invalidations).toHaveLength(1);
      expect(h.invalidations[0]).toBeGreaterThan(
        h.debuggerPort.commands.findLastIndex(
          (command) => command.method === "Target.attachToTarget",
        ),
      );
      h.frameShowing(9.92, GROWN);
      expect(h.frames.map((frame) => frame.height)).toEqual([500, 600]);

      probe.open();
      await settleAnswers(h);
      expect(h.debuggerPort.sessions).toHaveLength(5);
      expect(h.invalidations).toHaveLength(1);
      expect(h.debuggerPort.startsSent()).toBe(2);
      h.source.stop();
    });

    it("lifts the hold when the debugger is renewed with the probe unanswered, and the renewal's cast repaints once", async () => {
      const h = await showing800x500({});
      const probe = gate();
      h.debuggerPort.evaluateGates.push(probe.promise);
      h.frameShowing(9.91, GROWN);

      h.renew();
      await h.debuggerPort.waitForStarts(2);

      expect(h.invalidations).toHaveLength(1);
      vi.setSystemTime(new Date(10_100));
      h.frameShowing(10.05, GROWN);
      expect(h.frames.map((frame) => frame.height)).toEqual([500, 600]);

      const sessions = h.debuggerPort.sessions.length;
      probe.open();
      await settleAnswers(h);
      expect(h.debuggerPort.sessions).toHaveLength(sessions);
      expect(h.invalidations).toHaveLength(1);
      h.source.stop();
    });

    /** A navigation, committed to the document "next", the frame tree names. */
    async function commitNavigation(h: {
      readonly debuggerPort: FakeDebugger;
      readonly navigate: (event: NativeCaptureNavigationEvent) => void;
    }): Promise<void> {
      h.debuggerPort.frameTrees.push(frameTree("next"));
      h.navigate("commit");
      await vi.advanceTimersByTimeAsync(0);
    }

    it.each(["answers", "fails"] as const)(
      "keeps the hold for the navigation's fence when the probe %s after the navigation committed, and lifts it when the new document paints",
      async (outcome) => {
        const h = await showing800x500({});
        const answered = gate();
        const failed = failingGate();
        h.debuggerPort.evaluateGates.push(
          outcome === "answers" ? answered.promise : failed.promise,
        );
        // A page that has painted still leaves the fence raised by a commit
        // during the hold to its own document's first paint.
        if (outcome === "answers") h.debuggerPort.evaluateValues.push(true);
        h.frameShowing(9.91, GROWN);
        h.navigate("start");
        await commitNavigation(h);

        if (outcome === "answers") answered.open();
        else failed.fail(new Error("the execution context was destroyed"));
        await settleAnswers(h);
        h.frameShowing(9.92, GROWN);
        h.frameShowing(9.93, GROWN);

        expect(h.frames).toHaveLength(1);
        expect(h.invalidations).toEqual([]);
        expect(h.debuggerPort.startsSent()).toBe(1);

        h.painted("next", "firstPaint");
        await h.debuggerPort.waitForStarts(2);
        expect(h.invalidations).toHaveLength(1);
        expect(h.invalidations[0]).toBeGreaterThan(
          h.debuggerPort.commands.findLastIndex(
            (command) => command.method === "Target.attachToTarget",
          ),
        );
        h.frameShowing(9.94, GROWN);
        expect(h.frames.map((frame) => frame.height)).toEqual([500, 600]);
        h.source.stop();
      },
    );

    it("holds frames while the probe's answer lands with a navigation in flight, until the committed document paints", async () => {
      const h = await showing800x500({});
      const probe = gate();
      h.debuggerPort.evaluateGates.push(probe.promise);
      h.frameShowing(9.91, GROWN);
      h.navigate("start");

      probe.open();
      await settleAnswers(h);
      h.frameShowing(9.92, GROWN);
      expect(h.frames).toHaveLength(1);
      expect(h.invalidations).toEqual([]);

      await commitNavigation(h);
      h.frameShowing(9.93, GROWN);
      expect(h.frames).toHaveLength(1);

      h.painted("next", "firstPaint");
      await h.debuggerPort.waitForStarts(2);
      expect(h.invalidations).toHaveLength(1);
      h.frameShowing(9.94, GROWN);
      expect(h.frames.map((frame) => frame.height)).toEqual([500, 600]);
      h.source.stop();
    });

    it("measures the old document again when the navigation stops without committing, then opens a fresh session whose frame goes out", async () => {
      const h = await showing800x500({});
      const probe = gate();
      h.debuggerPort.evaluateGates.push(probe.promise);
      h.frameShowing(9.91, GROWN);
      h.navigate("start");
      probe.open();
      await settleAnswers(h);
      h.frameShowing(9.92, GROWN);
      expect(h.frames).toHaveLength(1);
      expect(evaluates(h)).toHaveLength(1);

      h.navigate("stop");
      await h.debuggerPort.waitForStarts(2);

      expect(evaluates(h)).toHaveLength(2);
      expect(h.invalidations).toHaveLength(1);
      h.frameShowing(9.93, GROWN);
      expect(h.frames.map((frame) => frame.height)).toEqual([500, 600]);
      h.source.stop();
    });

    it("opens no session and repaints nothing when the capture stops with the first frame's probe unanswered", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(10_000));
      const h = setup({ deviceWidth: 800, deviceHeight: 500 });
      await h.debuggerPort.waitForStarts(1);
      const probe = gate();
      h.debuggerPort.evaluateGates.push(probe.promise);
      h.frame(9.9);
      expect(h.frames).toEqual([]);
      expect(evaluates(h)).toHaveLength(1);

      h.source.stop();
      const attachedAtStop = attaches(h);
      probe.open();
      await settleAnswers(h);

      expect(attaches(h)).toBe(attachedAtStop);
      expect(h.invalidations).toEqual([]);
    });

    it("opens a fresh cast session at once, sending no probe, when a new size arrives with no events session open", async () => {
      const h = await showing800x500({});
      const reopened = gate();
      h.debuggerPort.attachGate = reopened.promise;
      const attachedBefore = attaches(h);
      h.endSession(h.debuggerPort.events());
      await h.debuggerPort.until(() => attaches(h) === attachedBefore + 1);

      h.frameShowing(9.91, GROWN);

      expect(evaluates(h)).toEqual([]);
      await h.debuggerPort.until(() => attaches(h) === attachedBefore + 2);
      expect(h.frames).toHaveLength(1);

      reopened.open();
      await h.debuggerPort.waitForStarts(2);
      expect(h.invalidations).toHaveLength(1);
      h.frameShowing(9.92, GROWN);
      expect(h.frames.map((frame) => frame.height)).toEqual([500, 600]);
      h.source.stop();
    });

    it("holds a capture's first frame too: a probe answers, a fresh cast session repaints, and that session's first frame goes out", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(10_000));
      const h = setup({ deviceWidth: 800, deviceHeight: 500 });
      await h.debuggerPort.waitForStarts(1);

      h.frame(9.9);

      expect(h.frames).toEqual([]);
      expect(evaluates(h)).toHaveLength(1);
      await h.debuggerPort.waitForStarts(2);
      expect(h.invalidations).toHaveLength(1);
      expect(h.frames).toEqual([]);
      h.frame(9.91);
      expect(h.frames).toEqual([{ dpr: 2, width: 800, height: 500 }]);
      expect(h.views).toEqual([0]);
      h.source.stop();
    });

    it("retires the newest view at the first frame of another size, not at the probe's end, and names the repainted frame a new view", async () => {
      const h = await showing800x500({});
      const probe = gate();
      h.debuggerPort.evaluateGates.push(probe.promise);
      expect(h.source.newestViewGeneration()).toBe(0);

      h.frameShowing(9.91, GROWN);
      expect(h.source.newestViewGeneration()).toBeNull();

      probe.open();
      await h.debuggerPort.waitForStarts(2);
      expect(h.source.newestViewGeneration()).toBeNull();
      h.frameShowing(9.92, GROWN);
      expect(h.views).toEqual([0, 1]);
      expect(h.source.newestViewGeneration()).toBe(1);
      h.source.stop();
    });

    it("gives up on a probe that answers nothing within 500 ms: the cast is replaced once, the repaint's first frame goes out, and the late answer lifts no later probe", async () => {
      const h = await showing800x500({});
      const first = gate();
      const second = gate();
      h.debuggerPort.evaluateGates.push(first.promise, second.promise);
      h.debuggerPort.evaluateValues.push(true);
      const held = h.debuggerPort.cast();

      h.frameShowing(9.91, GROWN);
      await vi.advanceTimersByTimeAsync(499);
      expect(h.debuggerPort.startsSent()).toBe(1);
      expect(h.invalidations).toEqual([]);

      await vi.advanceTimersByTimeAsync(1);
      // Only the held probe is still unanswered once the replacement started.
      await h.debuggerPort.until(() => h.debuggerPort.pending() === 1);
      expect(h.debuggerPort.startsSent()).toBe(2);
      expect(h.debuggerPort.sessions).toHaveLength(4);
      expect(h.invalidations).toHaveLength(1);
      h.frameOn(held, 9.92);
      expect(h.frames).toHaveLength(1);
      h.frameShowing(9.93, GROWN);
      expect(h.frames.map((frame) => frame.height)).toEqual([500, 600]);
      expect(h.views).toEqual([0, 1]);

      // The next size change probes anew; the first probe's late answer is
      // not its answer.
      h.frameShowing(9.94, { deviceWidth: 700, deviceHeight: 600 });
      expect(evaluates(h)).toHaveLength(2);
      first.open();
      await h.debuggerPort.until(() => h.debuggerPort.pending() === 1);
      await vi.advanceTimersByTimeAsync(0);
      expect(h.debuggerPort.startsSent()).toBe(2);
      expect(h.debuggerPort.sessions).toHaveLength(4);
      expect(h.invalidations).toHaveLength(1);
      h.frameShowing(9.95, { deviceWidth: 700, deviceHeight: 600 });
      expect(h.frames).toHaveLength(2);

      second.open();
      await h.debuggerPort.waitForStarts(3);
      h.frameShowing(9.96, { deviceWidth: 700, deviceHeight: 600 });
      expect(h.frames.map((frame) => frame.width)).toEqual([800, 800, 700]);
      h.source.stop();
    });

    it("bounds the whole hold at 500 ms from its start: a re-probe for a newer size does not restart the timer", async () => {
      const h = await showing800x500({});
      const first = gate();
      const second = gate();
      h.debuggerPort.evaluateGates.push(first.promise, second.promise);

      h.frameShowing(9.91, GROWN);
      await vi.advanceTimersByTimeAsync(200);
      h.frameShowing(9.92, { deviceWidth: 700, deviceHeight: 600 });
      await vi.advanceTimersByTimeAsync(200);
      first.open();
      await h.debuggerPort.until(() => evaluates(h).length === 2);
      await vi.advanceTimersByTimeAsync(99);
      expect(h.debuggerPort.startsSent()).toBe(1);

      await vi.advanceTimersByTimeAsync(1);
      // Only the held re-probe is still unanswered once the replacement started.
      await h.debuggerPort.until(() => h.debuggerPort.pending() === 1);
      expect(h.debuggerPort.startsSent()).toBe(2);
      expect(h.invalidations).toHaveLength(1);
      h.source.stop();
    });

    it("cancels the probe's timeout when the capture stops", async () => {
      const h = await showing800x500({});
      const probe = gate();
      h.debuggerPort.evaluateGates.push(probe.promise);
      h.frameShowing(9.91, GROWN);
      h.source.stop();
      const attachedAtStop = attaches(h);

      await vi.advanceTimersByTimeAsync(1_000);

      expect(attaches(h)).toBe(attachedAtStop);
      expect(h.invalidations).toEqual([]);
    });

    it("answers the probe at once from a hidden document with its paint state, asking for no animation frame", async () => {
      const h = await showing800x500({});
      const probe = gate();
      h.debuggerPort.evaluateGates.push(probe.promise);
      h.frameShowing(9.91, GROWN);
      const expression = evaluates(h)[0]?.params.expression;
      if (typeof expression !== "string") throw new Error("no probe sent");

      // Each frame callback runs at once, so every expression settles.
      const frames = vi.fn();
      const run = (hidden: boolean, painted: boolean): unknown =>
        runInNewContext(expression, {
          document: { hidden },
          performance: { getEntriesByType: () => (painted ? [{}] : []) },
          requestAnimationFrame: (callback: (time: number) => void) => {
            frames();
            callback(0);
            return 0;
          },
        });
      const hiddenPainted = run(true, true);
      const hiddenUnpainted = run(true, false);
      expect(frames).not.toHaveBeenCalled();
      await expect(hiddenPainted).resolves.toBe(true);
      await expect(hiddenUnpainted).resolves.toBe(false);
      await expect(run(false, true)).resolves.toBe(true);
      expect(frames).toHaveBeenCalledTimes(2);
      h.source.stop();
    });
  });

  it("releases its debugger lease, draw hold, and listeners on stop", async () => {
    const h = setup({});
    await waitForScreencastStarts(h.debuggerPort, undefined);
    h.source.stop();
    expect(h.counts()).toEqual({ released: 1, drawReleased: 1 });
    expect(h.debuggerPort.listeners.get("message")?.size).toBe(0);
    expect(h.drawListener()).toBeNull();
  });

  it("is ready once the focus observer's install is sent and keeps capturing through a dialog that holds every page answer, then through an install error until the next document installs again", async () => {
    vi.useFakeTimers();
    const dialog = gate();
    const readiness: boolean[] = [];
    let observed = 0;
    const h = setup({
      enableGate: dialog.promise,
      textFocusReady: (supported) => readiness.push(supported),
      textFocusObserved: () => {
        observed += 1;
      },
    });
    await waitForScreencastStarts(h.debuggerPort, undefined);
    await h.settle();
    expect(readiness).toEqual([true]);
    const installs = (): Array<string | undefined> =>
      h.debuggerPort.commands
        .filter((command) => command.method === "Runtime.addBinding")
        .map((command) => command.sessionId);
    expect(installs()).toEqual([h.debuggerPort.events()]);

    h.frame(1);
    expect(h.frames).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10_000);

    h.renew();
    await h.debuggerPort.until(() => installs().length === 2);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(readiness).toEqual([true]);
    expect(h.failures).toEqual([]);

    // The dialog closes and the renewed session's install answers an error:
    // that is the observer's alone, never the capture's.
    const report = (): void =>
      h.debuggerPort.emit(
        "message",
        {},
        "Runtime.bindingCalled",
        {
          name: BROWSER_DOCUMENT_SCOPE_BINDING,
          payload: JSON.stringify({
            documentToken: "document-1",
            editable: true,
            revision: 1,
            lastNonEditableRevision: null,
            targetToken: null,
          }),
          executionContextId: 5,
        },
        h.debuggerPort.events(),
      );
    h.debuggerPort.refused.add("Runtime.addBinding");
    dialog.open();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.failures).toEqual([]);
    expect(readiness).toEqual([true]);
    h.frame(2);
    expect(h.frames).toHaveLength(2);
    report();
    expect(observed).toBe(0);

    h.debuggerPort.refused.delete("Runtime.addBinding");
    h.navigate("commit");
    await h.debuggerPort.until(() => installs().length === 3);
    report();
    expect(observed).toBe(1);
    expect(h.failures).toEqual([]);
    h.source.stop();
  });

  it("does not let a probe's answer after its timeout mark the document painted: a recent commit's fence stays up", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({
      navigation: {
        outstanding: 0,
        committedAtMs: performance.now() - (PAINT_HOLDING_LIMIT_MS - 1_000),
      },
    });
    const probe = gate();
    h.debuggerPort.evaluateGates.push(probe.promise);
    h.debuggerPort.evaluateValues.push(true);
    await h.debuggerPort.waitForStarts(1);
    h.frame(9.98);
    expect(h.frames).toEqual([]);

    await vi.advanceTimersByTimeAsync(500);
    await h.debuggerPort.until(() => h.debuggerPort.pending() === 1);
    expect(h.debuggerPort.startsSent()).toBe(2);
    h.frame(9.99);
    h.frame(9.995);
    expect(h.generations).toEqual([1, 2]);

    probe.open();
    await h.debuggerPort.until(() => h.debuggerPort.pending() === 0);
    await vi.advanceTimersByTimeAsync(0);
    h.frame(10);
    expect(h.generations).toEqual([1, 2, 3]);
    expect(h.source.settledNavigationGeneration()).toBeNull();
    h.source.stop();
  });

  describe("the focus observer's install", () => {
    const INSTALL_METHODS: ReadonlySet<string> = new Set([
      "Runtime.addBinding",
      "Page.addScriptToEvaluateOnNewDocument",
      "Page.removeScriptToEvaluateOnNewDocument",
    ]);

    function installed() {
      vi.useFakeTimers();
      return setup({ textFocusReady: () => undefined });
    }

    function sent(
      h: { readonly debuggerPort: FakeDebugger },
      method: string,
    ): FakeDebugger["commands"] {
      return h.debuggerPort.commands.filter(
        (command) => command.method === method,
      );
    }

    async function idle(h: {
      readonly debuggerPort: FakeDebugger;
    }): Promise<void> {
      await h.debuggerPort.until(() => h.debuggerPort.pending() === 0);
      await vi.advanceTimersByTimeAsync(0);
    }

    const ADD = "Page.addScriptToEvaluateOnNewDocument";
    const REMOVE = "Page.removeScriptToEvaluateOnNewDocument";

    it("removes the first install's script by its identifier before the commit's retry adds one that observes the current document, when only the binding failed", async () => {
      const h = installed();
      h.debuggerPort.refused.add("Runtime.addBinding");
      await waitForScreencastStarts(h.debuggerPort, undefined);
      await h.settle();
      await idle(h);
      expect(sent(h, ADD)).toHaveLength(1);
      expect(sent(h, REMOVE)).toEqual([]);

      h.debuggerPort.refused.delete("Runtime.addBinding");
      h.navigate("commit");
      await h.debuggerPort.until(() => sent(h, ADD).length === 2);
      await idle(h);

      const commands = h.debuggerPort.commands.filter((command) =>
        INSTALL_METHODS.has(command.method),
      );
      const removed = commands.findIndex(
        (command) => command.method === REMOVE,
      );
      const added = commands.findLastIndex((command) => command.method === ADD);
      expect(removed).toBeGreaterThan(0);
      expect(removed).toBeLessThan(added);
      expect(commands[removed]).toMatchObject({
        sessionId: h.debuggerPort.events(),
        params: { identifier: "script-1" },
      });
      expect(commands[added]?.params).toMatchObject({ runImmediately: true });
      expect(sent(h, "Runtime.addBinding")).toHaveLength(2);
      expect(h.failures).toEqual([]);
      h.source.stop();
    });

    it("adds the script again, removing none, when the first install's script failed", async () => {
      const h = installed();
      h.debuggerPort.refused.add(ADD);
      await waitForScreencastStarts(h.debuggerPort, undefined);
      await h.settle();
      await idle(h);

      h.debuggerPort.refused.delete(ADD);
      h.navigate("commit");
      await h.debuggerPort.until(() => sent(h, ADD).length === 2);
      await idle(h);

      expect(sent(h, REMOVE)).toEqual([]);
      expect(sent(h, ADD)[1]?.params).toMatchObject({ runImmediately: true });
      h.source.stop();
    });

    it("adds no second script when the first one's removal fails", async () => {
      const h = installed();
      h.debuggerPort.refused.add("Runtime.addBinding");
      await waitForScreencastStarts(h.debuggerPort, undefined);
      await h.settle();
      await idle(h);

      h.debuggerPort.refused.delete("Runtime.addBinding");
      h.debuggerPort.refused.add(REMOVE);
      h.navigate("commit");
      await idle(h);

      expect(sent(h, REMOVE)).toHaveLength(1);
      expect(sent(h, ADD)).toHaveLength(1);
      expect(h.failures).toEqual([]);
      h.source.stop();
    });

    it("never removes a script on a session a renewal replaced", async () => {
      const h = installed();
      h.debuggerPort.refused.add("Runtime.addBinding");
      await waitForScreencastStarts(h.debuggerPort, undefined);
      await h.settle();
      await idle(h);
      const before = h.debuggerPort.events();

      h.renew();
      await h.debuggerPort.until(() => sent(h, ADD).length === 2);
      await idle(h);
      expect(sent(h, REMOVE)).toEqual([]);
      expect(sent(h, ADD)[1]?.sessionId).toBe(h.debuggerPort.events());
      expect(h.debuggerPort.events()).not.toBe(before);

      h.debuggerPort.refused.delete("Runtime.addBinding");
      h.navigate("commit");
      await idle(h);

      expect(sent(h, REMOVE)).toHaveLength(1);
      expect(sent(h, REMOVE)[0]).toMatchObject({
        sessionId: h.debuggerPort.events(),
        params: { identifier: "script-2" },
      });
      h.source.stop();
    });

    async function installWithScriptPending(bindingRefused: boolean) {
      const h = installed();
      const script = gate();
      h.debuggerPort.scriptGate = script.promise;
      if (bindingRefused) h.debuggerPort.refused.add("Runtime.addBinding");
      await waitForScreencastStarts(h.debuggerPort, undefined);
      await h.settle();
      await h.debuggerPort.until(() => h.debuggerPort.pending() === 1);
      await vi.advanceTimersByTimeAsync(0);
      expect(sent(h, ADD)).toHaveLength(1);
      h.debuggerPort.refused.delete("Runtime.addBinding");
      return { h, script };
    }

    it("replaces the failed install's script once its registration answers, without waiting for another commit", async () => {
      const { h, script } = await installWithScriptPending(true);

      h.navigate("commit");
      await vi.advanceTimersByTimeAsync(0);
      expect(sent(h, ADD)).toHaveLength(1);
      expect(sent(h, REMOVE)).toEqual([]);

      script.open();
      await idle(h);
      const commands = h.debuggerPort.commands.filter(
        (command) => command.method === ADD || command.method === REMOVE,
      );
      expect(commands.map((command) => command.method)).toEqual([
        ADD,
        REMOVE,
        ADD,
      ]);
      expect(commands[1]?.params).toEqual({ identifier: "script-1" });
      expect(commands[2]?.params).toMatchObject({ runImmediately: true });
      h.source.stop();
    });

    it("coalesces commits during the gap into one retry", async () => {
      const { h, script } = await installWithScriptPending(true);

      h.navigate("commit");
      h.navigate("commit");
      script.open();
      await idle(h);

      expect(sent(h, REMOVE)).toHaveLength(1);
      expect(sent(h, ADD)).toHaveLength(2);
      h.source.stop();
    });

    it("sends no retry for a commit during the gap when the binding succeeded", async () => {
      const { h, script } = await installWithScriptPending(false);

      h.navigate("commit");
      script.open();
      await idle(h);

      expect(sent(h, REMOVE)).toEqual([]);
      expect(sent(h, ADD)).toHaveLength(1);
      h.source.stop();
    });

    it("does not loop when the retry itself fails", async () => {
      const { h, script } = await installWithScriptPending(true);

      h.navigate("commit");
      h.debuggerPort.refused.add(REMOVE);
      script.open();
      await idle(h);
      await vi.advanceTimersByTimeAsync(10_000);

      expect(sent(h, REMOVE)).toHaveLength(1);
      expect(sent(h, ADD)).toHaveLength(1);
      expect(h.failures).toEqual([]);
      h.source.stop();
    });
  });
});

describe("a committed document Chromium reports no paint for", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const pageTree = (loaderId: string, url: string): Promise<unknown> =>
    Promise.resolve({
      frameTree: { frame: { id: "top", loaderId, url } },
    });

  interface Harness {
    readonly debuggerPort: FakeDebugger;
    readonly source: CdpScreencastSource;
    readonly settle: () => Promise<void>;
    readonly frame: (timestamp: number | undefined) => void;
    readonly navigate: (event: NativeCaptureNavigationEvent) => void;
    readonly painted: (loaderId: string, name: string) => void;
    readonly endSession: (sessionId: string) => void;
    readonly draw: (state: NativeCaptureDrawState) => void;
  }
  const sent = (h: Harness, method: string): FakeDebugger["commands"] =>
    h.debuggerPort.commands.filter((command) => command.method === method);
  const captures = (h: Harness): number =>
    sent(h, "Page.captureScreenshot").length;

  /** Moves only with the fake timers, however slow the machine is. */
  const timerClock = { monotonicMs: () => Date.now() };

  /** A capture that has settled once, under fake timers. */
  async function watching(): Promise<Harness> {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup(timerClock);
    await h.debuggerPort.waitForStarts(1);
    await h.settle();
    return h;
  }

  /** The answers the guest gives for one document that can be proved shown. */
  function script(h: Harness, loaderId: string): void {
    h.debuggerPort.frameTrees.push(pageTree(loaderId, "https://example.test/"));
    h.debuggerPort.worlds.push(7);
    h.debuggerPort.evaluateValues.push(true);
  }

  async function commit(h: Harness): Promise<void> {
    h.navigate("start");
    h.navigate("commit");
    h.navigate("stop");
    await vi.advanceTimersByTimeAsync(0);
  }

  it("settles it from an unclipped capture once the wait for a report has passed", async () => {
    const h = await watching();
    script(h, "next");
    await commit(h);
    await vi.advanceTimersByTimeAsync(PAINT_REPORT_WAIT_MS - 1);
    expect(captures(h)).toBe(0);
    expect(h.debuggerPort.startsSent()).toBe(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(
      sent(h, "Page.captureScreenshot").map((command) => command.params),
    ).toEqual([{ format: "jpeg", quality: 1, optimizeForSpeed: true }]);
    expect(sent(h, "Page.createIsolatedWorld")[0]?.params.frameId).toBe("top");
    expect(h.debuggerPort.evaluatesSent()[0]?.params.contextId).toBe(7);
    expect(h.debuggerPort.startsSent()).toBe(2);
    await vi.advanceTimersByTimeAsync(200);
    h.frame(10.6);
    expect(h.source.settledNavigationGeneration()).not.toBeNull();
    // The frame's ack answers, so the session has nothing to wait on.
    await h.debuggerPort.until(() => h.debuggerPort.pending() === 0);
    h.source.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("counts the wait from the commit for a capture that joins after it", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({
      ...timerClock,
      navigation: { outstanding: 0, committedAtMs: Date.now() - 200 },
    });
    script(h, "next");
    await vi.advanceTimersByTimeAsync(PAINT_REPORT_WAIT_MS - 201);
    expect(captures(h)).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(captures(h)).toBe(1);
    h.source.stop();
  });

  it("asks for no capture when a paint is reported during the wait", async () => {
    const h = await watching();
    script(h, "next");
    await commit(h);
    h.painted("next", "firstPaint");
    await vi.advanceTimersByTimeAsync(PAINT_HOLDING_LIMIT_MS);
    expect(captures(h)).toBe(0);
    h.source.stop();
  });

  it.each([
    // The newer commit's own paint-holding limit stands.
    { left: "a newer commit", leave: (h: Harness) => commit(h), timers: 1 },
    {
      left: "a stopped capture",
      leave: async (h: Harness) => h.source.stop(),
      timers: 0,
    },
  ])("drops the wait for $left", async ({ leave, timers }) => {
    const h = await watching();
    script(h, "next");
    await commit(h);
    await h.debuggerPort.until(() => h.debuggerPort.pending() === 0);
    expect(vi.getTimerCount()).toBe(2);
    await leave(h);
    expect(vi.getTimerCount()).toBe(timers);
    await vi.advanceTimersByTimeAsync(PAINT_HOLDING_LIMIT_MS);
    expect(captures(h)).toBe(0);
    h.source.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("proves it again on a fresh events session, and only there", async () => {
    const h = await watching();
    script(h, "next");
    await commit(h);
    const ended = h.debuggerPort.events();
    script(h, "next");
    const timers = vi.getTimerCount();
    h.endSession(ended);
    expect(vi.getTimerCount()).toBe(timers - 1);
    await vi.advanceTimersByTimeAsync(PAINT_HOLDING_LIMIT_MS - 1);
    expect(captures(h)).toBe(1);
    expect(sent(h, "Page.captureScreenshot")[0]?.sessionId).not.toBe(ended);
    h.source.stop();
  });

  it("does not start on a document replaced while the guest drew it", async () => {
    const h = await watching();
    const drawing = gate();
    script(h, "next");
    h.debuggerPort.evaluateGates.push(drawing.promise);
    await commit(h);
    await commit(h);
    drawing.open();
    await vi.advanceTimersByTimeAsync(PAINT_REPORT_WAIT_MS);
    expect(captures(h)).toBe(0);
    h.source.stop();
  });

  it("does not settle a newer commit from the older one's capture", async () => {
    const h = await watching();
    const picture = gate();
    script(h, "next");
    h.debuggerPort.shots.push(picture.promise.then(() => ({ data: "AQI=" })));
    await commit(h);
    await vi.advanceTimersByTimeAsync(PAINT_REPORT_WAIT_MS);
    expect(captures(h)).toBe(1);
    await commit(h);
    picture.open();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.debuggerPort.startsSent()).toBe(1);
    h.source.stop();
  });

  it.each(["", "about:blank", "about:blank#part"])(
    "leaves the document at %j alone",
    async (url) => {
      const h = await watching();
      h.debuggerPort.frameTrees.push(pageTree("next", url));
      await commit(h);
      await vi.advanceTimersByTimeAsync(PAINT_REPORT_WAIT_MS);
      expect(sent(h, "Page.createIsolatedWorld")).toEqual([]);
      h.source.stop();
    },
  );

  it("evaluates nothing without a world of its own", async () => {
    const h = await watching();
    h.debuggerPort.frameTrees.push(pageTree("next", "https://example.test/"));
    await commit(h);
    await vi.advanceTimersByTimeAsync(PAINT_REPORT_WAIT_MS);
    expect(sent(h, "Page.createIsolatedWorld")).toHaveLength(1);
    expect(h.debuggerPort.evaluatesSent()).toEqual([]);
    expect(captures(h)).toBe(0);
    h.source.stop();
  });

  it.each([
    { answer: "a refusal", shot: () => Promise.reject(new Error("refused")) },
    { answer: "no picture", shot: () => Promise.resolve({}) },
  ])("asks again after $answer", async ({ shot }) => {
    const h = await watching();
    script(h, "next");
    const first = shot();
    first.catch(() => undefined);
    h.debuggerPort.shots.push(first);
    await commit(h);
    await vi.advanceTimersByTimeAsync(PAINT_REPORT_WAIT_MS);
    expect(captures(h)).toBe(1);
    expect(h.debuggerPort.startsSent()).toBe(1);
    await vi.advanceTimersByTimeAsync(50);
    expect(captures(h)).toBe(2);
    expect(h.debuggerPort.startsSent()).toBe(2);
    h.source.stop();
  });

  it("waits out a block before it asks", async () => {
    const h = await watching();
    script(h, "next");
    await commit(h);
    h.draw("blocked");
    await vi.advanceTimersByTimeAsync(PAINT_REPORT_WAIT_MS);
    expect(captures(h)).toBe(0);
    h.draw("drawing");
    await vi.advanceTimersByTimeAsync(0);
    expect(captures(h)).toBe(1);
    h.source.stop();
  });

  it("asks afresh when the capture answered during a block", async () => {
    const h = await watching();
    const picture = gate();
    script(h, "next");
    h.debuggerPort.shots.push(picture.promise.then(() => ({ data: "AQI=" })));
    await commit(h);
    await vi.advanceTimersByTimeAsync(PAINT_REPORT_WAIT_MS);
    h.draw("blocked");
    picture.open();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.source.settledNavigationGeneration()).toBeNull();
    expect(captures(h)).toBe(1);
    h.draw("drawing");
    await vi.advanceTimersByTimeAsync(0);
    expect(captures(h)).toBe(2);
    h.source.stop();
  });
});
