import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserViewDebugger } from "../../browser-view-port";
import type { BrowserDebugLease } from "../../debug/browser-debug-session";
import {
  CdpScreencastSource,
  PAINT_HOLDING_LIMIT_MS,
  type NativeCaptureDrawSignal,
} from "../cdp-screencast-source";
import type {
  NativeCaptureDrawState,
  NativeCaptureNavigationEvent,
  NativeCaptureSourceSink,
} from "../native-capture-source";
import type { NativeCaptureParams } from "@traycer/protocol/host/browser/contracts";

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
  private deferredStart: {
    readonly promise: Promise<unknown>;
    readonly reject: (reason: Error) => void;
  } | null = null;
  /** What `Page.getFrameTree` answers, in order; `{}` once they run out. */
  readonly frameTrees: Array<Promise<unknown>> = [];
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
    if (method === "Page.getFrameTree") return this.frameTrees.shift() ?? {};
    if (method === "Page.startScreencast") {
      const count = this.commands.filter(
        (command) => command.method === "Page.startScreencast",
      ).length;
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
  deferNextStart(): {
    readonly promise: Promise<unknown>;
    readonly reject: (reason: Error) => void;
  } {
    let reject!: (reason: Error) => void;
    const promise = new Promise<unknown>((_resolve, rejectPromise) => {
      reject = (reason) => rejectPromise(reason);
    });
    const deferred = { promise, reject };
    this.deferredStart = deferred;
    return deferred;
  }
  waitForStarts(expectedCount: number): Promise<void> {
    const count = this.commands.filter(
      (command) => command.method === "Page.startScreencast",
    ).length;
    if (count >= expectedCount) return Promise.resolve();
    return new Promise((resolve) => {
      this.startWaiters.push({ expectedCount, resolve });
    });
  }
  on(event: string, listener: (...args: unknown[]) => void): void {
    const set = this.listeners.get(event) ?? new Set();
    set.add(listener);
    this.listeners.set(event, set);
  }
  off(event: string, listener: (...args: unknown[]) => void): void {
    this.listeners.get(event)?.delete(listener);
  }
  emit(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(event) ?? []) listener(...args);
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

async function waitForScreencastStarts(
  debuggerPort: FakeDebugger,
  count: number | undefined,
): Promise<void> {
  const expectedCount = count ?? 1;
  await vi.waitFor(() => {
    expect(
      debuggerPort.commands.filter(
        (command) => command.method === "Page.startScreencast",
      ),
    ).toHaveLength(expectedCount);
  });
}

async function waitForMessageListener(
  debuggerPort: FakeDebugger,
): Promise<void> {
  await vi.waitFor(() =>
    expect(debuggerPort.listeners.get("message")?.size).toBe(1),
  );
}

function setup(options: {
  drawState?: NativeCaptureDrawState;
  guestGone?: () => boolean;
  dialogsUnrelayed?: () => boolean;
  pageZoom?: number | (() => number);
  deviceWidth?: number;
  deviceHeight?: number;
  navigation?: { outstanding: number; committedAtMs: number | null };
}) {
  const debuggerPort = new FakeDebugger();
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
  const payloads: string[] = [];
  const states: NativeCaptureDrawState[] = [];
  const failures: string[] = [];
  let released = 0;
  let drawReleased = 0;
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
    pageZoom: () =>
      typeof options.pageZoom === "function"
        ? options.pageZoom()
        : (options.pageZoom ?? 1),
    dialogsUnrelayed: options.dialogsUnrelayed ?? (() => false),
    monotonicMs: () => performance.now(),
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
    },
    drawState: (state) => states.push(state),
    failed: (reason) => failures.push(reason),
  };
  source.start(params, sink);
  const emitFrame = (timestamp: number | undefined, data: string): void => {
    const frameMetadata =
      timestamp === undefined
        ? {
            ...metadata,
            deviceWidth: options.deviceWidth ?? metadata.deviceWidth,
            deviceHeight: options.deviceHeight ?? metadata.deviceHeight,
          }
        : {
            ...metadata,
            deviceWidth: options.deviceWidth ?? metadata.deviceWidth,
            deviceHeight: options.deviceHeight ?? metadata.deviceHeight,
            timestamp,
          };
    debuggerPort.emit(
      "message",
      {},
      "Page.screencastFrame",
      { sessionId: 12, data, metadata: frameMetadata },
      "",
    );
  };
  return {
    debuggerPort,
    source,
    frames,
    generations,
    payloads,
    states,
    failures,
    draw: (state: NativeCaptureDrawState) => {
      drawState = state;
      drawListener?.();
    },
    frame: (timestamp: number | undefined) => emitFrame(timestamp, "AQI="),
    navigate: (event: NativeCaptureNavigationEvent) => {
      for (const listener of Array.from(navigationListeners)) listener(event);
    },
    painted: (loaderId: string, name: string) => {
      debuggerPort.emit(
        "message",
        {},
        "Page.lifecycleEvent",
        { frameId: "top", loaderId, name, timestamp: 1 },
        "",
      );
    },
    frameWithData: emitFrame,
    drawListener: () => drawListener,
    counts: () => ({ released, drawReleased }),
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
    await vi.waitFor(() => expect(h.failures).toEqual(["capture_failed"]));
    h.source.stop();
  });

  it("ignores an in-flight start rejected by renewal and captures a fresh frame", async () => {
    const h = setup({});
    await waitForScreencastStarts(h.debuggerPort, undefined);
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

  it("accepts only main-target frames and acknowledges with rounded viewport metadata", async () => {
    const h = setup({});
    await waitForScreencastStarts(h.debuggerPort, undefined);
    h.debuggerPort.emit(
      "message",
      {},
      "Page.screencastFrame",
      { sessionId: 10, data: "AQI=", metadata },
      "oopif",
    );
    expect(h.frames).toEqual([]);
    h.debuggerPort.emit(
      "message",
      {},
      "Page.screencastFrame",
      { sessionId: 11, data: "AQI=", metadata },
      "",
    );
    expect(h.debuggerPort.commands.at(-1)?.method).toBe(
      "Page.screencastFrameAck",
    );
    expect(h.frames).toEqual([{ dpr: 2, width: 800, height: 600 }]);
    h.source.stop();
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

    h.frame(100);
    h.frame(99.9);

    expect(h.frames).toEqual([{ dpr: 2, width: 800, height: 600 }]);
    expect(
      h.debuggerPort.commands.filter(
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
    ).toEqual(["Page.stopScreencast", "Page.startScreencast"]);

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
      "Page.stopScreencast",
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
      h.debuggerPort.commands
        .filter(
          (command) =>
            command.method === "Page.stopScreencast" ||
            command.method === "Page.startScreencast",
        )
        .map((command) => command.method),
    ).toEqual([
      "Page.startScreencast",
      "Page.stopScreencast",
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
    h.frame(initialWallMs / 1_000);
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
    vi.setSystemTime(new Date(initialWallMs - monthMs));
    const stepStamp = Date.now() / 1_000;
    const commandCountBeforeStep = h.debuggerPort.commands.length;
    h.frame(stepStamp);
    const delaysAfterStep = setTimeoutSpy.mock.calls.map(
      ([, delay]) => delay ?? 0,
    );
    expect(delaysAfterStep).toEqual([60_000, 1_000]);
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
    ).toEqual(["Page.stopScreencast", "Page.startScreencast"]);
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
    ).toEqual(["Page.stopScreencast", "Page.startScreencast"]);
    h.source.stop();
  });

  it("marks a precision-window floor for a restart after the clock passes it", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(100_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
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
    ).toEqual(["Page.stopScreencast", "Page.startScreencast"]);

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
      "Page.stopScreencast",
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
    ).toEqual(["Page.stopScreencast", "Page.startScreencast"]);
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
      "Page.stopScreencast",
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
    ).toEqual(["Page.stopScreencast", "Page.startScreencast"]);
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
    ).toEqual(["Page.stopScreencast", "Page.startScreencast"]);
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
      "Page.stopScreencast",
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
    ).toEqual(["Page.stopScreencast", "Page.startScreencast"]);
    vi.setSystemTime(new Date(400_500));
    h.frame(400.5);

    expect(h.frames).toHaveLength(2);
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
    h.source.stop();
    const commandCountAfterStop = h.debuggerPort.commands.length;

    await vi.advanceTimersByTimeAsync(1_000);

    expect(h.debuggerPort.commands).toHaveLength(commandCountAfterStop);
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
    h.frame(100);
    pageZoom = 1.25;
    const commandCountBeforeZoomFrame = h.debuggerPort.commands.length;
    vi.setSystemTime(new Date(100_100));
    h.frame(100.1);
    expect(h.frames).toEqual([{ dpr: 2, width: 800, height: 500 }]);
    await h.debuggerPort.waitForStarts(2);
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
    h.source.stop();
  });

  it("forwards the first frame when page zoom has not changed", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(100_000));
    const h = setup({ deviceWidth: 800, deviceHeight: 500 });
    await h.debuggerPort.waitForStarts(1);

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
    h.debuggerPort.emit("message", {}, "Page.javascriptDialogOpening", {}, "");
    expect(
      h.debuggerPort.commands.filter(
        (command) => command.method === "Page.stopScreencast",
      ),
    ).toHaveLength(1);
    h.frame(1);
    expect(h.frames).toEqual([]);
    h.debuggerPort.emit("message", {}, "Page.javascriptDialogClosed", {}, "");
    expect(h.states).toEqual(["blocked", "drawing"]);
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

  it("keeps capture through a renewal, re-enabling Page lifecycle events, and sends a fresh frame after restarting", async () => {
    const h = setup({});
    await waitForScreencastStarts(h.debuggerPort, undefined);

    h.renew();

    await waitForScreencastStarts(h.debuggerPort, 2);
    expect(h.failures).toEqual([]);
    expect(
      h.debuggerPort.commands.map((command) => command.method).slice(0, 7),
    ).toEqual([
      "Page.enable",
      "Page.setLifecycleEventsEnabled",
      "Page.startScreencast",
      "Page.enable",
      "Page.setLifecycleEventsEnabled",
      "Page.stopScreencast",
      "Page.startScreencast",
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

  it("gives every frame its own navigation generation until one is captured after the new document's first paint", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    h.frame(9.99);
    h.frame(9.995);

    h.navigate("start");
    h.frame(9.996);
    h.frame(9.997);
    h.debuggerPort.frameTrees.push(frameTree("next"));
    h.navigate("commit");
    await vi.advanceTimersByTimeAsync(0);
    // Paint holding: the previous document's picture, after the commit.
    h.frame(9.998);
    expect(h.generations).toEqual([0, 0, 1, 2, 3]);

    vi.setSystemTime(new Date(10_100));
    h.painted("next", "firstPaint");
    await h.debuggerPort.waitForStarts(2);
    // Stamped before the restart's start: the old capturer's.
    h.frame(10.1);
    vi.setSystemTime(new Date(10_200));
    h.frame(10.15);
    h.frame(10.16);
    expect(h.generations).toEqual([0, 0, 1, 2, 3, 4, 5, 5]);
    h.source.stop();
  });

  it("keeps one navigation generation while no navigation starts", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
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
    expect(
      h.debuggerPort.commands.filter(
        (command) => command.method === "Page.startScreencast",
      ),
    ).toHaveLength(1);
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
    h.navigate("start");
    const tree = deferredFrameTree("next");
    h.debuggerPort.frameTrees.push(tree.reply);
    h.navigate("commit");
    h.painted("next", "firstContentfulPaint");
    await vi.advanceTimersByTimeAsync(0);
    expect(
      h.debuggerPort.commands.filter(
        (command) => command.method === "Page.startScreencast",
      ),
    ).toHaveLength(1);

    tree.resolve();
    await h.debuggerPort.waitForStarts(2);
    vi.setSystemTime(new Date(10_100));
    h.frame(10.05);
    h.frame(10.06);
    expect(h.generations).toEqual([1, 1]);
    h.source.stop();
  });

  it("names the document from the latest commit's query, not an earlier one", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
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
    expect(
      h.debuggerPort.commands.filter(
        (command) => command.method === "Page.startScreencast",
      ),
    ).toHaveLength(1);
    h.source.stop();
  });

  it("keeps a committed document's fence through a later navigation that is cancelled", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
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

  it("stays unstable after an earlier navigation's commit and paint while a later one is outstanding", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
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
    expect(h.generations).toEqual([1, 2]);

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
    expect(h.generations).toEqual([1, 2, 3, 4, 4]);
    h.source.stop();
  });

  it("keeps a recent commit's fence for a capture that starts during a later navigation", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({
      navigation: { outstanding: 1, committedAtMs: performance.now() },
    });
    await h.debuggerPort.waitForStarts(1);
    h.navigate("stop");
    h.frame(9.99);
    h.frame(9.995);

    expect(h.generations).toEqual([1, 2]);
    h.source.stop();
  });

  it("keeps frames unique until one is stamped past every stamp an earlier encode can carry, even after the clock stepped back", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    h.navigate("start");
    h.debuggerPort.frameTrees.push(frameTree("next"));
    h.navigate("commit");
    await vi.advanceTimersByTimeAsync(0);
    h.frame(9.99);
    // The clock reads 10.004 (a frame under the floor still reads it), then
    // steps back before the restart's start.
    vi.setSystemTime(new Date(10_004));
    h.frame(9.9);
    vi.setSystemTime(new Date(10_000));
    h.painted("next", "firstPaint");
    await h.debuggerPort.waitForStarts(2);
    // An encode stamped before the step arrives after the start.
    vi.setSystemTime(new Date(10_002));
    h.frame(10.004);
    vi.setSystemTime(new Date(10_100));
    h.frame(10.05);
    h.frame(10.06);

    expect(h.generations).toEqual([1, 2, 3, 3]);
    h.source.stop();
  });

  it("keeps frames unique through a clock step's recovery after a fence has lifted", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    h.navigate("start");
    h.debuggerPort.frameTrees.push(frameTree("next"));
    h.navigate("commit");
    await vi.advanceTimersByTimeAsync(0);
    vi.setSystemTime(new Date(10_100));
    h.painted("next", "firstPaint");
    await h.debuggerPort.waitForStarts(2);
    vi.setSystemTime(new Date(10_200));
    h.frame(10.15);
    h.frame(10.16);
    expect(h.generations).toEqual([1, 1]);

    // The clock steps back: a current frame shows it against the floor, which
    // resets, and the screencast restarts.
    vi.setSystemTime(new Date(9_982));
    h.frame(9.981);
    await h.debuggerPort.waitForStarts(3);
    // An encode of the previous document, queued before the settling restart.
    vi.setSystemTime(new Date(10_001));
    h.frame(10);
    vi.setSystemTime(new Date(10_300));
    h.frame(10.25);
    h.frame(10.26);

    expect(h.generations).toEqual([1, 1, 2, 3, 3]);
    h.source.stop();
  });

  it("restarts once the clock passes a pre-step mark ahead of it, so an idle page still stabilizes", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    h.navigate("start");
    h.debuggerPort.frameTrees.push(frameTree("next"));
    h.navigate("commit");
    await vi.advanceTimersByTimeAsync(0);
    h.frame(9.99);
    // The clock reads 10.25 (a frame under the floor still reads it), then
    // steps back by 250 ms before the settling restart.
    vi.setSystemTime(new Date(10_250));
    h.frame(9.9);
    vi.setSystemTime(new Date(10_000));
    h.painted("next", "firstPaint");
    await h.debuggerPort.waitForStarts(2);
    // The idle page's one fresh frame, under the pre-step mark.
    vi.setSystemTime(new Date(10_001));
    h.frame(10.001);

    await vi.advanceTimersByTimeAsync(300);
    await h.debuggerPort.waitForStarts(3);
    h.frame(10.3);
    h.frame(10.301);

    expect(h.generations).toEqual([1, 2, 3, 3]);
    h.source.stop();
  });

  it("begins a navigation at a commit whose start it missed", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    h.frame(9.99);
    h.navigate("commit");
    h.frame(9.995);
    h.frame(9.996);

    expect(h.generations).toEqual([0, 1, 2]);
    h.source.stop();
  });

  it("ends a navigation that stops without committing", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({});
    await h.debuggerPort.waitForStarts(1);
    h.navigate("start");
    h.frame(9.99);
    h.navigate("stop");
    h.frame(9.995);
    h.frame(9.996);

    expect(h.generations).toEqual([1, 2, 2]);
    h.source.stop();
  });

  it("takes up a navigation in flight when the capture starts", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({ navigation: { outstanding: 1, committedAtMs: null } });
    await h.debuggerPort.waitForStarts(1);
    h.frame(9.99);
    h.frame(9.995);

    expect(h.generations).toEqual([1, 2]);
    h.source.stop();
  });

  it("holds a capture that starts just after a commit for the rest of the paint-holding limit", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000));
    const h = setup({
      navigation: {
        outstanding: 0,
        committedAtMs: performance.now() - (PAINT_HOLDING_LIMIT_MS - 1_000),
      },
    });
    await h.debuggerPort.waitForStarts(1);
    h.frame(9.99);
    h.frame(9.995);
    await vi.advanceTimersByTimeAsync(999);
    expect(
      h.debuggerPort.commands.filter(
        (command) => command.method === "Page.startScreencast",
      ),
    ).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1);
    await h.debuggerPort.waitForStarts(2);
    vi.setSystemTime(new Date(11_100));
    h.frame(11.05);
    h.frame(11.06);
    expect(h.generations).toEqual([1, 2, 3, 3]);
    h.source.stop();
  });

  it("releases its debugger lease, draw hold, and listeners on stop", async () => {
    const h = setup({});
    await waitForScreencastStarts(h.debuggerPort, undefined);
    h.source.stop();
    expect(h.counts()).toEqual({ released: 1, drawReleased: 1 });
    expect(h.debuggerPort.listeners.get("message")?.size).toBe(0);
    expect(h.drawListener()).toBeNull();
  });
});
