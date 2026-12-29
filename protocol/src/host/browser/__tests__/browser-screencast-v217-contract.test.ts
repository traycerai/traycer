import { describe, expect, it } from "vitest";
import {
  BROWSER_SCREENCAST_TYPING_REFUSAL_MINOR,
  browserScreencastV20,
  browserScreencastV214,
  browserScreencastV217,
} from "@traycer/protocol/host/browser/contracts";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";

const refused = {
  kind: "typingRefused",
  hasBinaryPayload: false,
  armEpoch: 2,
  seq: 19,
} as const;

describe("browser.screencast@2.17 typing refusal contract", () => {
  it("registers 2.17 as the latest minor", () => {
    const line = hostStreamRpcRegistry["browser.screencast"][2];
    expect(line.latestMinor).toBe(BROWSER_SCREENCAST_TYPING_REFUSAL_MINOR);
    expect(line.versions[17]?.contract).toBe(browserScreencastV217);
    expect(browserScreencastV217.schemaVersion).toEqual({
      major: 2,
      minor: BROWSER_SCREENCAST_TYPING_REFUSAL_MINOR,
    });
  });

  it("accepts only the strict typingRefused server frame on 2.17", () => {
    expect(browserScreencastV217.serverFrameSchema.parse(refused)).toEqual(
      refused,
    );
    expect(
      browserScreencastV20.serverFrameSchema.safeParse(refused).success,
    ).toBe(false);
    expect(
      browserScreencastV214.serverFrameSchema.safeParse(refused).success,
    ).toBe(false);
    expect(
      browserScreencastV217.serverFrameSchema.safeParse({
        ...refused,
        hasBinaryPayload: true,
      }).success,
    ).toBe(false);
    expect(
      browserScreencastV217.serverFrameSchema.safeParse({
        ...refused,
        seq: -1,
      }).success,
    ).toBe(false);
    expect(
      browserScreencastV217.serverFrameSchema.safeParse({
        ...refused,
        unexpected: true,
      }).success,
    ).toBe(false);
  });
});
