import { describe, expect, it } from "vitest";
import {
  BROWSER_SCREENCAST_RENEWED_SERVERS_MINOR,
  browserScreencastV212,
  browserScreencastV213,
} from "@traycer/protocol/host/browser/contracts";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";

describe("browser.screencast@2.13 renewed servers contract", () => {
  it("is registered as the latest minor of the 2.x line", () => {
    const line = hostStreamRpcRegistry["browser.screencast"][2];
    expect(line.latestMinor).toBe(BROWSER_SCREENCAST_RENEWED_SERVERS_MINOR);
    expect(line.versions[13]?.contract).toBe(browserScreencastV213);
    expect(browserScreencastV213.schemaVersion).toEqual({
      major: 2,
      minor: 13,
    });
  });

  it("has 2.12's frames", () => {
    expect(browserScreencastV213.openRequestSchema).toBe(
      browserScreencastV212.openRequestSchema,
    );
    expect(browserScreencastV213.serverFrameSchema).toBe(
      browserScreencastV212.serverFrameSchema,
    );
    expect(browserScreencastV213.clientFrameSchema).toBe(
      browserScreencastV212.clientFrameSchema,
    );
  });
});
