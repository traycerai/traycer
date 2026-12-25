import { describe, expect, it } from "vitest";
import {
  browserSessionsV212,
  browserSessionsV213,
  BROWSER_SESSIONS_PAIRED_TOUCH_MINOR,
} from "@traycer/protocol/host/browser/contracts";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";

describe("browser.sessions@2.13 paired touch", () => {
  it("registers 2.13 over 2.12's frames and names the minor the host gates on", () => {
    const line = hostStreamRpcRegistry["browser.sessions"][2];
    expect(BROWSER_SESSIONS_PAIRED_TOUCH_MINOR).toBe(13);
    expect(line.versions[13]?.contract).toBe(browserSessionsV213);
    expect(browserSessionsV213.schemaVersion).toEqual({ major: 2, minor: 13 });
    expect(browserSessionsV213.openRequestSchema).toBe(
      browserSessionsV212.openRequestSchema,
    );
    expect(browserSessionsV213.serverFrameSchema).toBe(
      browserSessionsV212.serverFrameSchema,
    );
    expect(browserSessionsV213.clientFrameSchema).toBe(
      browserSessionsV212.clientFrameSchema,
    );
  });
});
