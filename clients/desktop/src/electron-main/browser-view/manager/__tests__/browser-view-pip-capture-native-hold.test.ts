import { describe, expect, it, vi } from "vitest";
import { FakeWebContents } from "../../debug/__tests__/browser-debug-session-test-support";
import { BrowserViewDrawHolds } from "../browser-view-draw-holds";
import { BrowserViewGuestThrottling } from "../browser-view-guest-throttling";
import { BrowserViewPipCapture } from "../browser-view-pip-capture";
import { createNativeCaptureEntry } from "./native-capture-test-fixtures";

describe("PiP and native capture guest throttling", () => {
  it("keeps a guest unthrottled when PiP stops while native capture still holds it", () => {
    vi.useFakeTimers();
    const contents = new FakeWebContents();
    const throttlingCalls: boolean[] = [];
    vi.spyOn(contents, "setBackgroundThrottling").mockImplementation(
      (allowed) => throttlingCalls.push(allowed),
    );
    const entry = createNativeCaptureEntry(contents);
    const throttling = new BrowserViewGuestThrottling();
    const pip = new BrowserViewPipCapture(
      new BrowserViewDrawHolds(() => false),
      throttling,
    );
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
    const captureHold = throttling.hold(entry);
    pip.stop();
    expect(throttlingCalls).toEqual([false]);
    captureHold.release();
    expect(throttlingCalls).toEqual([false, true]);
  });
});
