import { describe, expect, it } from "vitest";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";

const line = hostStreamRpcRegistry["providers.changed"][1];

function frameSchemaOf(minor: keyof typeof line.versions) {
  return line.versions[minor].contract.serverFrameSchema;
}

const STATUS_CHANGED = {
  kind: "environmentStatusChanged",
  hasBinaryPayload: false,
};

describe("providers.changed @1.3", () => {
  it.each([0, 1, 2] as const)(
    "keeps `environmentStatusChanged` off the released @1.%i line",
    (minor) => {
      expect(frameSchemaOf(minor).safeParse(STATUS_CHANGED).success).toBe(
        false,
      );
    },
  );

  it("carries `environmentStatusChanged` with nothing about what changed", () => {
    expect(frameSchemaOf(3).parse(STATUS_CHANGED)).toEqual(STATUS_CHANGED);
  });

  it("reads every frame an @1.2 host sends", () => {
    for (const frame of [
      { kind: "changed", providerId: "codex", hasBinaryPayload: false },
      { kind: "changed", providerId: "commandcode", hasBinaryPayload: false },
      { kind: "pong", hasBinaryPayload: false },
    ]) {
      expect(frameSchemaOf(2).parse(frame)).toEqual(frame);
      expect(frameSchemaOf(3).parse(frame)).toEqual(frame);
    }
  });
});
