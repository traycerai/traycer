import { describe, expect, it } from "vitest";
import {
  BROWSER_SCREENCAST_TYPING_REFUSAL_MINOR,
  browserScreencastV213,
  browserScreencastV214,
} from "@traycer/protocol/host/browser/contracts";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";

describe("browser.screencast@2.14 long typing contract", () => {
  it("keeps long typing registered on the 2.x line", () => {
    const line = hostStreamRpcRegistry["browser.screencast"][2];
    expect(line.latestMinor).toBe(BROWSER_SCREENCAST_TYPING_REFUSAL_MINOR);
    expect(line.versions[14]?.contract).toBe(browserScreencastV214);
    expect(browserScreencastV214.schemaVersion).toEqual({
      major: 2,
      minor: 14,
    });
  });

  it("has 2.13's frames", () => {
    expect(browserScreencastV214.openRequestSchema).toBe(
      browserScreencastV213.openRequestSchema,
    );
    expect(browserScreencastV214.serverFrameSchema).toBe(
      browserScreencastV213.serverFrameSchema,
    );
    expect(browserScreencastV214.clientFrameSchema).toBe(
      browserScreencastV213.clientFrameSchema,
    );
  });
});
