import { describe, expect, it } from "vitest";
import {
  simulatorStreamServerFrameSchemaV10,
  simulatorStreamServerFrameSchemaV11,
} from "../simulator/stream-contracts";

const reuse = {
  allowed: true,
  sessionId: "session-1",
  instanceKey: "device-instance-2",
  captureEpoch: "jpeg-capture-5",
  sequence: 3,
  navigationGeneration: 0,
  permissionGeneration: "jpeg-permission-2",
  ageMs: 10,
  remainingMs: 600,
};

const jpeg = {
  kind: "video",
  hasBinaryPayload: true,
  unit: "jpeg",
};

describe("simulator stream provenance @1.1", () => {
  it("requires reuse and replay-seed provenance on 1.1 video frames", () => {
    const live = {
      ...jpeg,
      provenance: { replaySeed: false, reuse },
    };
    expect(simulatorStreamServerFrameSchemaV11.safeParse(live).success).toBe(
      true,
    );
    expect(simulatorStreamServerFrameSchemaV11.safeParse(jpeg).success).toBe(
      false,
    );
    expect(
      simulatorStreamServerFrameSchemaV11.safeParse({
        ...jpeg,
        provenance: { replaySeed: true, reuse: null },
      }).success,
    ).toBe(true);
    expect(
      simulatorStreamServerFrameSchemaV11.safeParse({
        ...jpeg,
        provenance: { replaySeed: false, reuse: { ...reuse, ageMs: -1 } },
      }).success,
    ).toBe(false);
    expect(simulatorStreamServerFrameSchemaV10.safeParse(live).success).toBe(
      false,
    );
  });

  it("carries a terminal invalidation without changing simulator-stream authority", () => {
    expect(
      simulatorStreamServerFrameSchemaV11.safeParse({
        kind: "frameInvalidated",
        hasBinaryPayload: false,
      }).success,
    ).toBe(true);
    expect(
      simulatorStreamServerFrameSchemaV11.safeParse({
        kind: "frameInvalidated",
        hasBinaryPayload: false,
        cause: "navigation",
      }).success,
    ).toBe(false);
  });
});
