import { describe, expect, it } from "vitest";
import { deriveSpecDeadlineMs } from "@traycer/protocol/host-transport/rtt-deadlines";
import { VIEWER_CONTROL_PLANE_DEADLINES } from "@/lib/browser-view/sessions/control-plane-deadlines";

const { firstFrame } = VIEWER_CONTROL_PLANE_DEADLINES;

describe("deriveSpecDeadlineMs", () => {
  it("gives the first frame 15 seconds without an RTT estimate", () => {
    expect(deriveSpecDeadlineMs(firstFrame, null)).toBe(15_000);
  });

  it("gives the first frame six round trips when that exceeds the floor", () => {
    expect(deriveSpecDeadlineMs(firstFrame, 2_600)).toBe(15_600);
  });
});
