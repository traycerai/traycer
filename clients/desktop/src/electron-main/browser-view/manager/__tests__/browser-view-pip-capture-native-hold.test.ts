import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeWebContents } from "../../debug/__tests__/browser-debug-session-test-support";
import { BrowserViewDrawHolds } from "../browser-view-draw-holds";
import { BrowserViewGuestRest } from "../browser-view-guest-rest";
import { BrowserViewGuestThrottling } from "../browser-view-guest-throttling";
import { BrowserViewPipCapture } from "../browser-view-pip-capture";
import { createNativeCaptureEntry } from "./native-capture-test-fixtures";

const RESET_COPY = { rect: undefined, options: { stayHidden: true } };

function setup() {
  vi.useFakeTimers();
  const contents = new FakeWebContents();
  const throttlingCalls: boolean[] = [];
  vi.spyOn(contents, "setBackgroundThrottling").mockImplementation((allowed) =>
    throttlingCalls.push(allowed),
  );
  const entry = createNativeCaptureEntry(contents);
  const throttling = new BrowserViewGuestThrottling();
  const drawHolds = new BrowserViewDrawHolds(() => false);
  const rest = new BrowserViewGuestRest({
    drawHolds,
    throttling,
    holdWindowDrawing: () => ({ release: () => undefined }),
    pickReset: () => "copy",
  });
  const pip = new BrowserViewPipCapture(drawHolds, throttling, rest);
  expect(
    pip.start(
      entry,
      {
        hostId: "host",
        sessionId: "session",
        tabId: "tab",
        registrationId: "registration",
        maxWidth: 800,
        maxHeight: 600,
        quality: 80,
      },
      () => undefined,
    ),
  ).toBe(true);
  // PiP's own frame reads are not resets.
  contents.captureRequests.length = 0;
  return { contents, entry, throttling, rest, pip, throttlingCalls };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("PiP and native capture guest throttling", () => {
  it("keeps a guest unthrottled when PiP stops while native capture still holds it", () => {
    const h = setup();
    const captureHold = h.throttling.hold(h.entry);
    h.pip.stop();
    expect(h.throttlingCalls).toEqual([false]);
    captureHold.release();
    expect(h.throttlingCalls).toEqual([false, true]);
  });

  it("puts the guest back to sleep at PiP's stop when an agent's command ended while PiP still held it", () => {
    const h = setup();
    const command = h.throttling.hold(h.entry);
    expect(command.release()).toBe(false);
    expect(h.contents.captureRequests).toEqual([]);

    h.pip.stop();

    expect(h.contents.captureRequests).toEqual([RESET_COPY]);
  });
});
