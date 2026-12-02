import { afterEach, describe, expect, it, vi } from "vitest";
import { log } from "../../../app/logger";
import { RunnerHostEvent } from "../../../../ipc-contracts/ipc-channels";
import { FakeWebContents } from "../../debug/__tests__/browser-debug-session-test-support";
import { BrowserViewDrawHolds } from "../browser-view-draw-holds";
import type { BrowserViewEntry } from "../browser-view-entry";
import {
  BrowserViewGuestDrawingHolds,
  GUEST_DRAWING_DEADLINE_MS,
} from "../browser-view-guest-drawing";
import { BrowserViewGuestRest } from "../browser-view-guest-rest";
import { BrowserViewGuestThrottling } from "../browser-view-guest-throttling";
import { createNativeCaptureEntry } from "./native-capture-test-fixtures";

/** Fake timers move Date, so this clock moves with a command's timer. */
const FAKE_CLOCK = (): number => Date.now();

function setup(input: {
  readonly windowHoldFails: boolean;
  readonly now: () => number;
}) {
  const contents = new FakeWebContents();
  const throttlingStates: boolean[] = [];
  const timeline: string[] = [];
  vi.spyOn(contents, "setBackgroundThrottling").mockImplementation(
    (allowed) => {
      throttlingStates.push(allowed);
      timeline.push(allowed ? "throttled" : "unthrottled");
    },
  );
  const entry = createNativeCaptureEntry(contents);
  const sent: string[] = [];
  const windowHolds: BrowserViewEntry[] = [];
  const drawHolds = new BrowserViewDrawHolds((_windowId, channel) => {
    sent.push(channel);
    timeline.push(channel);
    return true;
  });
  const holdWindowDrawing = (held: BrowserViewEntry): { release(): void } => {
    if (input.windowHoldFails) throw new Error("window is gone");
    windowHolds.push(held);
    return {
      release: () => {
        windowHolds.splice(windowHolds.indexOf(held), 1);
        timeline.push("windowReleased");
      },
    };
  };
  const throttling = new BrowserViewGuestThrottling();
  const rest = new BrowserViewGuestRest({
    drawHolds,
    throttling,
    holdWindowDrawing,
    pickReset: () => "copy",
  });
  vi.spyOn(rest, "afterHandBack").mockImplementation(() => {
    timeline.push("reset");
  });
  const drawing = new BrowserViewGuestDrawingHolds({
    drawHolds,
    throttling,
    holdWindowDrawing,
    now: input.now,
    rest,
  });
  return {
    contents,
    entry,
    drawing,
    sent,
    windowHolds,
    throttlingStates,
    timeline,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("BrowserViewGuestDrawingHolds", () => {
  it("holds nothing on a closed guest", () => {
    const h = setup({ windowHoldFails: false, now: FAKE_CLOCK });
    h.contents.destroyed = true;

    expect(() => h.drawing.hold(h.entry)).toThrow("The tab is closed.");

    expect(h.sent).toEqual([]);
    expect(h.throttlingStates).toEqual([]);
    expect(h.windowHolds).toEqual([]);
  });

  it("hands back what it took when the window cannot be held", () => {
    const h = setup({ windowHoldFails: true, now: FAKE_CLOCK });

    expect(() => h.drawing.hold(h.entry)).toThrow("window is gone");

    expect(h.sent).toEqual([
      RunnerHostEvent.browserViewGuestDrawHoldRequested,
      RunnerHostEvent.browserViewGuestDrawHoldReleased,
    ]);
    expect(h.throttlingStates).toEqual([false, true]);
  });

  it("hands back the posture and the window when handing throttling back throws", () => {
    const h = setup({ windowHoldFails: false, now: FAKE_CLOCK });
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    const held = h.drawing.hold(h.entry);
    vi.mocked(h.contents.setBackgroundThrottling).mockImplementation(() => {
      throw new Error("Object has been destroyed");
    });

    held.release();

    expect(h.windowHolds).toEqual([]);
    expect(h.sent).toEqual([
      RunnerHostEvent.browserViewGuestDrawHoldRequested,
      RunnerHostEvent.browserViewGuestDrawHoldReleased,
    ]);
    expect(warn).toHaveBeenCalledWith(
      "[browser-view] guest drawing hand-back failed",
      expect.anything(),
    );
  });

  // Throttling goes back before anything else, so the reset that follows the
  // holds' release finds the guest's hide no longer swallowed.
  const HAND_BACK = [
    "throttled",
    RunnerHostEvent.browserViewGuestDrawHoldReleased,
    "windowReleased",
  ];

  it("has the guest put back to sleep only by the release that hands throttling back, after every hold", () => {
    const h = setup({ windowHoldFails: false, now: FAKE_CLOCK });
    const first = h.drawing.hold(h.entry);
    const second = h.drawing.hold(h.entry);

    first.release();
    expect(h.timeline).not.toContain("throttled");
    expect(h.timeline).not.toContain("reset");
    expect(h.windowHolds).toEqual([h.entry]);

    h.timeline.length = 0;
    second.release();
    expect(h.timeline).toEqual([...HAND_BACK, "reset"]);
  });

  it("hands every hold back at a command's deadline, its frame never having come", async () => {
    vi.useFakeTimers();
    const h = setup({ windowHoldFails: false, now: FAKE_CLOCK });

    void h.drawing.drawWhile(h.entry, () => new Promise<void>(() => undefined));
    await vi.advanceTimersByTimeAsync(GUEST_DRAWING_DEADLINE_MS - 1);
    expect(h.windowHolds).toEqual([h.entry]);

    h.timeline.length = 0;
    await vi.advanceTimersByTimeAsync(1);
    expect(h.timeline).toEqual([...HAND_BACK, "reset"]);
    expect(h.windowHolds).toEqual([]);
  });

  it("hands every hold back by the deadline even when the clock went backwards", async () => {
    vi.useFakeTimers();
    let clock = 0;
    const h = setup({ windowHoldFails: false, now: () => clock });

    void h.drawing.drawWhile(h.entry, () => new Promise<void>(() => undefined));
    clock = -60_000;
    await vi.advanceTimersByTimeAsync(GUEST_DRAWING_DEADLINE_MS);

    expect(h.windowHolds).toEqual([]);
  });

  it("copies nothing when a frame fence settles past the deadline before its timer runs", async () => {
    vi.useFakeTimers();
    let clock = 0;
    const h = setup({ windowHoldFails: false, now: () => clock });
    const { promise: fence, resolve: settleFence } =
      Promise.withResolvers<unknown>();
    vi.spyOn(h.contents, "executeJavaScriptInIsolatedWorld").mockReturnValue(
      fence,
    );

    void h.drawing.readFrame(h.entry, () => Promise.resolve());
    // The renderer never answers the draw hold, so its ready fallback passes.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.contents.executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(
      1,
    );

    clock = GUEST_DRAWING_DEADLINE_MS;
    settleFence(true);
    await vi.advanceTimersByTimeAsync(0);

    expect(h.contents.captureCount).toBe(0);
  });
});
