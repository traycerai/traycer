import type {
  Event as ElectronEvent,
  RenderProcessGoneDetails,
  WebFrameMain,
} from "electron";
import { afterEach, assert, describe, expect, it, vi } from "vitest";
import { FakeWebContents } from "../../debug/__tests__/browser-debug-session-test-support";
import {
  DesktopVideoHelperHost,
  type DesktopVideoHelperDebugger,
  type DesktopVideoHelperPartition,
  type DesktopVideoHelperPermissions,
  type DesktopVideoHelperRuntime,
  type DesktopVideoHelperView,
  type DesktopVideoHelperWebContents,
  type DesktopVideoHelperWindow,
} from "../../capture/desktop-video-helper-host";
import type { BrowserViewGuestDrawing } from "../browser-view-guest-drawing";
import { BrowserViewDrawHolds } from "../browser-view-draw-holds";
import { BrowserViewGuestRest } from "../browser-view-guest-rest";
import { BrowserViewGuestThrottling } from "../browser-view-guest-throttling";
import { BrowserViewGuestDrawingHolds } from "../browser-view-guest-drawing";
import type { BrowserViewEntry } from "../browser-view-entry";
import { BrowserViewNativeCapture } from "../browser-view-native-capture";
import { BrowserViewDebugSessions } from "../debug-session-for";
import { createNativeCaptureEntry } from "./native-capture-test-fixtures";
import { FIELD_SAMPLE } from "./input-event-fixtures";
import {
  BROWSER_FIELD_READER_OBSERVE,
  BROWSER_FIELD_READER_STOP,
  type BrowserFieldReaderSample,
} from "@traycer/protocol/host/browser/field-reader";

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

type GuestDebugger = FakeWebContents["debugger"];

function screencastStarts(guestDebugger: GuestDebugger): number {
  return guestDebugger.commands.filter(
    (command) => command.method === "Page.startScreencast",
  ).length;
}

/**
 * A capture's first frame waits for the guest's layout: a probe answers, and
 * a fresh cast session starts, which takes the pictures that follow.
 */
async function awaitFreshCast(
  guestDebugger: GuestDebugger,
  firstFrame: () => void,
): Promise<void> {
  const before = screencastStarts(guestDebugger);
  firstFrame();
  await vi.waitFor(() =>
    expect(screencastStarts(guestDebugger)).toBe(before + 1),
  );
}

function setup() {
  const contents = new FakeWebContents();
  /** The guest's full repaint, as Electron's WebContents offers it. */
  const invalidate = vi.fn();
  Object.assign(contents, { invalidate });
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
    isPageChanging: () => false,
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
  const guest = { rescaling: false };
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
    landedSize: () => null,
    isRescaling: (asked) => asked === entry && guest.rescaling,
    now: () => Date.now(),
  });
  const takeovers: string[] = [];
  const interactions: BrowserViewEntry[] = [];
  capture.onTakeover(({ trigger }) => takeovers.push(trigger));
  capture.onInteraction((interacted) => interactions.push(interacted));
  return {
    contents,
    guest,
    invalidate,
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

  it.each([
    { trigger: "press", unsure: true },
    { trigger: "keyboard", unsure: true },
    { trigger: "wheel", unsure: false },
  ] as const)(
    "leaves a half-typed word unsure after a desktop $trigger: $unsure",
    ({ trigger, unsure }) => {
      const h = setup();
      const { typedWord } = h.debugSessions.ensure(h.entry);
      typedWord.replace("n", "caret", true, false);

      h.capture.observeDesktopInput(h.entry, trigger);

      const keys = typedWord.replace("ni", "open word", true, true);
      expect(keys === null).toBe(unsure);
    },
  );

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

  it("gives the debug session a drawn hold when touch gestures are enabled that holds and releases that tab's drawing", async () => {
    const h = setup();
    h.contents.debugger.responses.set("Page.getLayoutMetrics", {
      cssVisualViewport: {
        pageX: 0,
        pageY: 0,
        offsetX: 0,
        offsetY: 0,
        scale: 1,
        clientWidth: 800,
        clientHeight: 600,
      },
      cssContentSize: { width: 800, height: 600 },
    });
    const source = h.capture.createSource(h.entry);
    assert(source.enableTouchGestures);
    source.enableTouchGestures({
      pageScale: () => undefined,
      tapSettled: () => undefined,
      touchGesture: () => undefined,
      touchGlide: () => undefined,
    });
    const session = h.debugSessions.ensure(h.entry);
    const lease = session.acquire();
    await lease.ready();
    h.contents.debugger.deferResponse("Input.dispatchTouchEvent", undefined);
    void session.dispatch(
      { kind: "root" },
      {
        kind: "cdpDispatchTouchEvent",
        type: "touchStart",
        touchPoints: [{ x: 40, y: 40, id: 1 }],
        modifiers: null,
        timestamp: null,
        frameDocument: null,
      },
    );
    await h.contents.debugger.until(() =>
      h.contents.debugger.commands.some(
        (command) => command.method === "Input.dispatchTouchEvent",
      ),
    );
    expect(h.windowHolds).toEqual([]);

    const onFirstDetach = (): void => {
      h.contents.debugger.off("detach", onFirstDetach);
      h.contents.debugger.rejectResponse(
        "Input.dispatchTouchEvent",
        undefined,
        new Error("target closed while handling command"),
      );
      h.contents.debugger.deferResponse("Input.dispatchTouchEvent", undefined);
    };
    h.contents.debugger.on("detach", onFirstDetach);
    lease.release();
    await h.contents.debugger.until(() => h.windowHolds.length === 1);
    expect(h.windowHolds).toEqual([h.entry]);

    h.contents.debugger.resolveResponse(
      "Input.dispatchTouchEvent",
      undefined,
      {},
    );
    await h.contents.debugger.until(() => !h.contents.debugger.isAttached());
    expect(h.windowHolds).toEqual([]);
    source.stop();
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

  it("holds a capture that starts during a navigation in flight until it stops, then sends frames of one generation", async () => {
    const h = setup();
    h.capture.observeNavigation(h.entry, "start");
    const capture = await captureFrames(h);
    capture.frame();
    capture.frame();
    expect(capture.generations).toEqual([]);
    expect(capture.source.settledNavigationGeneration()).toBeNull();
    expect(capture.source.documentGeneration()).toBe(0);
    h.capture.observeNavigation(h.entry, "stop");
    // The stop measures the old document again, and a fresh cast session
    // starts and sends the next picture.
    await vi.waitFor(() =>
      expect(screencastStarts(h.contents.debugger)).toBe(2),
    );
    capture.frame();
    capture.frame();

    expect(capture.generations).toEqual([0, 0]);
    expect(capture.source.settledNavigationGeneration()).toBe(0);
    expect(capture.source.newestViewGeneration()).toBe(0);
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
    // One navigation is still in flight, so its hold is not lifted.
    expect(capture.generations).toEqual([]);
    expect(screencastStarts(h.contents.debugger)).toBe(1);

    h.capture.observeNavigation(h.entry, "stop");
    await vi.waitFor(() =>
      expect(screencastStarts(h.contents.debugger)).toBe(2),
    );
    capture.frame();
    capture.frame();

    expect(capture.generations).toEqual([0, 0]);
    capture.source.stop();
  });

  it("reports glides while a page loads, and the end of one its commit cut off", async () => {
    const h = setup();
    const capture = await captureFrames(h);
    await awaitFreshCast(h.contents.debugger, capture.frame);
    const glides: Array<{ generation: number; active: boolean }> = [];
    assert(capture.source.enableTouchGestures);
    capture.source.enableTouchGestures({
      pageScale: () => undefined,
      tapSettled: () => undefined,
      touchGesture: () => undefined,
      touchGlide: (generation, active) => glides.push({ generation, active }),
    });
    const guestReports = (payload: Record<string, unknown>): void => {
      h.contents.debugger.emitMessage(
        "Runtime.bindingCalled",
        {
          name: "traycerTouchGestureReport",
          executionContextId: 5,
          payload: JSON.stringify(payload),
        },
        undefined,
      );
    };
    guestReports({ type: "ready" });

    h.capture.observeNavigation(h.entry, "start");
    guestReports({ type: "glide", active: true });
    guestReports({ type: "glide", active: false });
    expect(glides).toEqual([
      { generation: 0, active: true },
      { generation: 0, active: false },
    ]);

    guestReports({ type: "glide", active: true });
    h.capture.observeNavigation(h.entry, "commit");
    expect(glides.slice(2)).toEqual([
      { generation: 0, active: true },
      { generation: 0, active: false },
    ]);
    capture.source.stop();
  });

  it.each([
    {
      events: ["start", "start", "ready", "commit"] as const,
      isPageChanging: false,
    },
    // The second load began after the first was ready, so it is still to come.
    {
      events: ["start", "ready", "start", "commit"] as const,
      isPageChanging: true,
    },
    { events: ["ready"] as const, isPageChanging: false },
  ])(
    "takes a ready navigation to have replaced those before it: after $events the page is changing: $isPageChanging",
    ({ events, isPageChanging }) => {
      const h = setup();

      for (const event of events) h.capture.observeNavigation(h.entry, event);

      expect(h.capture.isPageChanging(h.entry)).toBe(isPageChanging);
    },
  );

  it("starts a capture outside any navigation once the last one stopped", async () => {
    const h = setup();
    h.capture.observeNavigation(h.entry, "start");
    h.capture.observeNavigation(h.entry, "stop");
    const capture = await captureFrames(h);
    await awaitFreshCast(h.contents.debugger, capture.frame);
    expect(h.invalidate).toHaveBeenCalledTimes(1);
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

    const emit = (sessionId: number): void =>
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
    await awaitFreshCast(h.contents.debugger, () => emit(16));
    emit(17);

    expect(frames).toEqual([{ width: 640, height: 400 }]);
    source.stop();
  });

  it("sends none of a capture's frames while its guest is rescaled, and restarts it once told", async () => {
    const h = setup();
    const frames: number[] = [];
    const source = h.capture.createSource(h.entry);
    source.start(CAPTURE_PARAMS, {
      ...SILENT_SINK,
      frame: (frame) => frames.push(frame.logicalViewport.width),
    });
    const emit = (sessionId: number): void =>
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
    await h.contents.debugger.until(
      () => screencastStarts(h.contents.debugger) === 1,
    );
    await awaitFreshCast(h.contents.debugger, () => emit(21));
    emit(22);
    expect(frames).toHaveLength(1);

    h.guest.rescaling = true;
    emit(23);
    expect(frames).toHaveLength(1);
    h.guest.rescaling = false;
    const starts = screencastStarts(h.contents.debugger);
    h.capture.observeRescaled(h.entry);

    await h.contents.debugger.until(
      () => screencastStarts(h.contents.debugger) === starts + 1,
    );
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

    const emit = (sessionId: number): void =>
      debuggerPort.emitMessage(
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
    await awaitFreshCast(debuggerPort, () => emit(19));
    emit(20);

    expect(frames).toEqual([{ width: 800, height: 500 }]);
    expect(getZoomFactor).toHaveBeenCalledTimes(1);
    source.stop();
  });
});

describe("BrowserViewNativeCapture field reader", () => {
  it("keeps the capture running when a reader that worked then fails, refuses field commands, and reports again on the next document", async () => {
    const h = setup();
    const { debugger: cdp } = h.contents;
    cdp.responses.set("Page.getFrameTree", {
      frameTree: { frame: { id: "main-frame" } },
    });
    cdp.responses.set("Page.createIsolatedWorld", { executionContextId: 77 });
    cdp.responses.set("Runtime.evaluate", { result: { value: FIELD_SAMPLE } });
    cdp.responses.set(`Runtime.evaluate:${BROWSER_FIELD_READER_STOP}`, {
      result: { type: "undefined" },
    });
    const failures: string[] = [];
    const samples: BrowserFieldReaderSample[] = [];
    const source = h.capture.createSource(h.entry);
    const ready: boolean[] = [];
    const { enableTextField, setTextFieldObservation } = source;
    if (enableTextField === undefined || setTextFieldObservation === undefined)
      throw new Error("expected a source with a text field reader");
    enableTextField(
      (sample) => samples.push(sample),
      (supported) => ready.push(supported),
    );
    source.start(CAPTURE_PARAMS, {
      ...SILENT_SINK,
      failed: (reason) => failures.push(reason),
    });
    try {
      setTextFieldObservation(true, 1);
      await vi.waitFor(() => expect(samples).toHaveLength(1));
      expect(ready).toEqual([true]);

      // The reader then returns something it cannot use.
      cdp.responses.set(`Runtime.evaluate:${BROWSER_FIELD_READER_OBSERVE}`, {
        result: { value: null },
      });
      setTextFieldObservation(false, 2);
      setTextFieldObservation(true, 3);
      const documentToken = FIELD_SAMPLE.documentToken;
      const targetToken = FIELD_SAMPLE.targetToken ?? "";
      const operations = [
        {
          kind: "edit",
          documentToken,
          targetToken,
          deleteBefore: 0,
          deleteAfter: 0,
          replaceComposing: false,
          expectedSelection: null,
          text: "x",
          composing: false,
        },
        { kind: "read", documentToken, targetToken },
        {
          kind: "select",
          documentToken,
          targetToken,
          selectionStart: 0,
          selectionEnd: 1,
        },
      ] as const;
      for (const operation of operations) {
        const command = h.debugSessions
          .ensure(h.entry)
          .dispatch({ kind: "root" }, { kind: "cdpApplyTextEdit", operation });
        // Answered at once: no clock advances, so no input guard could expire.
        await expect(
          Promise.race([
            command,
            new Promise<"pending">((resolve) => {
              setTimeout(() => resolve("pending"), 0);
            }),
          ]),
        ).resolves.toEqual({
          kind: "cdpApplyTextEdit",
          ok: true,
          outcome: "target-changed",
          sample: null,
        });
      }
      expect(failures).toEqual([]);
      expect(ready).toEqual([true, false]);

      // No `setTextFieldObservation` call from here: the subscription enabled
      // before the failure reports on the next document by itself.
      const quietSamples = samples.length;
      cdp.responses.set(`Runtime.evaluate:${BROWSER_FIELD_READER_OBSERVE}`, {
        result: { value: { ...FIELD_SAMPLE, documentToken: "document-2" } },
      });
      h.capture.observeNavigation(h.entry, "start");
      h.capture.observeNavigation(h.entry, "commit");
      await vi.waitFor(() =>
        expect(samples.length).toBeGreaterThan(quietSamples),
      );
      expect(samples.at(-1)?.documentToken).toBe("document-2");
      expect(ready).toEqual([true, false, true]);
      expect(failures).toEqual([]);
    } finally {
      source.stop();
    }
  });

  it("refuses a letter for the old field once a page is there, while a further load runs", async () => {
    const h = setup();
    const { debugger: cdp } = h.contents;
    cdp.responses.set("Page.getFrameTree", {
      frameTree: { frame: { id: "main-frame" } },
    });
    cdp.responses.set("Page.createIsolatedWorld", { executionContextId: 77 });
    cdp.responses.set("Runtime.evaluate", { result: { value: FIELD_SAMPLE } });
    cdp.responses.set(`Runtime.evaluate:${BROWSER_FIELD_READER_STOP}`, {
      result: { type: "undefined" },
    });
    const samples: BrowserFieldReaderSample[] = [];
    const source = h.capture.createSource(h.entry);
    const { enableTextField, setTextFieldObservation } = source;
    if (enableTextField === undefined || setTextFieldObservation === undefined)
      throw new Error("expected a source with a text field reader");
    enableTextField(
      (sample) => samples.push(sample),
      () => undefined,
    );
    source.start(CAPTURE_PARAMS, SILENT_SINK);
    try {
      setTextFieldObservation(true, 1);
      await vi.waitFor(() => expect(samples).toHaveLength(1));

      h.capture.observeNavigation(h.entry, "start");
      h.capture.observeNavigation(h.entry, "start");
      h.capture.observeNavigation(h.entry, "commit");

      await expect(
        h.debugSessions.ensure(h.entry).dispatch(
          { kind: "root" },
          {
            kind: "cdpApplyTextEdit",
            operation: {
              kind: "edit",
              documentToken: FIELD_SAMPLE.documentToken,
              targetToken: FIELD_SAMPLE.targetToken ?? "",
              deleteBefore: 0,
              deleteAfter: 0,
              replaceComposing: false,
              expectedSelection: null,
              text: "x",
              composing: false,
            },
          },
        ),
      ).resolves.toEqual({
        kind: "cdpApplyTextEdit",
        ok: true,
        outcome: "target-changed",
        sample: null,
        compositionNotSent: true,
      });
      expect(
        cdp.commands.filter((command) => command.method === "Input.insertText"),
      ).toEqual([]);
    } finally {
      source.stop();
    }
  });
});

describe("DesktopVideoHelperHost", () => {
  class FakeHelperDebugger implements DesktopVideoHelperDebugger {
    attached = false;
    nextEvaluateResult: unknown = {};
    /** The page restriction's answer: whether no capture call is left. */
    restrictionResult: unknown = { result: { value: true } };
    /** Settles once the host has asked for that answer. */
    readonly restrictionAsked = Promise.withResolvers<void>();
    /** The page's loads and the debugger's commands, in the order sent. */
    readonly steps: Array<{
      readonly method: string;
      readonly params: Record<string, unknown>;
    }> = [];
    private readonly messageListeners: Array<
      (event: unknown, method: string, params: unknown) => void
    > = [];
    private readonly detachListeners: Array<
      (event: unknown, reason: string) => void
    > = [];

    attach(_protocolVersion: string): void {
      this.steps.push({ method: "attach", params: {} });
      this.attached = true;
    }

    detach(): void {
      this.attached = false;
      for (const listener of [...this.detachListeners]) {
        listener({}, "target closed");
      }
    }

    isAttached(): boolean {
      return this.attached;
    }

    sendCommand(
      method: string,
      commandParams: Record<string, unknown>,
    ): Promise<unknown> {
      this.steps.push({ method, params: commandParams });
      const expression = commandParams["expression"];
      if (
        method === "Runtime.evaluate" &&
        typeof expression === "string" &&
        expression.includes("getUserMedia")
      ) {
        this.restrictionAsked.resolve();
        return Promise.resolve(this.restrictionResult);
      }
      return Promise.resolve(this.nextEvaluateResult);
    }

    on(
      event: "message",
      listener: (event: unknown, method: string, params: unknown) => void,
    ): void;
    on(
      event: "detach",
      listener: (event: unknown, reason: string) => void,
    ): void;
    on(
      event: "message" | "detach",
      listener: (event: unknown, first: string, second: unknown) => void,
    ): void {
      if (event === "message") {
        this.messageListeners.push(listener);
      } else {
        this.detachListeners.push((ev, reason) => {
          listener(ev, reason, undefined);
        });
      }
    }

    removeAllListeners(): void {
      this.messageListeners.length = 0;
      this.detachListeners.length = 0;
    }
  }

  class FakeHelperWebContents implements DesktopVideoHelperWebContents {
    readonly debugger = new FakeHelperDebugger();
    destroyed = false;
    closed = false;
    private readonly heldLoads = new Map<
      string,
      {
        readonly started: PromiseWithResolvers<void>;
        readonly finished: PromiseWithResolvers<void>;
      }
    >();
    private readonly willNavigateListeners: Array<
      (event: { preventDefault(): void }, url: string) => void
    > = [];
    private readonly renderGoneListeners: Array<
      (event: ElectronEvent, details: RenderProcessGoneDetails) => void
    > = [];

    private readonly frameCreatedListeners: Array<
      (
        event: ElectronEvent,
        details: { readonly frame: { readonly parent: unknown } | null },
      ) => void
    > = [];

    isDestroyed(): boolean {
      return this.destroyed;
    }

    /** Leaves a later load of `url` unfinished until `finish`. */
    holdLoad(url: string): {
      readonly started: Promise<void>;
      readonly finish: () => void;
    } {
      const started = Promise.withResolvers<void>();
      const finished = Promise.withResolvers<void>();
      this.heldLoads.set(url, { started, finished });
      return { started: started.promise, finish: () => finished.resolve() };
    }

    loadURL(url: string): Promise<void> {
      this.debugger.steps.push({ method: "loadURL", params: { url } });
      const held = this.heldLoads.get(url);
      if (held === undefined) return Promise.resolve();
      held.started.resolve();
      return held.finished.promise;
    }

    close(): void {
      this.closed = true;
      this.destroyed = true;
    }

    setWindowOpenHandler(_handler: () => { readonly action: "deny" }): void {}

    on(
      event: "will-navigate",
      listener: (event: { preventDefault(): void }, url: string) => void,
    ): void;
    on(
      event: "render-process-gone",
      listener: (
        event: ElectronEvent,
        details: RenderProcessGoneDetails,
      ) => void,
    ): void;
    on(
      event: "frame-created",
      listener: (
        event: ElectronEvent,
        details: { readonly frame: { readonly parent: unknown } | null },
      ) => void,
    ): void;
    on(
      event: "will-navigate" | "render-process-gone" | "frame-created",
      listener:
        | ((event: { preventDefault(): void }, url: string) => void)
        | ((event: ElectronEvent, details: RenderProcessGoneDetails) => void)
        | ((
            event: ElectronEvent,
            details: { readonly frame: { readonly parent: unknown } | null },
          ) => void),
    ): void {
      if (event === "frame-created") {
        this.frameCreatedListeners.push(
          listener as (
            event: ElectronEvent,
            details: { readonly frame: { readonly parent: unknown } | null },
          ) => void,
        );
      } else if (event === "will-navigate") {
        this.willNavigateListeners.push(
          listener as (event: { preventDefault(): void }, url: string) => void,
        );
      } else {
        this.renderGoneListeners.push(
          listener as (
            event: ElectronEvent,
            details: RenderProcessGoneDetails,
          ) => void,
        );
      }
    }

    emitRenderProcessGone(details: RenderProcessGoneDetails): void {
      const fakeEvent: ElectronEvent = {
        preventDefault: () => undefined,
        defaultPrevented: false,
      };
      for (const listener of [...this.renderGoneListeners]) {
        listener(fakeEvent, details);
      }
    }

    emitFrameCreated(frame: { readonly parent: unknown } | null): void {
      const fakeEvent: ElectronEvent = {
        preventDefault: () => undefined,
        defaultPrevented: false,
      };
      for (const listener of [...this.frameCreatedListeners]) {
        listener(fakeEvent, { frame });
      }
    }

    removeAllListeners(): void {
      this.frameCreatedListeners.length = 0;
      this.willNavigateListeners.length = 0;
      this.renderGoneListeners.length = 0;
    }
  }

  class FakeHelperView implements DesktopVideoHelperView {
    readonly webContents = new FakeHelperWebContents();
    setBounds(
      _bounds: Parameters<DesktopVideoHelperView["setBounds"]>[0],
    ): void {}
  }

  class FakeHelperWindow implements DesktopVideoHelperWindow {
    destroyed = false;
    readonly views: DesktopVideoHelperView[] = [];
    private readonly closedListeners: Array<() => void> = [];

    isDestroyed(): boolean {
      return this.destroyed;
    }

    destroy(): void {
      if (this.destroyed) return;
      this.destroyed = true;
      for (const listener of [...this.closedListeners]) listener();
    }

    addView(view: DesktopVideoHelperView): void {
      this.views.push(view);
    }

    removeView(view: DesktopVideoHelperView): void {
      const idx = this.views.indexOf(view);
      if (idx >= 0) this.views.splice(idx, 1);
    }

    onClosed(listener: () => void): void {
      this.closedListeners.push(listener);
    }
  }

  class FakeHelperPartition implements DesktopVideoHelperPartition {
    readonly configuredTargets: Array<{
      readonly permissions: DesktopVideoHelperPermissions;
      readonly readTargetMainFrame: () => WebFrameMain | null;
    }> = [];
    clearHandlersCalls = 0;

    configureForTarget(
      permissions: DesktopVideoHelperPermissions,
      readTargetMainFrame: () => WebFrameMain | null,
    ): void {
      this.configuredTargets.push({ permissions, readTargetMainFrame });
    }

    clearHandlers(): void {
      this.clearHandlersCalls += 1;
    }
  }

  function createVideoHelperHarness() {
    const createdWindows: FakeHelperWindow[] = [];
    const createdPartitions = new Map<string, FakeHelperPartition>();
    const partitionCreationOrder: string[] = [];
    const viewCreationPartitions: string[] = [];
    const createdViews: FakeHelperView[] = [];
    const intervalCallbacks = new Set<{ fn: () => void; intervalMs: number }>();
    const heldDraws: Array<{
      readonly entry: BrowserViewEntry;
      releaseCount: number;
    }> = [];
    const closedNotifications: Array<{ helperId: string; reason: string }> = [];
    const cdpEvents: Array<{
      helperId: string;
      method: string;
      params: unknown;
    }> = [];
    let cpuShort = false;
    let throwOnCreateView: Error | null = null;
    let throwOnCreateHiddenWindow: Error | null = null;
    let nextView: FakeHelperView | null = null;

    const runtime: DesktopVideoHelperRuntime = {
      createHiddenWindow: () => {
        if (throwOnCreateHiddenWindow !== null) throw throwOnCreateHiddenWindow;
        const win = new FakeHelperWindow();
        createdWindows.push(win);
        return win;
      },
      createPartition: (partitionName) => {
        partitionCreationOrder.push(partitionName);
        const partition = new FakeHelperPartition();
        createdPartitions.set(partitionName, partition);
        return partition;
      },
      createView: (partitionName) => {
        if (throwOnCreateView !== null) throw throwOnCreateView;
        viewCreationPartitions.push(partitionName);
        const view = nextView ?? new FakeHelperView();
        nextView = null;
        createdViews.push(view);
        return view;
      },
      readCpuShortage: () => cpuShort,
      scheduleInterval: (fn, intervalMs) => {
        const entry = { fn, intervalMs };
        intervalCallbacks.add(entry);
        return () => intervalCallbacks.delete(entry);
      },
      scheduleTimeout: (_fn, _delayMs) => () => undefined,
    };

    const host = new DesktopVideoHelperHost({
      holdDrawn: (entry): BrowserViewGuestDrawing => {
        const record = { entry, releaseCount: 0 };
        heldDraws.push(record);
        return {
          ready: Promise.resolve(),
          isHeld: () => record.releaseCount === 0,
          release: () => {
            record.releaseCount += 1;
          },
        };
      },
      runtime,
    });

    const callbacks = {
      onCdpEvent: (
        helperId: string,
        method: "Runtime.bindingCalled",
        params: { readonly name: string; readonly payload: string },
      ) => {
        cdpEvents.push({ helperId, method, params });
      },
      onClosed: (helperId: string, reason: string) => {
        closedNotifications.push({ helperId, reason });
      },
    };

    return {
      host,
      createdWindows,
      createdPartitions,
      partitionCreationOrder,
      viewCreationPartitions,
      createdViews,
      intervalCallbacks,
      heldDraws,
      closedNotifications,
      cdpEvents,
      callbacks,
      setCpuShort: (next: boolean) => {
        cpuShort = next;
      },
      setNextView: (view: FakeHelperView) => {
        nextView = view;
      },
      setThrowOnCreateView: (error: Error | null) => {
        throwOnCreateView = error;
      },
      setThrowOnCreateHiddenWindow: (error: Error | null) => {
        throwOnCreateHiddenWindow = error;
      },
      tickIntervals: () => {
        for (const item of [...intervalCallbacks]) item.fn();
      },
    };
  }

  it("uses only a live helper's boolean false without changing the capture result", async () => {
    const h = createVideoHelperHarness();
    const owner = Symbol();
    const failed = vi.fn();
    const args = {
      helperId: "vh",
      owner,
      entry: createNativeCaptureEntry(new FakeWebContents()),
      url: "http://127.0.0.1:7777/browser-helper",
      callbacks: h.callbacks,
      viewportProbe: (expression: string) =>
        expression === "check()" ? failed : null,
    };
    await h.host.openHelper(args);
    const debug = h.createdViews[0]!.webContents.debugger;
    const evaluate = (expression: string) =>
      h.host.sendCdp("vh", owner, "Runtime.evaluate", { expression });
    const miss = { result: { type: "boolean", value: false } };
    debug.nextEvaluateResult = miss;
    await evaluate("other()");
    debug.nextEvaluateResult = { ...miss, exceptionDetails: {} };
    await evaluate("check()");
    debug.nextEvaluateResult = { result: { type: "number", value: 0 } };
    await evaluate("check()");
    expect(failed).not.toHaveBeenCalled();
    debug.nextEvaluateResult = miss;
    expect(await evaluate("check()")).toBe(miss);
    expect(failed).toHaveBeenCalledTimes(1);
    const later = Promise.withResolvers<unknown>();
    debug.nextEvaluateResult = later.promise;
    const stale = evaluate("check()");
    await h.host.openHelper(args);
    later.resolve(miss);
    expect(await stale).toBe(miss);
    expect(failed).toHaveBeenCalledTimes(1);
    h.host.dispose();
  });

  it("shares one hidden BrowserWindow across concurrent helpers and destroys it when the last closes", async () => {
    const h = createVideoHelperHarness();
    const ownerA = Symbol("owner-a");
    const ownerB = Symbol("owner-b");
    const entryA = createNativeCaptureEntry(new FakeWebContents());
    const entryB = createNativeCaptureEntry(new FakeWebContents());

    await h.host.openHelper({
      helperId: "vh-a",
      owner: ownerA,
      entry: entryA,
      url: "http://127.0.0.1:7777/browser-helper",
      callbacks: h.callbacks,
    });
    await h.host.openHelper({
      helperId: "vh-b",
      owner: ownerB,
      entry: entryB,
      url: "http://127.0.0.1:7777/browser-helper",
      callbacks: h.callbacks,
    });

    expect(h.createdWindows).toHaveLength(1);
    expect(h.host.hasHelperWindow()).toBe(true);
    expect(h.host.activeHelperCount()).toBe(2);
    expect(h.createdWindows[0]?.views).toHaveLength(2);

    h.host.closeForOwner("vh-a", ownerA);
    expect(h.host.hasHelperWindow()).toBe(true);
    expect(h.createdWindows[0]?.isDestroyed()).toBe(false);
    expect(h.host.activeHelperCount()).toBe(1);

    h.host.closeForOwner("vh-b", ownerB);
    expect(h.host.hasHelperWindow()).toBe(false);
    expect(h.createdWindows[0]?.isDestroyed()).toBe(true);
    expect(h.host.activeHelperCount()).toBe(0);
    h.host.dispose();
  });

  it("reuses partition slots across close/reopen without overwriting concurrent tab handlers", async () => {
    const h = createVideoHelperHarness();
    const ownerA = Symbol("owner-a");
    const ownerB = Symbol("owner-b");
    const ownerC = Symbol("owner-c");
    const contentsA = new FakeWebContents();
    const contentsB = new FakeWebContents();
    const contentsC = new FakeWebContents();
    let readsA = 0;
    let readsB = 0;
    Object.defineProperty(contentsA, "mainFrame", {
      get: () => {
        readsA += 1;
        return null;
      },
    });
    Object.defineProperty(contentsB, "mainFrame", {
      get: () => {
        readsB += 1;
        return null;
      },
    });

    await h.host.openHelper({
      helperId: "vh-a",
      owner: ownerA,
      entry: createNativeCaptureEntry(contentsA),
      url: "http://127.0.0.1:7001/browser-helper",
      callbacks: h.callbacks,
    });
    await h.host.openHelper({
      helperId: "vh-b",
      owner: ownerB,
      entry: createNativeCaptureEntry(contentsB),
      url: "http://127.0.0.1:7002/browser-helper",
      callbacks: h.callbacks,
    });

    const partition0 = h.createdPartitions.get("video-helper-slot-0");
    const partition1 = h.createdPartitions.get("video-helper-slot-1");
    expect(partition0).toBeDefined();
    expect(partition1).toBeDefined();
    expect(partition0?.clearHandlersCalls).toBe(0);
    expect(partition0?.configuredTargets).toHaveLength(1);
    expect(partition1?.configuredTargets).toHaveLength(1);
    const grants = (
      partition: FakeHelperPartition | undefined,
      port: number,
    ): boolean | undefined =>
      partition?.configuredTargets
        .at(-1)
        ?.permissions.allowsCheck("media", `http://127.0.0.1:${port}/`);
    expect([grants(partition0, 7001), grants(partition0, 7002)]).toEqual([
      true,
      false,
    ]);
    expect([grants(partition1, 7002), grants(partition1, 7001)]).toEqual([
      true,
      false,
    ]);
    partition0?.configuredTargets[0]?.readTargetMainFrame();
    partition1?.configuredTargets[0]?.readTargetMainFrame();
    expect(readsA).toBe(1);
    expect(readsB).toBe(1);

    h.host.closeForOwner("vh-a", ownerA);
    expect(partition0?.clearHandlersCalls).toBe(1);
    expect(partition1?.clearHandlersCalls).toBe(0);

    await h.host.openHelper({
      helperId: "vh-c",
      owner: ownerC,
      entry: createNativeCaptureEntry(contentsC),
      url: "http://127.0.0.1:7003/browser-helper",
      callbacks: h.callbacks,
    });

    expect(h.partitionCreationOrder).toEqual([
      "video-helper-slot-0",
      "video-helper-slot-1",
    ]);
    expect(h.viewCreationPartitions).toEqual([
      "video-helper-slot-0",
      "video-helper-slot-1",
      "video-helper-slot-0",
    ]);
    expect(partition1?.clearHandlersCalls).toBe(0);
    expect([grants(partition0, 7003), grants(partition0, 7001)]).toEqual([
      true,
      false,
    ]);
    h.host.dispose();
  });

  /** A newly opened helper, with the permissions its partition was given. */
  async function openedHelper(helperUrl: string): Promise<{
    readonly host: DesktopVideoHelperHost;
    readonly permissions: DesktopVideoHelperPermissions;
    readonly close: () => void;
  }> {
    const h = createVideoHelperHarness();
    const owner = Symbol("owner-origin");
    await h.host.openHelper({
      helperId: "vh-origin",
      owner,
      entry: createNativeCaptureEntry(new FakeWebContents()),
      url: helperUrl,
      callbacks: h.callbacks,
    });
    const target = h.createdPartitions.get("video-helper-slot-0")
      ?.configuredTargets[0];
    if (target === undefined) throw new Error("expected a configured target");
    return {
      host: h.host,
      permissions: target.permissions,
      close: () => h.host.closeForOwner("vh-origin", owner),
    };
  }

  it("grants permissions to the helper's own origin only, in the form Electron reports it", async () => {
    const helperUrl = "http://127.0.0.1:5123/session/browser-helper";
    const { host, permissions } = await openedHelper(helperUrl);

    const answers = Object.fromEntries(
      [
        // Electron reports an origin with a trailing slash.
        "http://127.0.0.1:5123/",
        helperUrl,
        // A port the helper's port is a prefix of.
        "http://127.0.0.1:51234/",
        "http://localhost:5123/",
        "https://127.0.0.1:5123/",
        "not a url",
        "",
      ].map((url) => [
        url,
        [
          permissions.allowsCheck("media", url),
          permissions.allowsRequest("display-capture", url, ["video"], true),
        ],
      ]),
    );

    expect(answers).toEqual({
      "http://127.0.0.1:5123/": [true, true],
      [helperUrl]: [true, true],
      "http://127.0.0.1:51234/": [false, false],
      "http://localhost:5123/": [false, false],
      "https://127.0.0.1:5123/": [false, false],
      "not a url": [false, false],
      "": [false, false],
    });
    host.dispose();
  });

  it("lets the helper page request no camera or microphone, and no other permission than the tab capture", async () => {
    const helperUrl = "http://127.0.0.1:5123/session/browser-helper";
    const { host, permissions } = await openedHelper(helperUrl);
    const names = ["media", "display-capture", "geolocation", "notifications"];

    // A `media` request is what `getUserMedia` makes for camera and microphone.
    expect(
      names.filter((name) =>
        permissions.allowsRequest(name, helperUrl, ["video"], true),
      ),
    ).toEqual(["display-capture"]);
    // A capture that asks for audio would hand the page the system sound.
    expect(
      [["video"], ["audio", "video"], ["audio"]].map((mediaTypes) =>
        permissions.allowsRequest(
          "display-capture",
          helperUrl,
          mediaTypes,
          true,
        ),
      ),
    ).toEqual([true, false, false]);
    // A frame inside the page is not the page.
    expect(
      permissions.allowsRequest("display-capture", helperUrl, ["video"], false),
    ).toBe(false);
    // A `media` check opens no device.
    expect(
      names.filter((name) =>
        permissions.allowsCheck(name, "http://127.0.0.1:5123/"),
      ),
    ).toEqual(["media"]);
    host.dispose();
  });

  it("refuses the tab capture once the helper is closed", async () => {
    const helperUrl = "http://127.0.0.1:5123/session/browser-helper";
    const { host, permissions, close } = await openedHelper(helperUrl);
    const request = (): boolean =>
      permissions.allowsRequest("display-capture", helperUrl, ["video"], true);
    expect(request()).toBe(true);

    close();

    expect(request()).toBe(false);
    host.dispose();
  });

  it.each([
    { created: "a child frame", frame: { parent: {} } },
    { created: "a frame it cannot name", frame: null },
  ])("closes the helper whose page creates $created", async ({ frame }) => {
    const h = createVideoHelperHarness();
    await h.host.openHelper({
      helperId: "vh-frame",
      owner: Symbol("owner-frame"),
      entry: createNativeCaptureEntry(new FakeWebContents()),
      url: "http://127.0.0.1:7777/browser-helper",
      callbacks: h.callbacks,
    });
    const view = h.createdViews[0];
    if (view === undefined) throw new Error("expected helper view");

    view.webContents.emitFrameCreated(frame);

    expect(h.closedNotifications).toEqual([
      { helperId: "vh-frame", reason: "helper-frame-created" },
    ]);
    expect(view.webContents.closed).toBe(true);
    expect(h.heldDraws[0]?.releaseCount).toBe(1);
    expect(h.host.hasHelperWindow()).toBe(false);
    h.host.dispose();
  });

  it("keeps the helper when its own main frame is reported", async () => {
    const h = createVideoHelperHarness();
    await h.host.openHelper({
      helperId: "vh-main-frame",
      owner: Symbol("owner-main-frame"),
      entry: createNativeCaptureEntry(new FakeWebContents()),
      url: "http://127.0.0.1:7777/browser-helper",
      callbacks: h.callbacks,
    });
    const view = h.createdViews[0];
    if (view === undefined) throw new Error("expected helper view");

    view.webContents.emitFrameCreated({ parent: null });

    expect(h.closedNotifications).toEqual([]);
    expect(view.webContents.closed).toBe(false);
    expect(h.heldDraws[0]?.releaseCount).toBe(0);
    expect(h.host.hasHelperWindow()).toBe(true);
    h.host.dispose();
  });

  it("installs the removal of every getUserMedia form before the helper page loads, then checks it", async () => {
    const h = createVideoHelperHarness();
    const url = "http://127.0.0.1:7777/browser-helper";
    await h.host.openHelper({
      helperId: "vh-restrict",
      owner: Symbol("owner-restrict"),
      entry: createNativeCaptureEntry(new FakeWebContents()),
      url,
      callbacks: h.callbacks,
    });
    const inspector = h.createdViews[0]?.webContents.debugger;
    if (inspector === undefined) throw new Error("expected helper view");

    const source = inspector.steps[3]?.params["source"];
    const expression = inspector.steps[5]?.params["expression"];
    expect(inspector.steps).toEqual([
      { method: "loadURL", params: { url: "about:blank" } },
      { method: "attach", params: {} },
      { method: "Page.enable", params: {} },
      {
        method: "Page.addScriptToEvaluateOnNewDocument",
        params: { source },
      },
      { method: "loadURL", params: { url } },
      {
        method: "Runtime.evaluate",
        params: { expression, returnByValue: true },
      },
    ]);
    expect(source).toContain('"getUserMedia"');
    expect(source).toContain('"webkitGetUserMedia"');
    expect(source).toContain('"mozGetUserMedia"');
    // A check that ran the removal again would pass on an untouched page.
    expect(expression).not.toBe(source);
    h.host.dispose();
  });

  it("refuses the tab capture until the helper page is known to be restricted", async () => {
    const h = createVideoHelperHarness();
    const url = "http://127.0.0.1:7777/browser-helper";
    const view = new FakeHelperView();
    const load = view.webContents.holdLoad(url);
    const check = Promise.withResolvers<unknown>();
    view.webContents.debugger.restrictionResult = check.promise;
    h.setNextView(view);

    const opening = h.host.openHelper({
      helperId: "vh-unchecked",
      owner: Symbol("owner-unchecked"),
      entry: createNativeCaptureEntry(new FakeWebContents()),
      url,
      callbacks: h.callbacks,
    });
    await load.started;
    const target = h.createdPartitions.get("video-helper-slot-0")
      ?.configuredTargets[0];
    if (target === undefined) throw new Error("expected helper handlers");
    const request = (): boolean =>
      target.permissions.allowsRequest("display-capture", url, ["video"], true);
    expect(request()).toBe(false);

    load.finish();
    await view.webContents.debugger.restrictionAsked.promise;
    expect(request()).toBe(false);

    check.resolve({ result: { value: true } });
    await opening;
    expect(request()).toBe(true);
    h.host.dispose();
  });

  it.each([
    { answer: "a capture call left", result: { result: { value: false } } },
    { answer: "no result", result: {} },
  ])(
    "closes a helper whose page answers the restriction with $answer",
    async ({ result }) => {
      const h = createVideoHelperHarness();
      const open = {
        helperId: "vh-unrestricted",
        owner: Symbol("owner-unrestricted"),
        entry: createNativeCaptureEntry(new FakeWebContents()),
        url: "http://127.0.0.1:7777/browser-helper",
        callbacks: h.callbacks,
      };
      const view = new FakeHelperView();
      view.webContents.debugger.restrictionResult = result;
      h.setNextView(view);

      await expect(h.host.openHelper(open)).rejects.toThrow(
        "Video helper page could not be restricted.",
      );

      expect(view.webContents.closed).toBe(true);
      expect(h.heldDraws[0]?.releaseCount).toBe(1);
      await h.host.openHelper({ ...open, helperId: "vh-next" });
      expect(h.viewCreationPartitions).toEqual([
        "video-helper-slot-0",
        "video-helper-slot-0",
      ]);
      h.host.dispose();
    },
  );

  it("rejects non-loopback or non-/browser-helper URLs before holding draw or creating a window", async () => {
    const h = createVideoHelperHarness();
    const entry = createNativeCaptureEntry(new FakeWebContents());

    for (const invalidUrl of [
      "https://127.0.0.1:7777/browser-helper",
      "http://example.com:7777/browser-helper",
      "http://127.0.0.1:7777/other-path",
      "not-a-url",
    ]) {
      await expect(
        h.host.openHelper({
          helperId: "vh-invalid",
          owner: Symbol("owner"),
          entry,
          url: invalidUrl,
          callbacks: h.callbacks,
        }),
      ).rejects.toThrow();
    }

    expect(h.heldDraws).toEqual([]);
    expect(h.createdWindows).toEqual([]);
    expect(h.createdViews).toEqual([]);
    expect(h.host.hasHelperWindow()).toBe(false);
    h.host.dispose();
  });

  it("releases holdDrawn and frees the partition slot when createView or createHiddenWindow throws", async () => {
    const h = createVideoHelperHarness();
    const entry = createNativeCaptureEntry(new FakeWebContents());

    h.setThrowOnCreateView(new Error("createView boom"));
    await expect(
      h.host.openHelper({
        helperId: "vh-fail-view",
        owner: Symbol("owner-1"),
        entry,
        url: "http://127.0.0.1:7777/browser-helper",
        callbacks: h.callbacks,
      }),
    ).rejects.toThrow("createView boom");
    expect(h.heldDraws[0]?.releaseCount).toBe(1);
    expect(h.host.hasHelperWindow()).toBe(false);
    expect(
      h.createdPartitions.get("video-helper-slot-0")?.clearHandlersCalls,
    ).toBe(1);

    h.setThrowOnCreateView(null);
    h.setThrowOnCreateHiddenWindow(new Error("createWindow boom"));
    await expect(
      h.host.openHelper({
        helperId: "vh-fail-window",
        owner: Symbol("owner-2"),
        entry,
        url: "http://127.0.0.1:7777/browser-helper",
        callbacks: h.callbacks,
      }),
    ).rejects.toThrow("createWindow boom");
    expect(h.heldDraws[1]?.releaseCount).toBe(1);
    expect(h.host.hasHelperWindow()).toBe(false);

    h.setThrowOnCreateHiddenWindow(null);
    await h.host.openHelper({
      helperId: "vh-ok",
      owner: Symbol("owner-3"),
      entry,
      url: "http://127.0.0.1:7777/browser-helper",
      callbacks: h.callbacks,
    });
    expect(h.viewCreationPartitions).toEqual([
      "video-helper-slot-0",
      "video-helper-slot-0",
    ]);
    h.host.dispose();
  });

  it.each([
    { page: "its empty first page", heldUrl: "about:blank" },
    {
      page: "the helper page",
      heldUrl: "http://127.0.0.1:7777/browser-helper",
    },
  ])(
    "rejects an open whose helper is closed while $page never finishes loading",
    async ({ heldUrl }) => {
      const h = createVideoHelperHarness();
      const owner = Symbol("owner-loading");
      const entry = createNativeCaptureEntry(new FakeWebContents());
      const open = {
        helperId: "vh-loading",
        owner,
        entry,
        url: "http://127.0.0.1:7777/browser-helper",
        callbacks: h.callbacks,
      };
      const view = new FakeHelperView();
      const load = view.webContents.holdLoad(heldUrl);
      h.setNextView(view);

      const rejected = expect(h.host.openHelper(open)).rejects.toThrow(
        "Video helper closed while loading.",
      );
      // An open that settles without ever loading that page fails here.
      await Promise.race([load.started, rejected]);
      h.host.closeForOwner("vh-loading", owner);

      // Without the close ending the open, this never settles and the test's
      // own timeout fails it.
      await rejected;
      expect(h.heldDraws[0]?.releaseCount).toBe(1);
      await h.host.openHelper({ ...open, helperId: "vh-next" });
      expect(h.viewCreationPartitions).toEqual([
        "video-helper-slot-0",
        "video-helper-slot-0",
      ]);
      h.host.dispose();
    },
  );

  it("keeps the helper that replaced one still loading under the same id", async () => {
    const h = createVideoHelperHarness();
    const owner = Symbol("owner-replaced");
    const open = {
      helperId: "vh-same",
      owner,
      entry: createNativeCaptureEntry(new FakeWebContents()),
      url: "http://127.0.0.1:7777/browser-helper",
      callbacks: h.callbacks,
    };
    const loading = new FakeHelperView();
    const load = loading.webContents.holdLoad(open.url);
    h.setNextView(loading);

    const superseded = expect(h.host.openHelper(open)).rejects.toThrow(
      "Video helper closed while loading.",
    );
    await load.started;
    const replacement = h.host.openHelper(open);
    await Promise.all([superseded, replacement]);

    await expect(
      h.host.sendCdp("vh-same", owner, "Runtime.evaluate", {
        expression: "1",
      }),
    ).resolves.toEqual({});
    expect(h.createdViews[1]?.webContents.closed).toBe(false);
    expect(h.host.hasHelperWindow()).toBe(true);
    expect(h.heldDraws.map((draw) => draw.releaseCount)).toEqual([1, 0]);
    h.host.dispose();
  });

  it("handles helper render-process-gone without destroying the guest webContents", async () => {
    const h = createVideoHelperHarness();
    const guestContents = new FakeWebContents();
    const guestCloseSpy = vi.spyOn(guestContents, "close");
    const entry = createNativeCaptureEntry(guestContents);

    await h.host.openHelper({
      helperId: "vh-crash",
      owner: Symbol("owner-crash"),
      entry,
      url: "http://127.0.0.1:7777/browser-helper",
      callbacks: h.callbacks,
    });

    const helperView = h.createdViews[0];
    if (helperView === undefined) throw new Error("expected helper view");
    helperView.webContents.emitRenderProcessGone({
      reason: "crashed",
      exitCode: 1,
    });

    expect(h.closedNotifications).toEqual([
      { helperId: "vh-crash", reason: "render-process-gone:crashed" },
    ]);
    expect(h.heldDraws[0]?.releaseCount).toBe(1);
    expect(h.host.hasHelperWindow()).toBe(false);
    expect(h.createdWindows[0]?.isDestroyed()).toBe(true);
    expect(guestContents.isDestroyed()).toBe(false);
    expect(guestCloseSpy).not.toHaveBeenCalled();
    h.host.dispose();
  });

  it("annotates capturePacing signals as CPU-limited on Runtime.evaluate when readCpuShortage ticks true", async () => {
    const h = createVideoHelperHarness();
    const owner = Symbol("owner-cpu");
    const entry = createNativeCaptureEntry(new FakeWebContents());

    await h.host.openHelper({
      helperId: "vh-cpu",
      owner,
      entry,
      url: "http://127.0.0.1:7777/browser-helper",
      callbacks: h.callbacks,
    });

    expect([...h.intervalCallbacks].map((item) => item.intervalMs)).toEqual([
      2_000,
    ]);
    const helperView = h.createdViews[0];
    if (helperView === undefined) throw new Error("expected helper view");
    helperView.webContents.debugger.nextEvaluateResult = {
      result: {
        value: [
          {
            kind: "capturePacing",
            limitation: "none",
            cpuLimited: false,
            producedFps: 30,
          },
          { kind: "sdpOffer", negotiationId: 1, sdp: "v=0" },
        ],
      },
    };

    const beforeShort = await h.host.sendCdp(
      "vh-cpu",
      owner,
      "Runtime.evaluate",
      { expression: "next()" },
    );
    expect(beforeShort).toEqual({
      result: {
        value: [
          {
            kind: "capturePacing",
            limitation: "none",
            cpuLimited: false,
            producedFps: 30,
          },
          { kind: "sdpOffer", negotiationId: 1, sdp: "v=0" },
        ],
      },
    });

    h.setCpuShort(true);
    h.tickIntervals();

    const duringShort = await h.host.sendCdp(
      "vh-cpu",
      owner,
      "Runtime.evaluate",
      { expression: "next()" },
    );
    expect(duringShort).toEqual({
      result: {
        value: [
          {
            kind: "capturePacing",
            limitation: "cpu",
            cpuLimited: true,
            producedFps: 30,
          },
          { kind: "sdpOffer", negotiationId: 1, sdp: "v=0" },
        ],
      },
    });

    h.setCpuShort(false);
    h.tickIntervals();

    const afterShort = await h.host.sendCdp(
      "vh-cpu",
      owner,
      "Runtime.evaluate",
      { expression: "next()" },
    );
    expect(afterShort).toEqual({
      result: {
        value: [
          {
            kind: "capturePacing",
            limitation: "none",
            cpuLimited: false,
            producedFps: 30,
          },
          { kind: "sdpOffer", negotiationId: 1, sdp: "v=0" },
        ],
      },
    });
    h.host.dispose();
  });
});
