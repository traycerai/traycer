import { afterEach, assert, describe, expect, it, vi } from "vitest";
import { FakeWebContents } from "../../debug/__tests__/browser-debug-session-test-support";
import { BrowserViewDrawHolds } from "../browser-view-draw-holds";
import { BrowserViewGuestRest } from "../browser-view-guest-rest";
import { BrowserViewGuestThrottling } from "../browser-view-guest-throttling";
import { BrowserViewGuestDrawingHolds } from "../browser-view-guest-drawing";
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
  const holdWindowDrawing = (held: BrowserViewEntry): { release(): void } => {
    windowHolds.push(held);
    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        windowHolds.splice(windowHolds.indexOf(held), 1);
      },
    };
  };
  const drawHolds = new BrowserViewDrawHolds(() => false);
  const throttling = new BrowserViewGuestThrottling();
  const capture = new BrowserViewNativeCapture({
    debugSessions,
    drawing: new BrowserViewGuestDrawingHolds({
      drawHolds,
      throttling,
      holdWindowDrawing,
      now: () => Date.now(),
      rest: new BrowserViewGuestRest({
        drawHolds,
        throttling,
        holdWindowDrawing,
        pickReset: () => "copy",
      }),
    }),
    drawSignal: { current: () => "drawing", subscribe: () => () => undefined },
    presentDialog: async () => ({ accepted: false, userInput: "" }),
    dialogInputHeldChanged: () => undefined,
    devicePixelRatio: () => 1,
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

describe("BrowserViewNativeCapture dialogs", () => {
  it("blocks an adopted capture behind an open Electron alert", async () => {
    const h = setup();
    // Set inside Electron's listener, where control flow cannot follow it.
    const builtin: {
      answer: ((accepted: boolean, userInput: string) => void) | null;
    } = { answer: null };
    const pageAnswers: unknown[][] = [];
    h.contents.on("-run-dialog", (_info, callback) => {
      if (typeof callback !== "function") return;
      builtin.answer = (accepted, userInput) => {
        callback(accepted, userInput);
      };
    });
    expect(h.contents.listenerCount("-run-dialog")).toBe(1);
    h.capture.adopt(h.entry);

    h.contents.emit(
      "-run-dialog",
      { dialogType: "alert", messageText: "Page is waiting" },
      (accepted: unknown, userInput: unknown) => {
        pageAnswers.push([accepted, userInput]);
      },
    );
    expect(builtin.answer).not.toBeNull();

    h.contents.debugger.deferResponse("Page.enable", CAPTURE_SESSION);
    const source = h.capture.createSource(h.entry);
    const states: string[] = [];
    const drawing = Promise.withResolvers<void>();
    let pageEnableResolved = false;
    try {
      source.start(CAPTURE_PARAMS, {
        ...SILENT_SINK,
        drawState: (state) => {
          states.push(state);
          if (state === "drawing") drawing.resolve();
        },
      });
      await h.contents.debugger.until(() =>
        h.contents.debugger.commands.some(
          (command) =>
            command.method === "Page.enable" &&
            command.sessionId === CAPTURE_SESSION,
        ),
      );

      expect(states).toEqual(["blocked"]);
      expect(h.contents.listenerCount("-run-dialog")).toBe(1);

      const answer = builtin.answer;
      if (answer === null)
        throw new Error("expected Electron's alert callback");
      answer(true, "");
      expect(pageAnswers).toEqual([[true, ""]]);
      h.contents.debugger.resolveResponse("Page.enable", CAPTURE_SESSION, {});
      pageEnableResolved = true;
      await drawing.promise;

      expect(states).toEqual(["blocked", "drawing"]);
    } finally {
      if (!pageEnableResolved) {
        h.contents.debugger.resolveResponse("Page.enable", CAPTURE_SESSION, {});
      }
      const answer = builtin.answer;
      if (answer !== null && pageAnswers.length === 0) answer(false, "");
      source.stop();
      h.capture.forget(h.entry);
    }
  });
});

describe("BrowserViewNativeCapture input reporting", () => {
  it("starts capture after observer setup times out while binding installation is held", async () => {
    const h = setup();
    const source = h.capture.createSource(h.entry);
    const order: string[] = [];
    let attachment = 0;
    let heldBindingSession: string | undefined;
    h.contents.debugger.onSendCommand = (command) => {
      if (command.method === "Target.attachToTarget") {
        attachment += 1;
        h.contents.debugger.responses.set("Target.attachToTarget", {
          sessionId: `capture-${attachment}`,
        });
      }
      if (command.method === "Runtime.addBinding") {
        heldBindingSession = command.sessionId;
        h.contents.debugger.deferResponse(
          "Runtime.addBinding",
          command.sessionId,
        );
      }
    };
    assert(source.enableTextFocus);
    source.enableTextFocus(
      () => undefined,
      (supported) => {
        order.push(`ready:${supported}`);
      },
    );
    source.start(CAPTURE_PARAMS, SILENT_SINK);

    await vi.waitFor(() =>
      expect(
        h.contents.debugger.commands.some(
          (command) => command.method === "Runtime.addBinding",
        ),
      ).toBe(true),
    );
    if (heldBindingSession === undefined)
      throw new Error("observer binding installation was not held");
    await vi.waitFor(() =>
      expect(
        h.contents.debugger.commands.some(
          (command) => command.method === "Page.startScreencast",
        ),
      ).toBe(true),
    );
    order.push("cast:start");

    expect(order).toEqual(["ready:false", "cast:start"]);
    expect(
      h.contents.debugger.commands.find(
        (command) => command.method === "Runtime.addBinding",
      )?.sessionId,
    ).toBe(heldBindingSession);
    source.stop();
    h.capture.forget(h.entry);
  });

  it("forwards text-focus readiness and observations through the factory source", async () => {
    const h = setup();
    const source = h.capture.createSource(h.entry);
    const readiness: boolean[] = [];
    const observations: unknown[] = [];
    let attachment = 0;
    h.contents.debugger.onSendCommand = (command) => {
      if (command.method !== "Target.attachToTarget") return;
      attachment += 1;
      h.contents.debugger.responses.set("Target.attachToTarget", {
        sessionId: `capture-${attachment}`,
      });
    };
    assert(source.enableTextFocus);
    source.enableTextFocus(
      (observation) => observations.push(observation),
      (supported) => readiness.push(supported),
    );
    source.start(CAPTURE_PARAMS, SILENT_SINK);
    await vi.waitFor(() =>
      expect(
        h.contents.debugger.commands.some(
          (command) => command.method === "Page.startScreencast",
        ),
      ).toBe(true),
    );
    const installIndex = h.contents.debugger.commands.findIndex(
      (command) =>
        command.method === "Page.addScriptToEvaluateOnNewDocument" &&
        command.sessionId !== undefined,
    );
    const startIndex = h.contents.debugger.commands.findIndex(
      (command) => command.method === "Page.startScreencast",
    );
    expect(installIndex).toBeGreaterThanOrEqual(0);
    expect(installIndex).toBeLessThan(startIndex);
    expect(readiness).toEqual([true]);
    const eventsSessionId =
      h.contents.debugger.commands[installIndex]?.sessionId;
    if (eventsSessionId === undefined)
      throw new Error("observer installation has no events session");

    h.contents.debugger.emitMessage(
      "Runtime.bindingCalled",
      {
        name: "traycerMarkedCompositionScope",
        executionContextId: 8,
        payload: JSON.stringify({
          documentToken: "document-1",
          targetToken: null,
          editable: false,
          revision: 4,
          lastNonEditableRevision: 4,
        }),
      },
      eventsSessionId,
    );
    expect(observations).toEqual([
      {
        documentToken: "document-1",
        editable: false,
        revision: 4,
        lastNonEditableRevision: 4,
        executionContextId: 8,
      },
    ]);
    source.stop();
  });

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

  it("starts takeover pacing when capture begins after a recent interaction", () => {
    vi.useFakeTimers();
    const h = setup();
    h.capture.observeDesktopInput(h.entry, "pointer");
    vi.advanceTimersByTime(100);
    const source = h.capture.createSource(h.entry);
    source.start(CAPTURE_PARAMS, SILENT_SINK);

    vi.advanceTimersByTime(1);
    h.capture.observeDesktopInput(h.entry, "pointer");

    expect(h.interactions).toEqual([h.entry]);
    expect(h.takeovers).toEqual(["pointer"]);
    source.stop();
  });

  it("starts a fresh takeover window for a new capture", () => {
    vi.useFakeTimers();
    const h = setup();
    const first = h.capture.createSource(h.entry);
    first.start(CAPTURE_PARAMS, SILENT_SINK);
    h.capture.observeDesktopInput(h.entry, "pointer");
    first.stop();

    vi.advanceTimersByTime(100);
    const second = h.capture.createSource(h.entry);
    second.start(CAPTURE_PARAMS, SILENT_SINK);
    vi.advanceTimersByTime(1);
    h.capture.observeDesktopInput(h.entry, "keyboard");

    expect(h.takeovers).toEqual(["pointer", "keyboard"]);
    second.stop();
  });

  it("takes nothing over for a guest scroll", () => {
    const h = setup();
    const source = h.capture.createSource(h.entry);
    source.start(CAPTURE_PARAMS, SILENT_SINK);

    h.capture.observeGuestScroll(h.entry, "begin");

    expect(h.interactions).toEqual([]);
    expect(h.takeovers).toEqual([]);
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
    // The stop restarts the screencast, whose start sends the next picture.
    await h.contents.debugger.until(
      () =>
        h.contents.debugger.commands.filter(
          (command) => command.method === "Page.startScreencast",
        ).length === 2,
    );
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
  it("answers a dialog Electron's box shows when the entry's guest navigates", () => {
    const h = setup();
    // Electron's own listener, which every WebContents has before adoption.
    const boxes: unknown[] = [];
    h.contents.on("-run-dialog", (info: unknown) => boxes.push(info));
    h.capture.adopt(h.entry);
    const pageAnswers: unknown[][] = [];
    h.contents.emit(
      "-run-dialog",
      { dialogType: "confirm", messageText: "Leave?" },
      (...args: unknown[]) => pageAnswers.push(args),
    );
    expect(boxes).toHaveLength(1);

    h.contents.emit("did-start-navigation", {}, "https://a.test/", false, true);

    expect(pageAnswers).toEqual([[false, ""]]);
  });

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
