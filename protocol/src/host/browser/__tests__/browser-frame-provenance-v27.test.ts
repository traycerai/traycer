import { describe, expect, it } from "vitest";
import { browserScreencastV26, browserScreencastV27 } from "../contracts";

const reuse = {
  allowed: true,
  sessionId: "session-1",
  instanceKey: "tab-1",
  captureEpoch: "capture-4",
  sequence: 5,
  navigationGeneration: 2,
  permissionGeneration: "permission-3",
  ageMs: 5,
  remainingMs: 500,
};

const image = {
  kind: "frame",
  hasBinaryPayload: true,
  sequence: 5,
  metadata: {
    offsetTop: 0,
    pageScaleFactor: 1,
    deviceWidth: 800,
    deviceHeight: 600,
    scrollOffsetX: 0,
    scrollOffsetY: 0,
    timestamp: 5,
  },
};

describe("browser screencast provenance @2.7", () => {
  it("requires scoped frame provenance on 2.7 and keeps 2.6 strict", () => {
    const live = {
      ...image,
      provenance: { replaySeed: false, reuse },
    };
    expect(browserScreencastV27.serverFrameSchema.safeParse(live).success).toBe(
      true,
    );
    expect(
      browserScreencastV27.serverFrameSchema.safeParse(image).success,
    ).toBe(false);
    expect(
      browserScreencastV27.serverFrameSchema.safeParse({
        ...image,
        provenance: {
          replaySeed: false,
          reuse: { ...reuse, instanceKey: undefined },
        },
      }).success,
    ).toBe(false);
    expect(browserScreencastV26.serverFrameSchema.safeParse(live).success).toBe(
      false,
    );
  });

  it("distinguishes repaintable navigation/pause invalidations from terminal ones", () => {
    const base = { kind: "frameInvalidated", hasBinaryPayload: false };
    expect(browserScreencastV27.serverFrameSchema.safeParse(base).success).toBe(
      true,
    );
    expect(
      browserScreencastV27.serverFrameSchema.safeParse({
        ...base,
        cause: "navigation",
      }).success,
    ).toBe(true);
    expect(
      browserScreencastV27.serverFrameSchema.safeParse({
        ...base,
        cause: "pause",
      }).success,
    ).toBe(true);
    expect(
      browserScreencastV27.serverFrameSchema.safeParse({
        ...base,
        cause: "replacement",
      }).success,
    ).toBe(false);
  });
});
