import { describe, expect, it } from "vitest";
import { browserScreencastV29 } from "@traycer/protocol/host/browser/contracts";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";

describe("browser.screencast@2.9 channel touch contract", () => {
  it("registers 2.9 in the 2.x line", () => {
    const line = hostStreamRpcRegistry["browser.screencast"][2];
    expect(line.versions[9]?.contract).toBe(browserScreencastV29);
    expect(browserScreencastV29.schemaVersion).toEqual({ major: 2, minor: 9 });
  });
});
