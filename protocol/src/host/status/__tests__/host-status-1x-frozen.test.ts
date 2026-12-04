import { describe, expect, it } from "vitest";
import {
  hostBusyBreakdownV1Schema,
  hostStatusAgentSessionSchema,
  hostStatusV111,
} from "../contracts";

describe("host.status 1.x frozen wire contract", () => {
  it("keeps every field on the latest 1.x response", () => {
    expect(Object.keys(hostStatusV111.responseSchema.shape).sort()).toEqual(
      [
        "busy",
        "busyBreakdown",
        "busySessionCount",
        "crossHostMessaging",
        "install",
        "previousExit",
        "processMemory",
        "protocolVersion",
        "ready",
        "sessions",
        "storeFormats",
        "updateOperation",
        "updateProgress",
        "updateTransaction",
        "updatesExternallyManaged",
        "hostVersion",
      ].sort(),
    );
  });

  it("freezes the V1 busy breakdown and terminal-agent session kind", () => {
    expect(Object.keys(hostBusyBreakdownV1Schema.shape).sort()).toEqual([
      "activeTerminalAgents",
      "busyTerminals",
      "workingAgents",
    ]);
    expect(
      hostStatusAgentSessionSchema.shape.kind.safeParse("terminal-agent")
        .success,
    ).toBe(true);
  });
});
