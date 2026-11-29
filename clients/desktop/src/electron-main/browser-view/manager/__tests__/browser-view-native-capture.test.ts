import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeWebContents } from "../../debug/__tests__/browser-debug-session-test-support";
import { BrowserViewDrawHolds } from "../browser-view-draw-holds";
import { BrowserViewGuestThrottling } from "../browser-view-guest-throttling";
import type { BrowserViewEntry } from "../browser-view-entry";
import { BrowserViewNativeCapture } from "../browser-view-native-capture";
import { BrowserViewDebugSessions } from "../debug-session-for";
import { createNativeCaptureEntry } from "./native-capture-test-fixtures";

function setup() {
  const contents = new FakeWebContents();
  const entry = createNativeCaptureEntry(contents);
  const capture = new BrowserViewNativeCapture({
    debugSessions: new BrowserViewDebugSessions({
      onDetached: () => undefined,
      isOnScreen: () => false,
    }),
    drawHolds: new BrowserViewDrawHolds(() => false),
    throttling: new BrowserViewGuestThrottling(),
    drawSignal: { current: () => "drawing", subscribe: () => () => undefined },
    presentDialog: async () => false,
    devicePixelRatio: () => 1,
    now: () => Date.now(),
  });
  const takeovers: string[] = [];
  const interactions: BrowserViewEntry[] = [];
  capture.onTakeover(({ trigger }) => takeovers.push(trigger));
  capture.onInteraction((interacted) => interactions.push(interacted));
  return { entry, capture, takeovers, interactions };
}

afterEach(() => vi.useRealTimers());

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
    await h.capture.withInjectedInput(h.entry, async () => {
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

    await h.capture.withInjectedInput(h.entry, async () => {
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

    await h.capture.withInjectedInput(h.entry, async () => undefined);
    vi.advanceTimersByTime(149);
    h.capture.observeDesktopInput(h.entry, "keyboard");

    expect(h.interactions).toEqual([h.entry]);
    expect(h.takeovers).toEqual(["keyboard"]);
    source.stop();
  });
});
