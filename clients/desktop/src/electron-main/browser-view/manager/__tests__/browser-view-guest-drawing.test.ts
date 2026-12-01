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
  vi.spyOn(contents, "setBackgroundThrottling").mockImplementation(
    (allowed) => {
      throttlingStates.push(allowed);
    },
  );
  const entry = createNativeCaptureEntry(contents);
  const sent: string[] = [];
  const windowHolds: BrowserViewEntry[] = [];
  const drawing = new BrowserViewGuestDrawingHolds({
    drawHolds: new BrowserViewDrawHolds((_windowId, channel) => {
      sent.push(channel);
      return true;
    }),
    throttling: new BrowserViewGuestThrottling(),
    holdWindowDrawing: (held) => {
      if (input.windowHoldFails) throw new Error("window is gone");
      windowHolds.push(held);
      return {
        release: () => {
          windowHolds.splice(windowHolds.indexOf(held), 1);
        },
      };
    },
    now: input.now,
  });
  return { contents, entry, drawing, sent, windowHolds, throttlingStates };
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

  it("hands back the posture and the window when handing throttling back throws", async () => {
    const h = setup({ windowHoldFails: false, now: FAKE_CLOCK });
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    const held = h.drawing.hold(h.entry);
    vi.mocked(h.contents.setBackgroundThrottling).mockImplementation(() => {
      throw new Error("Object has been destroyed");
    });

    held.release();

    await vi.waitFor(() => expect(h.windowHolds).toEqual([]));
    expect(h.sent).toEqual([
      RunnerHostEvent.browserViewGuestDrawHoldRequested,
      RunnerHostEvent.browserViewGuestDrawHoldReleased,
    ]);
    expect(warn).toHaveBeenCalledWith(
      "[browser-view] guest drawing hand-back failed",
      expect.anything(),
    );
  });

  it("hands every hold back at a command's deadline, with no settling copy", async () => {
    vi.useFakeTimers();
    const h = setup({ windowHoldFails: false, now: FAKE_CLOCK });
    h.contents.deferCaptures = true;

    void h.drawing.drawWhile(h.entry, () => new Promise<void>(() => undefined));
    await vi.advanceTimersByTimeAsync(GUEST_DRAWING_DEADLINE_MS);

    expect(h.windowHolds).toEqual([]);
    expect(h.sent).toContain(RunnerHostEvent.browserViewGuestDrawHoldReleased);
    expect(h.throttlingStates).toEqual([false, true]);
    expect(h.contents.captureCount).toBe(0);
  });

  it("keeps a command's hand-back inside its deadline when the settling copy stalls", async () => {
    vi.useFakeTimers();
    const h = setup({ windowHoldFails: false, now: FAKE_CLOCK });
    h.contents.deferCaptures = true;
    const { promise: command, resolve: finish } = Promise.withResolvers<void>();

    const done = h.drawing.drawWhile(h.entry, () => command);
    await vi.advanceTimersByTimeAsync(GUEST_DRAWING_DEADLINE_MS - 400);
    finish();
    await done;
    expect(h.contents.captureCount).toBe(1);
    expect(h.windowHolds).toEqual([h.entry]);

    await vi.advanceTimersByTimeAsync(400);
    expect(h.windowHolds).toEqual([]);
  });

  it("hands back at its timer with no copy even when the clock went backwards", async () => {
    vi.useFakeTimers();
    let clock = 0;
    const h = setup({ windowHoldFails: false, now: () => clock });
    h.contents.deferCaptures = true;

    void h.drawing.drawWhile(h.entry, () => new Promise<void>(() => undefined));
    clock = -60_000;
    await vi.advanceTimersByTimeAsync(GUEST_DRAWING_DEADLINE_MS);

    expect(h.windowHolds).toEqual([]);
    expect(h.contents.captureCount).toBe(0);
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

    void h.drawing.readFrame(h.entry);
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

  it("copies the guest once before handing back its window, only when throttling went back", async () => {
    const h = setup({ windowHoldFails: false, now: FAKE_CLOCK });
    h.contents.deferCaptures = true;
    const first = h.drawing.hold(h.entry);
    const second = h.drawing.hold(h.entry);

    first.release();
    expect(h.contents.captureCount).toBe(0);
    expect(h.windowHolds).toEqual([h.entry]);

    second.release();
    expect(h.throttlingStates).toEqual([false, true]);
    expect(h.contents.captureCount).toBe(1);
    expect(h.windowHolds).toEqual([h.entry]);

    h.contents.resolveNextCapture(Uint8Array.from([1]));
    await vi.waitFor(() => expect(h.windowHolds).toEqual([]));
  });
});
