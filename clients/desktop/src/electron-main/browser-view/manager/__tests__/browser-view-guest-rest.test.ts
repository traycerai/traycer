import { afterEach, describe, expect, it, vi } from "vitest";
import { log } from "../../../app/logger";
import { RunnerHostEvent } from "../../../../ipc-contracts/ipc-channels";
import { FakeWebContents } from "../../debug/__tests__/browser-debug-session-test-support";
import { BrowserViewDrawHolds } from "../browser-view-draw-holds";
import type { BrowserViewEntry } from "../browser-view-entry";
import {
  BrowserViewGuestRest,
  GUEST_RESET_STEPS,
  GUEST_RESET_COPY_GRACE_MS,
  GUEST_RESET_RETRY_MS,
  GUEST_RESET_WINDOW_HOLD_MS,
  pickGuestReset,
  type BrowserViewGuestReset,
} from "../browser-view-guest-rest";
import { BrowserViewGuestThrottling } from "../browser-view-guest-throttling";
import { createNativeCaptureEntry } from "./native-capture-test-fixtures";

interface RehideRequest {
  readonly windowId: string;
  readonly requestId: string;
  readonly registrationId: string;
}

function isRehideRequest(
  payload: unknown,
): payload is Omit<RehideRequest, "windowId"> {
  return (
    typeof payload === "object" &&
    payload !== null &&
    "requestId" in payload &&
    typeof payload.requestId === "string" &&
    "registrationId" in payload &&
    typeof payload.registrationId === "string"
  );
}

const RESET_COPY = { rect: undefined, options: { stayHidden: true } };

function setup() {
  const reset: { current: BrowserViewGuestReset } = { current: "copy" };
  const contents = new FakeWebContents();
  const entry = createNativeCaptureEntry(contents);
  const rehides: RehideRequest[] = [];
  const drawHolds: BrowserViewDrawHolds = new BrowserViewDrawHolds(
    (windowId, channel, payload) => {
      if (
        channel === RunnerHostEvent.browserViewGuestFrameRehideRequested &&
        isRehideRequest(payload)
      ) {
        rehides.push({ ...payload, windowId });
      }
      return true;
    },
  );
  const answerRehide = (rehidden: boolean): void => {
    const request = rehides.at(-1);
    if (request === undefined) throw new Error("No re-hide was requested");
    drawHolds.reportRehide(request.windowId, {
      requestId: request.requestId,
      registrationId: request.registrationId,
      rehidden,
    });
  };
  const throttling = new BrowserViewGuestThrottling();
  const windowHolds: BrowserViewEntry[] = [];
  const rest = new BrowserViewGuestRest({
    drawHolds,
    throttling,
    holdWindowDrawing: (held) => {
      windowHolds.push(held);
      return {
        release: () => {
          windowHolds.splice(windowHolds.indexOf(held), 1);
        },
      };
    },
    pickReset: () => reset.current,
  });
  /** One reader's whole turn: it takes the guest and hands it back. */
  const handBack = (): void => {
    const hold = throttling.hold(entry);
    if (hold.release()) rest.afterHandBack(entry);
  };
  return {
    contents,
    entry,
    throttling,
    rest,
    reset,
    rehides,
    answerRehide,
    windowHolds,
    handBack,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("BrowserViewGuestRest", () => {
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

  it("copies the whole guest, keeping it hidden, for a window that wants a copy", () => {
    const h = setup();

    h.handBack();

    // A hidden capture with a size would also set the guest's preferred size.
    expect(h.contents.captureRequests).toEqual([RESET_COPY]);
    expect(h.rehides).toEqual([]);
  });

  it("asks the page to re-hide a guest in a hidden window, and copies nothing", async () => {
    const h = setup();
    h.reset.current = "rehide";

    h.handBack();
    h.answerRehide(true);
    await Promise.resolve();

    expect(h.rehides).toHaveLength(1);
    expect(h.contents.captureRequests).toEqual([]);
  });

  it("copies the guest once the page declines its re-hide, the window being on screen again", async () => {
    const h = setup();
    h.reset.current = "rehide";

    h.handBack();
    h.answerRehide(false);

    await vi.waitFor(() =>
      expect(h.contents.captureRequests).toEqual([RESET_COPY]),
    );
  });

  it("copies nothing for a declined re-hide once a reader has taken the guest again", async () => {
    const h = setup();
    h.reset.current = "rehide";
    h.handBack();

    h.throttling.hold(h.entry);
    h.answerRehide(false);
    await Promise.resolve();

    expect(h.contents.captureRequests).toEqual([]);
  });

  it("re-hides the guest after its copy ends once the window is hidden", async () => {
    const h = setup();
    h.contents.deferCaptures = true;
    h.handBack();

    h.reset.current = "rehide";
    h.contents.resolveNextCapture(Uint8Array.from([1]));

    await vi.waitFor(() => expect(h.rehides).toHaveLength(1));
  });

  it("does nothing more when a copy ends while a reader holds the guest, and resets it at that reader's hand-back", async () => {
    const h = setup();
    h.contents.deferCaptures = true;
    h.handBack();
    const reader = h.throttling.hold(h.entry);

    h.reset.current = "rehide";
    h.contents.resolveNextCapture(Uint8Array.from([1]));
    await Promise.resolve();
    expect(h.rehides).toEqual([]);

    if (reader.release()) h.rest.afterHandBack(h.entry);
    expect(h.rehides).toHaveLength(1);
  });

  it("starts no second copy while one is pending, and picks again when it ends", async () => {
    const h = setup();
    h.contents.deferCaptures = true;
    h.handBack();

    h.handBack();
    h.handBack();
    expect(h.contents.captureRequests).toEqual([RESET_COPY]);

    h.reset.current = "rehide";
    h.contents.resolveNextCapture(Uint8Array.from([1]));
    await vi.waitFor(() => expect(h.rehides).toHaveLength(1));
  });

  it("re-hides a guest whose window was hidden while its copy is pending, without waiting for the copy", async () => {
    vi.useFakeTimers();
    const h = setup();
    h.contents.deferCaptures = true;
    h.handBack();

    h.reset.current = "rehide";
    await vi.advanceTimersByTimeAsync(GUEST_RESET_COPY_GRACE_MS);

    expect(h.rehides).toHaveLength(1);
    expect(h.windowHolds).toEqual([]);
  });

  it("holds the window drawing for a pending copy until it ends, in a window that still wants a copy", async () => {
    vi.useFakeTimers();
    const h = setup();
    h.contents.deferCaptures = true;
    h.handBack();

    await vi.advanceTimersByTimeAsync(GUEST_RESET_COPY_GRACE_MS - 1);
    expect(h.windowHolds).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.windowHolds).toEqual([h.entry]);

    h.contents.resolveNextCapture(Uint8Array.from([1]));
    await vi.advanceTimersByTimeAsync(0);
    expect(h.windowHolds).toEqual([]);
  });

  it("lets the window go at its bound when the copy never ends", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    const h = setup();
    h.contents.deferCaptures = true;
    h.handBack();

    await vi.advanceTimersByTimeAsync(
      GUEST_RESET_COPY_GRACE_MS + GUEST_RESET_WINDOW_HOLD_MS,
    );

    expect(h.windowHolds).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      "[browser-view] guest reset copy got no frame in time",
    );
  });

  it("starts no second copy after the window's bound, until the first one ends", async () => {
    vi.useFakeTimers();
    vi.spyOn(log, "warn").mockImplementation(() => undefined);
    const h = setup();
    h.contents.deferCaptures = true;
    h.handBack();
    await vi.advanceTimersByTimeAsync(
      GUEST_RESET_COPY_GRACE_MS + GUEST_RESET_WINDOW_HOLD_MS,
    );

    h.handBack();
    expect(h.contents.captureRequests).toEqual([RESET_COPY]);

    h.contents.resolveNextCapture(Uint8Array.from([1]));
    await vi.advanceTimersByTimeAsync(0);
    h.handBack();
    expect(h.contents.captureRequests).toEqual([RESET_COPY, RESET_COPY]);
  });

  it("rescues a pending copy for a hand-back that came during its grace", async () => {
    vi.useFakeTimers();
    const h = setup();
    h.contents.deferCaptures = true;
    h.handBack();
    await vi.advanceTimersByTimeAsync(GUEST_RESET_COPY_GRACE_MS / 2);

    h.handBack();
    await vi.advanceTimersByTimeAsync(GUEST_RESET_COPY_GRACE_MS / 2);
    expect(h.windowHolds).toEqual([]);
    await vi.advanceTimersByTimeAsync(GUEST_RESET_COPY_GRACE_MS / 2);

    expect(h.windowHolds).toEqual([h.entry]);
    expect(h.contents.captureRequests).toEqual([RESET_COPY]);
  });

  it("rescues a pending copy at the hand-back of a reader that held the guest through its grace", async () => {
    vi.useFakeTimers();
    const h = setup();
    h.contents.deferCaptures = true;
    h.handBack();
    const reader = h.throttling.hold(h.entry);
    await vi.advanceTimersByTimeAsync(GUEST_RESET_COPY_GRACE_MS);
    expect(h.windowHolds).toEqual([]);

    if (reader.release()) h.rest.afterHandBack(h.entry);
    h.reset.current = "rehide";
    await vi.advanceTimersByTimeAsync(GUEST_RESET_COPY_GRACE_MS);

    expect(h.rehides).toHaveLength(1);
    expect(h.contents.captureRequests).toEqual([RESET_COPY]);
  });

  it("asks again when the page declines a pending copy's re-hide, the window being back on screen", async () => {
    vi.useFakeTimers();
    const h = setup();
    h.contents.deferCaptures = true;
    h.handBack();
    h.reset.current = "rehide";
    await vi.advanceTimersByTimeAsync(GUEST_RESET_COPY_GRACE_MS);
    expect(h.rehides).toHaveLength(1);

    h.reset.current = "copy";
    h.answerRehide(false);
    await vi.advanceTimersByTimeAsync(GUEST_RESET_COPY_GRACE_MS);

    expect(h.windowHolds).toEqual([h.entry]);
    expect(h.contents.captureRequests).toEqual([RESET_COPY]);
  });

  it("re-hides a pending copy's guest at the window's bound once the window was hidden while held", async () => {
    vi.useFakeTimers();
    const h = setup();
    h.contents.deferCaptures = true;
    h.handBack();
    await vi.advanceTimersByTimeAsync(GUEST_RESET_COPY_GRACE_MS);
    expect(h.windowHolds).toEqual([h.entry]);

    h.reset.current = "rehide";
    await vi.advanceTimersByTimeAsync(GUEST_RESET_WINDOW_HOLD_MS);

    expect(h.windowHolds).toEqual([]);
    expect(h.rehides).toHaveLength(1);
    expect(h.contents.captureRequests).toEqual([RESET_COPY]);
  });

  it("holds the window at most once for a hand-back, however often its pending copy is rescued", async () => {
    vi.useFakeTimers();
    vi.spyOn(log, "warn").mockImplementation(() => undefined);
    const h = setup();
    const holds: number[] = [];
    h.contents.deferCaptures = true;
    h.handBack();
    await vi.advanceTimersByTimeAsync(GUEST_RESET_COPY_GRACE_MS);
    holds.push(h.windowHolds.length);
    h.reset.current = "rehide";
    await vi.advanceTimersByTimeAsync(GUEST_RESET_WINDOW_HOLD_MS);

    h.reset.current = "copy";
    h.answerRehide(false);
    await vi.advanceTimersByTimeAsync(GUEST_RESET_COPY_GRACE_MS);
    holds.push(h.windowHolds.length);

    expect(holds).toEqual([1, 0]);
    h.handBack();
    await vi.advanceTimersByTimeAsync(GUEST_RESET_COPY_GRACE_MS);
    expect(h.windowHolds).toEqual([h.entry]);
  });

  /** A hand-back whose first two copies fail, its third still pending. */
  async function lastCopyPending(
    contents: FakeWebContents,
    handBack: () => void,
  ): Promise<void> {
    const capture = contents.capturePage.bind(contents);
    vi.spyOn(contents, "capturePage")
      .mockImplementationOnce(() => Promise.reject(new Error(NO_SURFACE)))
      .mockImplementationOnce(() => Promise.reject(new Error(NO_SURFACE)))
      .mockImplementation(capture);
    contents.deferCaptures = true;
    handBack();
    await vi.advanceTimersByTimeAsync(GUEST_RESET_RETRY_MS * 2);
    expect(contents.capturePage).toHaveBeenCalledTimes(GUEST_RESET_STEPS);
  }

  it("gives a hand-back that adopts a pending copy its own attempts when that copy fails", async () => {
    vi.useFakeTimers();
    vi.spyOn(log, "warn").mockImplementation(() => undefined);
    const h = setup();
    await lastCopyPending(h.contents, h.handBack);

    h.handBack();
    h.contents.resolveNextCapture(new Uint8Array());
    await vi.advanceTimersByTimeAsync(GUEST_RESET_RETRY_MS);

    expect(h.contents.capturePage).toHaveBeenCalledTimes(GUEST_RESET_STEPS + 1);
  });

  it("re-hides for a hand-back that adopted a pending copy which ends once the window is hidden", async () => {
    vi.useFakeTimers();
    const h = setup();
    await lastCopyPending(h.contents, h.handBack);

    h.handBack();
    h.reset.current = "rehide";
    h.contents.resolveNextCapture(Uint8Array.from([1]));
    await vi.advanceTimersByTimeAsync(0);

    expect(h.rehides).toHaveLength(1);
  });

  it("holds no window for a pending copy once a reader has taken the guest again", async () => {
    vi.useFakeTimers();
    const h = setup();
    h.contents.deferCaptures = true;
    h.handBack();

    const reader = h.throttling.hold(h.entry);
    await vi.advanceTimersByTimeAsync(GUEST_RESET_COPY_GRACE_MS);

    expect(h.windowHolds).toEqual([]);
    expect(reader.release()).toBe(true);
  });

  const NO_SURFACE = "Current display surface not available for capture";

  it("copies again when the copy is rejected before it counts a capturer", async () => {
    vi.useFakeTimers();
    const h = setup();
    const capture = h.contents.capturePage.bind(h.contents);
    vi.spyOn(h.contents, "capturePage")
      .mockImplementationOnce((rect, options) => {
        void capture(rect, options);
        return Promise.reject(new Error(NO_SURFACE));
      })
      .mockImplementation(capture);

    h.handBack();
    await vi.advanceTimersByTimeAsync(GUEST_RESET_RETRY_MS);

    expect(h.contents.captureRequests).toEqual([RESET_COPY, RESET_COPY]);
  });

  it("copies again when the copy comes back empty, having counted no capturer", async () => {
    vi.useFakeTimers();
    const h = setup();
    h.contents.setCaptureBytes(new Uint8Array());

    h.handBack();
    await vi.advanceTimersByTimeAsync(0);
    h.contents.setCaptureBytes(Uint8Array.from([1]));
    await vi.advanceTimersByTimeAsync(GUEST_RESET_RETRY_MS);

    expect(h.contents.captureRequests).toEqual([RESET_COPY, RESET_COPY]);
  });

  it("re-hides instead when a failed copy's window was hidden since", async () => {
    vi.useFakeTimers();
    const h = setup();
    vi.spyOn(h.contents, "capturePage").mockImplementationOnce(() =>
      Promise.reject(new Error(NO_SURFACE)),
    );

    h.handBack();
    await vi.advanceTimersByTimeAsync(0);
    h.reset.current = "rehide";
    await vi.advanceTimersByTimeAsync(GUEST_RESET_RETRY_MS);

    expect(h.rehides).toHaveLength(1);
    expect(h.contents.capturePage).toHaveBeenCalledTimes(1);
  });

  it("gives up after its last step at a copy that keeps failing", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    const h = setup();
    vi.spyOn(h.contents, "capturePage").mockImplementation(() =>
      Promise.reject(new Error(NO_SURFACE)),
    );

    h.handBack();
    await vi.advanceTimersByTimeAsync(GUEST_RESET_RETRY_MS * GUEST_RESET_STEPS);

    expect(h.contents.capturePage).toHaveBeenCalledTimes(GUEST_RESET_STEPS);
    expect(warn).toHaveBeenCalledWith("[browser-view] guest reset gave up", {
      steps: GUEST_RESET_STEPS,
    });
  });

  it("stops when the page keeps declining a re-hide main keeps picking", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    const h = setup();
    h.reset.current = "rehide";

    h.handBack();
    h.answerRehide(false);
    await vi.waitFor(() => expect(h.rehides).toHaveLength(2));
    h.answerRehide(false);
    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith("[browser-view] guest reset gave up", {
        steps: GUEST_RESET_STEPS,
      }),
    );

    expect(h.rehides).toHaveLength(2);
    expect(h.contents.captureRequests).toEqual([RESET_COPY]);
  });

  it("tries no failed copy again once a reader has taken the guest", async () => {
    vi.useFakeTimers();
    const h = setup();
    vi.spyOn(h.contents, "capturePage").mockImplementation(() =>
      Promise.reject(new Error(NO_SURFACE)),
    );
    h.handBack();
    await vi.advanceTimersByTimeAsync(0);

    h.throttling.hold(h.entry);
    await vi.advanceTimersByTimeAsync(GUEST_RESET_RETRY_MS);

    expect(h.contents.capturePage).toHaveBeenCalledTimes(1);
  });
});
