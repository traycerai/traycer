import { afterEach, describe, expect, it, vi } from "vitest";
import { log } from "../../../app/logger";
import { RunnerHostEvent } from "../../../../ipc-contracts/ipc-channels";
import { FakeWebContents } from "../../debug/__tests__/browser-debug-session-test-support";
import { BrowserViewDrawHolds } from "../browser-view-draw-holds";
import type { BrowserViewEntry } from "../browser-view-entry";
import {
  BrowserViewGuestDrawingHolds,
  GUEST_DRAWING_DEADLINE_MS,
  pickGuestReset,
  type BrowserViewGuestReset,
} from "../browser-view-guest-drawing";
import { BrowserViewGuestThrottling } from "../browser-view-guest-throttling";
import { createNativeCaptureEntry } from "./native-capture-test-fixtures";

function isRehideRequest(
  payload: unknown,
): payload is { readonly requestId: string; readonly registrationId: string } {
  return (
    typeof payload === "object" &&
    payload !== null &&
    "requestId" in payload &&
    typeof payload.requestId === "string" &&
    "registrationId" in payload &&
    typeof payload.registrationId === "string"
  );
}

/** Fake timers move Date, so this clock moves with a command's timer. */
const FAKE_CLOCK = (): number => Date.now();

function setup(input: {
  readonly windowHoldFails: boolean;
  readonly now: () => number;
}) {
  const reset: { current: BrowserViewGuestReset } = { current: "copy" };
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
  const rehideAnswers: { current: boolean } = { current: true };
  const drawHolds: BrowserViewDrawHolds = new BrowserViewDrawHolds(
    (windowId, channel, payload) => {
      sent.push(channel);
      timeline.push(channel);
      if (
        channel === RunnerHostEvent.browserViewGuestFrameRehideRequested &&
        isRehideRequest(payload)
      ) {
        queueMicrotask(() => {
          drawHolds.reportRehide(windowId, {
            ...payload,
            rehidden: rehideAnswers.current,
          });
        });
      }
      return true;
    },
  );
  const capture = contents.capturePage.bind(contents);
  vi.spyOn(contents, "capturePage").mockImplementation((rect, options) => {
    timeline.push(rect === undefined ? "read" : "resetCopy");
    return capture(rect, options);
  });
  const drawing = new BrowserViewGuestDrawingHolds({
    drawHolds,
    throttling: new BrowserViewGuestThrottling(),
    holdWindowDrawing: (held) => {
      if (input.windowHoldFails) throw new Error("window is gone");
      windowHolds.push(held);
      return {
        release: () => {
          windowHolds.splice(windowHolds.indexOf(held), 1);
          timeline.push("windowReleased");
        },
      };
    },
    now: input.now,
    pickReset: () => reset.current,
  });
  return {
    contents,
    entry,
    drawing,
    sent,
    windowHolds,
    throttlingStates,
    timeline,
    reset,
    rehideAnswers,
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
  const RESET_COPY = {
    rect: { x: 0, y: 0, width: 1, height: 1 },
    options: { stayHidden: true },
  };

  it("resets a guest in a window on screen with a one-pixel copy that keeps it hidden, once throttling is back", () => {
    const h = setup({ windowHoldFails: false, now: FAKE_CLOCK });
    const first = h.drawing.hold(h.entry);
    const second = h.drawing.hold(h.entry);

    first.release();
    expect(h.timeline).not.toContain("throttled");
    expect(h.timeline).not.toContain("resetCopy");
    expect(h.windowHolds).toEqual([h.entry]);

    h.timeline.length = 0;
    second.release();
    expect(h.timeline).toEqual([...HAND_BACK, "resetCopy"]);
    expect(h.contents.captureRequests).toEqual([RESET_COPY]);
  });

  it("asks the page to re-hide a guest in a hidden window, and copies nothing", async () => {
    const h = setup({ windowHoldFails: false, now: FAKE_CLOCK });
    h.reset.current = "rehide";
    const held = h.drawing.hold(h.entry);
    h.timeline.length = 0;

    held.release();
    await vi.waitFor(() =>
      expect(h.timeline).toEqual([
        ...HAND_BACK,
        RunnerHostEvent.browserViewGuestFrameRehideRequested,
      ]),
    );
    await Promise.resolve();
    expect(h.contents.captureRequests).toEqual([]);
  });

  it("copies the guest once the page declines its re-hide, the window being on screen again", async () => {
    const h = setup({ windowHoldFails: false, now: FAKE_CLOCK });
    h.reset.current = "rehide";
    h.rehideAnswers.current = false;

    h.drawing.hold(h.entry).release();

    await vi.waitFor(() =>
      expect(h.contents.captureRequests).toEqual([RESET_COPY]),
    );
  });

  it("re-hides the guest after its copy lands once the window is hidden", async () => {
    const h = setup({ windowHoldFails: false, now: FAKE_CLOCK });
    h.contents.deferCaptures = true;
    h.drawing.hold(h.entry).release();
    expect(h.contents.captureRequests).toEqual([RESET_COPY]);

    h.reset.current = "rehide";
    h.contents.resolveNextCapture(Uint8Array.from([1]));

    await vi.waitFor(() =>
      expect(h.sent).toContain(
        RunnerHostEvent.browserViewGuestFrameRehideRequested,
      ),
    );
  });

  it.each([
    ["darwin", true, "copy"],
    ["darwin", false, "copy"],
    ["linux", true, "copy"],
    ["linux", false, "rehide"],
    ["win32", false, "rehide"],
  ] as const)(
    "picks the %s reset for a window on screen: %s",
    (platform, onScreen, expected) => {
      expect(pickGuestReset(platform, onScreen)).toBe(expected);
    },
  );

  it("hands every hold back at a command's deadline, its frame never having come", async () => {
    vi.useFakeTimers();
    const h = setup({ windowHoldFails: false, now: FAKE_CLOCK });

    void h.drawing.drawWhile(h.entry, () => new Promise<void>(() => undefined));
    await vi.advanceTimersByTimeAsync(GUEST_DRAWING_DEADLINE_MS - 1);
    expect(h.windowHolds).toEqual([h.entry]);

    h.timeline.length = 0;
    await vi.advanceTimersByTimeAsync(1);
    expect(h.timeline).toEqual([...HAND_BACK, "resetCopy"]);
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
});
