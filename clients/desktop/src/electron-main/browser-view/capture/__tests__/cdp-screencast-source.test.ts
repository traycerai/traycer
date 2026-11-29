import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserViewDebugger } from "../../browser-view-port";
import type { BrowserDebugLease } from "../../debug/browser-debug-session";
import {
  CdpScreencastSource,
  type NativeCaptureDrawSignal,
} from "../cdp-screencast-source";
import type {
  NativeCaptureDrawState,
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
  attached = true;
  isAttached(): boolean {
    return this.attached;
  }
  attach(): void {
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
    return {};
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
}) {
  const debuggerPort = new FakeDebugger();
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
  const frames: Array<{ dpr: number; width: number }> = [];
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
    dialogsUnrelayed: options.dialogsUnrelayed ?? (() => false),
  });
  const sink: NativeCaptureSourceSink = {
    frame: (frame) =>
      frames.push({
        dpr: frame.logicalViewport.dpr,
        width: frame.logicalViewport.width,
      }),
    drawState: (state) => states.push(state),
    failed: (reason) => failures.push(reason),
  };
  source.start(params, sink);
  return {
    debuggerPort,
    source,
    frames,
    states,
    failures,
    draw: (state: NativeCaptureDrawState) => {
      drawState = state;
      drawListener?.();
    },
    frame: (timestamp: number | undefined) => {
      const frameMetadata =
        timestamp === undefined ? metadata : { ...metadata, timestamp };
      debuggerPort.emit(
        "message",
        {},
        "Page.screencastFrame",
        { sessionId: 12, data: "AQI=", metadata: frameMetadata },
        undefined,
      );
    },
    drawListener: () => drawListener,
    counts: () => ({ released, drawReleased }),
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
      undefined,
    );
    expect(h.debuggerPort.commands.at(-1)?.method).toBe(
      "Page.screencastFrameAck",
    );
    expect(h.frames).toEqual([{ dpr: 2, width: 800 }]);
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

  it("starts once on return to drawing and forwards frames regardless of timestamp", async () => {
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
    h.frame(1);
    h.frame(undefined);
    expect(h.frames).toHaveLength(2);
    h.source.stop();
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
    h.debuggerPort.emit(
      "message",
      {},
      "Page.javascriptDialogOpening",
      {},
      undefined,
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
      undefined,
    );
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

  it("reports guest_gone when the debugger detaches after guest destruction", async () => {
    let guestGone = false;
    const h = setup({ guestGone: () => guestGone });
    await waitForScreencastStarts(h.debuggerPort, undefined);
    guestGone = true;
    h.debuggerPort.emit("detach");
    expect(h.failures).toEqual(["guest_gone"]);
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
