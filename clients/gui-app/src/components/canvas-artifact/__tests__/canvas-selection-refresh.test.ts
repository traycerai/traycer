import { afterEach, describe, expect, it, vi } from "vitest";

import { measureOnLayout } from "../canvas-selection-refresh";
import { disposeBridges, realBridge } from "./canvas-edit-test-support";

afterEach(() => {
  disposeBridges();
  vi.useRealTimers();
});

describe("measureOnLayout", () => {
  // The outline of a selection and an attached comment's element go by this. A
  // page's word that the sight of one element changed moves nothing.
  it("does not measure again at a page's word of a change of sight", async () => {
    vi.useFakeTimers();
    const bridge = realBridge();
    bridge.frameLoaded();
    bridge.receive({
      jsonrpc: "2.0",
      method: "traycer/notifications/document-ready",
      params: { nonce: "n", height: 100 },
    });
    const measure = vi.fn(() => Promise.resolve());
    const heard: string[] = [];
    bridge.onPageActivity(({ kind }) => heard.push(kind));
    const stop = measureOnLayout(bridge, ["layout"], measure);
    // The first measurement has landed, so a report now would start another.
    await vi.advanceTimersByTimeAsync(0);

    bridge.receive({
      jsonrpc: "2.0",
      method: "traycer/canvas/sight",
      params: { nonce: "n" },
    });
    // Past the frame the report is told in, and short of the next poll.
    await vi.advanceTimersByTimeAsync(20);

    expect(heard).toEqual(["sight"]);
    expect(measure).toHaveBeenCalledTimes(1);
    stop();
  });
});
