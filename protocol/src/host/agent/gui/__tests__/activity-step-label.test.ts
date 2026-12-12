import { describe, expect, it } from "vitest";
import {
  bareToolName,
  toolCallActivityLabel,
} from "@traycer/protocol/host/agent/gui/activity-step-label";

describe("bareToolName", () => {
  it("drops an MCP server prefix and leaves every other name alone", () => {
    expect(
      [
        "mcp__traycer_a2a__traycer_create_agent",
        "mcp__github__issues.create",
        "github/create_issue",
        "mcp__fetch",
        "Bash",
        "Read src/app.ts",
      ].map(bareToolName),
    ).toEqual([
      "traycer_create_agent",
      "issues.create",
      "create_issue",
      "mcp__fetch",
      "Bash",
      "Read src/app.ts",
    ]);
    expect(
      toolCallActivityLabel("mcp__traycer_a2a__traycer_create_agent", null),
    ).toBe("Used traycer_create_agent");
  });
});
