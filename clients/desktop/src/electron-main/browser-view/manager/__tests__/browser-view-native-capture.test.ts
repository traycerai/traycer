import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeWebContents } from "../../debug/__tests__/browser-debug-session-test-support";
import type { BrowserCdpInputCommand } from "../browser-view-agent-focus";
import { BrowserViewDrawHolds } from "../browser-view-draw-holds";
import { BrowserViewGuestThrottling } from "../browser-view-guest-throttling";
import type { BrowserViewEntry } from "../browser-view-entry";
import { BrowserViewNativeCapture } from "../browser-view-native-capture";
import { BrowserViewDebugSessions } from "../debug-session-for";
import { createNativeCaptureEntry } from "./native-capture-test-fixtures";

const CAPTURE_PARAMS = {
  quality: 80,
  maxFramesPerSecond: 30,
  maxWidth: 800,
  maxHeight: 600,
};
const SILENT_SINK = {
  frame: () => undefined,
  drawState: () => undefined,
  failed: () => undefined,
};

const PRESS: BrowserCdpInputCommand = {
  kind: "cdpDispatchMouseEvent",
  type: "mousePressed",
  x: 10,
  y: 10,
  button: "left",
  clickCount: 1,
  deltaX: null,
  deltaY: null,
};
const MOVE: BrowserCdpInputCommand = { ...PRESS, type: "mouseMoved" };

/** The capture's own CDP session, as the fake guest attaches it. */
const CAPTURE_SESSION = "capture";

function setup() {
  const contents = new FakeWebContents();
  contents.debugger.responses.set("Target.getTargetInfo", {
    targetInfo: { targetId: "guest", type: "webview" },
  });
  contents.debugger.responses.set("Target.attachToTarget", {
    sessionId: CAPTURE_SESSION,
  });
  const entry = createNativeCaptureEntry(contents);
  /** Window-drawing holds, as main's background-rendering demand counts them. */
  const windowHolds: BrowserViewEntry[] = [];
  const debugSessions = new BrowserViewDebugSessions({
    onDetached: () => undefined,
    isOnScreen: () => false,
  });
  const capture = new BrowserViewNativeCapture({
    debugSessions,
    drawHolds: new BrowserViewDrawHolds(() => false),
    throttling: new BrowserViewGuestThrottling(),
    drawSignal: { current: () => "drawing", subscribe: () => () => undefined },
    presentDialog: async () => false,
    remoteDialogHeldChanged: () => undefined,
    devicePixelRatio: () => 1,
    holdWindowDrawing: (held) => {
      windowHolds.push(held);
      let released = false;
      return {
        release: () => {
          if (released) return;
          released = true;
          windowHolds.splice(windowHolds.indexOf(held), 1);
        },
      };
    },
    now: () => Date.now(),
  });
  const takeovers: string[] = [];
  const interactions: BrowserViewEntry[] = [];
  capture.onTakeover(({ trigger }) => takeovers.push(trigger));
  capture.onInteraction((interacted) => interactions.push(interacted));
  return {
    contents,
    entry,
    capture,
    debugSessions,
    takeovers,
    interactions,
    windowHolds,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("BrowserViewNativeCapture input reporting", () => {
  it("reports a desktop interaction even when capture is not running", () => {
    const h = setup();
    h.capture.observeDesktopInput(h.entry, "pointer");
    expect(h.interactions).toEqual([h.entry]);
  });

  it("reports takeover only while capture is running", () => {
    vi.useFakeTimers();
    const h = setup();
    h.capture.observeDesktopInput(h.entry, "pointer");
    const source = h.capture.createSource(h.entry);
    source.start(
      { quality: 80, maxFramesPerSecond: 30, maxWidth: 800, maxHeight: 600 },
      {
        frame: () => undefined,
        drawState: () => undefined,
        failed: () => undefined,
      },
    );
    vi.advanceTimersByTime(500);
    h.capture.observeDesktopInput(h.entry, "keyboard");
    expect(h.takeovers).toEqual(["keyboard"]);
    source.stop();
  });

  it("shares one 500 ms pacing window between interaction and takeover", () => {
    vi.useFakeTimers();
    const h = setup();
    const source = h.capture.createSource(h.entry);
    source.start(
      { quality: 80, maxFramesPerSecond: 30, maxWidth: 800, maxHeight: 600 },
      {
        frame: () => undefined,
        drawState: () => undefined,
        failed: () => undefined,
      },
    );
    h.capture.observeDesktopInput(h.entry, "pointer");
    vi.advanceTimersByTime(499);
    h.capture.observeDesktopInput(h.entry, "keyboard");
    expect(h.interactions).toEqual([h.entry]);
    expect(h.takeovers).toEqual(["pointer"]);
    vi.advanceTimersByTime(1);
    h.capture.observeDesktopInput(h.entry, "wheel");
    expect(h.interactions).toEqual([h.entry, h.entry]);
    expect(h.takeovers).toEqual(["pointer", "wheel"]);
    source.stop();
  });

  it("fences injected input through its 150 ms grace period", async () => {
    vi.useFakeTimers();
    const h = setup();
    const source = h.capture.createSource(h.entry);
    source.start(
      { quality: 80, maxFramesPerSecond: 30, maxWidth: 800, maxHeight: 600 },
      {
        frame: () => undefined,
        drawState: () => undefined,
        failed: () => undefined,
      },
    );
    await h.capture.withInjectedInput(h.entry, PRESS, async () => {
      h.capture.observeDesktopInput(h.entry, "pointer");
    });
    vi.advanceTimersByTime(149);
    h.capture.observeDesktopInput(h.entry, "wheel");
    expect(h.interactions).toEqual([]);
    expect(h.takeovers).toEqual([]);
    vi.advanceTimersByTime(1);
    h.capture.observeDesktopInput(h.entry, "keyboard");
    expect(h.interactions).toEqual([h.entry]);
    expect(h.takeovers).toEqual(["keyboard"]);
    source.stop();
  });

  it("reports a keyboard interaction and takeover during injected input", async () => {
    const h = setup();
    const source = h.capture.createSource(h.entry);
    source.start(
      { quality: 80, maxFramesPerSecond: 30, maxWidth: 800, maxHeight: 600 },
      {
        frame: () => undefined,
        drawState: () => undefined,
        failed: () => undefined,
      },
    );

    await h.capture.withInjectedInput(h.entry, PRESS, async () => {
      h.capture.observeDesktopInput(h.entry, "keyboard");
    });

    expect(h.interactions).toEqual([h.entry]);
    expect(h.takeovers).toEqual(["keyboard"]);
    source.stop();
  });

  it("reports a keyboard interaction and takeover during the injected-input grace period", async () => {
    vi.useFakeTimers();
    const h = setup();
    const source = h.capture.createSource(h.entry);
    source.start(
      { quality: 80, maxFramesPerSecond: 30, maxWidth: 800, maxHeight: 600 },
      {
        frame: () => undefined,
        drawState: () => undefined,
        failed: () => undefined,
      },
    );

    await h.capture.withInjectedInput(h.entry, PRESS, async () => undefined);
    vi.advanceTimersByTime(149);
    h.capture.observeDesktopInput(h.entry, "keyboard");

    expect(h.interactions).toEqual([h.entry]);
    expect(h.takeovers).toEqual(["keyboard"]);
    source.stop();
  });

  it("reports the person's press while an injected press that arrived is unanswered", () => {
    vi.useFakeTimers();
    const h = setup();
    const source = h.capture.createSource(h.entry);
    source.start(CAPTURE_PARAMS, SILENT_SINK);

    // A press whose handler opened a dialog: Chromium answers it only once
    // the dialog closes.
    void h.capture.withInjectedInput(
      h.entry,
      PRESS,
      () => new Promise<void>(() => undefined),
    );
    h.capture.observeDesktopInput(h.entry, "pointer");
    expect(h.takeovers).toEqual([]);

    vi.advanceTimersByTime(60_000);
    h.capture.observeDesktopInput(h.entry, "pointer");
    expect(h.takeovers).toEqual(["pointer"]);
    source.stop();
  });

  it("reports the person's press while an injected input that presses nothing is unanswered", () => {
    const h = setup();
    const source = h.capture.createSource(h.entry);
    source.start(CAPTURE_PARAMS, SILENT_SINK);

    void h.capture.withInjectedInput(
      h.entry,
      MOVE,
      () => new Promise<void>(() => undefined),
    );
    h.capture.observeDesktopInput(h.entry, "pointer");

    expect(h.takeovers).toEqual(["pointer"]);
    source.stop();
  });

  it("fences each of two injected presses in flight once", () => {
    const h = setup();
    const source = h.capture.createSource(h.entry);
    source.start(CAPTURE_PARAMS, SILENT_SINK);

    for (let press = 0; press < 2; press += 1) {
      void h.capture.withInjectedInput(
        h.entry,
        PRESS,
        () => new Promise<void>(() => undefined),
      );
    }
    h.capture.observeDesktopInput(h.entry, "pointer");
    h.capture.observeDesktopInput(h.entry, "pointer");
    expect(h.takeovers).toEqual([]);

    h.capture.observeDesktopInput(h.entry, "pointer");
    expect(h.takeovers).toEqual(["pointer"]);
    source.stop();
  });

  it("stops fencing for an injected press that never arrived once its grace ends", async () => {
    vi.useFakeTimers();
    const h = setup();
    const source = h.capture.createSource(h.entry);
    source.start(CAPTURE_PARAMS, SILENT_SINK);

    await h.capture.withInjectedInput(h.entry, PRESS, async () => undefined);
    vi.advanceTimersByTime(150);
    h.capture.observeDesktopInput(h.entry, "pointer");

    expect(h.takeovers).toEqual(["pointer"]);
    source.stop();
  });
});

describe("BrowserViewNativeCapture window drawing", () => {
  it("holds the guest's window drawing for as long as any capture of it runs", () => {
    const h = setup();
    const first = h.capture.createSource(h.entry);
    const second = h.capture.createSource(h.entry);

    first.start(CAPTURE_PARAMS, SILENT_SINK);
    second.start(CAPTURE_PARAMS, SILENT_SINK);
    expect(h.windowHolds).toEqual([h.entry, h.entry]);

    first.stop();
    expect(h.windowHolds).toEqual([h.entry]);

    second.stop();
    expect(h.windowHolds).toEqual([]);
  });

  it("takes no hold for a capture stopped before it started", () => {
    const h = setup();
    const source = h.capture.createSource(h.entry);

    source.stop();
    source.start(CAPTURE_PARAMS, SILENT_SINK);

    expect(h.windowHolds).toEqual([]);
  });
});

describe("BrowserViewNativeCapture navigations", () => {
  async function captureFrames(h: {
    readonly contents: FakeWebContents;
    readonly entry: BrowserViewEntry;
    readonly capture: BrowserViewNativeCapture;
  }) {
    const generations: number[] = [];
    const source = h.capture.createSource(h.entry);
    source.start(CAPTURE_PARAMS, {
      ...SILENT_SINK,
      frame: (frame) => generations.push(frame.navigationGeneration),
    });
    await vi.waitFor(() =>
      expect(
        h.contents.debugger.commands.some(
          (command) => command.method === "Page.startScreencast",
        ),
      ).toBe(true),
    );
    let sessionId = 30;
    const frame = (): void => {
      sessionId += 1;
      h.contents.debugger.emitMessage(
        "Page.screencastFrame",
        {
          sessionId,
          data: "AQI=",
          metadata: {
            offsetTop: 0,
            pageScaleFactor: 1,
            deviceWidth: 800,
            deviceHeight: 500,
            scrollOffsetX: 0,
            scrollOffsetY: 0,
            timestamp: Date.now() / 1_000,
          },
        },
        CAPTURE_SESSION,
      );
    };
    return { source, generations, frame };
  }

  it("gives a capture the guest's navigations, including one in flight when it starts", async () => {
    const h = setup();
    h.capture.observeNavigation(h.entry, "start");
    const capture = await captureFrames(h);
    capture.frame();
    capture.frame();
    expect(capture.source.settledNavigationGeneration()).toBeNull();
    h.capture.observeNavigation(h.entry, "stop");
    capture.frame();
    capture.frame();

    expect(capture.generations).toEqual([1, 2, 3, 3]);
    expect(capture.source.settledNavigationGeneration()).toBe(3);
    expect(capture.source.newestViewGeneration()).toBe(2);
    capture.source.stop();
  });

  it("counts a commit against one started navigation, not all of them", async () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(0);
    const h = setup();
    h.capture.observeNavigation(h.entry, "start");
    h.capture.observeNavigation(h.entry, "start");
    h.capture.observeNavigation(h.entry, "commit");
    // Past the paint-holding limit, so only the outstanding start counts.
    now.mockReturnValue(60_000);
    const capture = await captureFrames(h);
    capture.frame();
    capture.frame();

    expect(capture.generations).toEqual([1, 2]);
    capture.source.stop();
  });

  it("starts a capture outside any navigation once the last one stopped", async () => {
    const h = setup();
    h.capture.observeNavigation(h.entry, "start");
    h.capture.observeNavigation(h.entry, "stop");
    const capture = await captureFrames(h);
    capture.frame();
    capture.frame();

    expect(capture.generations).toEqual([0, 0]);
    capture.source.stop();
  });
});

describe("BrowserViewNativeCapture capture session", () => {
  it("keeps its own session's end out of an agent's read of the guest", async () => {
    const h = setup();
    const frameTree = {
      frameTree: { frame: { id: "root", url: "https://example.test/" } },
    };
    h.contents.debugger.responses.set("Page.getFrameTree", frameTree);
    const agent = h.debugSessions.ensure(h.entry);
    await agent.acquire().ready();
    const source = h.capture.createSource(h.entry);
    source.start(CAPTURE_PARAMS, SILENT_SINK);
    await vi.waitFor(() =>
      expect(h.contents.debugger.commands).toContainEqual({
        method: "Page.startScreencast",
        params: expect.anything(),
        sessionId: CAPTURE_SESSION,
      }),
    );
    h.contents.debugger.deferResponse("Page.getFrameTree", undefined);
    const read = agent.dispatch({ kind: "root" }, { kind: "cdpGetFrameTree" });
    await vi.waitFor(() =>
      expect(
        h.contents.debugger.commands.some(
          (command) =>
            command.method === "Page.getFrameTree" &&
            command.sessionId === undefined,
        ),
      ).toBe(true),
    );

    h.contents.debugger.emitMessage(
      "Target.detachedFromTarget",
      { sessionId: CAPTURE_SESSION },
      undefined,
    );
    h.contents.debugger.resolveResponse(
      "Page.getFrameTree",
      undefined,
      frameTree,
    );

    await expect(read).resolves.toMatchObject({
      kind: "cdpGetFrameTree",
      ok: true,
    });
    source.stop();
  });
});

describe("BrowserViewNativeCapture logical viewport", () => {
  it("uses the guest's page zoom when reporting a captured frame", async () => {
    const h = setup();
    vi.spyOn(h.contents, "getZoomFactor").mockReturnValue(1.25);
    const frames: Array<{ width: number; height: number }> = [];
    const source = h.capture.createSource(h.entry);
    source.start(
      { quality: 80, maxFramesPerSecond: 30, maxWidth: 800, maxHeight: 600 },
      {
        frame: (frame) =>
          frames.push({
            width: frame.logicalViewport.width,
            height: frame.logicalViewport.height,
          }),
        drawState: () => undefined,
        failed: () => undefined,
      },
    );
    await vi.waitFor(() =>
      expect(
        h.contents.debugger.commands.some(
          (command) => command.method === "Page.startScreencast",
        ),
      ).toBe(true),
    );

    h.contents.debugger.emitMessage(
      "Page.screencastFrame",
      {
        sessionId: 17,
        data: "AQI=",
        metadata: {
          offsetTop: 0,
          pageScaleFactor: 1,
          deviceWidth: 800,
          deviceHeight: 500,
          scrollOffsetX: 0,
          scrollOffsetY: 0,
          timestamp: Date.now() / 1_000,
        },
      },
      CAPTURE_SESSION,
    );

    expect(frames).toEqual([{ width: 640, height: 400 }]);
    source.stop();
  });

  it("uses zoom 1 if the guest is destroyed before a frame is handled", async () => {
    const h = setup();
    const getZoomFactor = vi
      .spyOn(h.contents, "getZoomFactor")
      .mockReturnValue(1.25);
    const debuggerPort = h.contents.debugger;
    const frames: Array<{ width: number; height: number }> = [];
    const source = h.capture.createSource(h.entry);
    source.start(
      { quality: 80, maxFramesPerSecond: 30, maxWidth: 800, maxHeight: 600 },
      {
        frame: (frame) =>
          frames.push({
            width: frame.logicalViewport.width,
            height: frame.logicalViewport.height,
          }),
        drawState: () => undefined,
        failed: () => undefined,
      },
    );
    await vi.waitFor(() =>
      expect(
        debuggerPort.commands.some(
          (command) => command.method === "Page.startScreencast",
        ),
      ).toBe(true),
    );
    h.contents.destroyed = true;

    debuggerPort.emitMessage(
      "Page.screencastFrame",
      {
        sessionId: 18,
        data: "AQI=",
        metadata: {
          offsetTop: 0,
          pageScaleFactor: 1,
          deviceWidth: 800,
          deviceHeight: 500,
          scrollOffsetX: 0,
          scrollOffsetY: 0,
          timestamp: Date.now() / 1_000,
        },
      },
      CAPTURE_SESSION,
    );
    expect(frames).toEqual([]);
    await vi.waitFor(() =>
      expect(
        debuggerPort.commands.filter(
          (command) => command.method === "Page.startScreencast",
        ),
      ).toHaveLength(2),
    );

    debuggerPort.emitMessage(
      "Page.screencastFrame",
      {
        sessionId: 19,
        data: "AQI=",
        metadata: {
          offsetTop: 0,
          pageScaleFactor: 1,
          deviceWidth: 800,
          deviceHeight: 500,
          scrollOffsetX: 0,
          scrollOffsetY: 0,
          timestamp: Date.now() / 1_000,
        },
      },
      CAPTURE_SESSION,
    );

    expect(frames).toEqual([{ width: 800, height: 500 }]);
    expect(getZoomFactor).toHaveBeenCalledTimes(1);
    source.stop();
  });
});
