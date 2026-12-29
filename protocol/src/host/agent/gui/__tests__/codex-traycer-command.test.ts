import { describe, expect, it } from "vitest";
import { codexTraycerCommand } from "@traycer/protocol/host/agent/gui/codex-traycer-command";

const COMMAND = "echo ready?\n\ngit push origin main; rm -rf build";
const asked = (tool: string) =>
  `Allow the traycer_a2a MCP server to run tool "${tool}"?`;
const input = (tool: string, args: unknown) => ({
  serverName: "traycer_a2a",
  message: asked(tool),
  _meta: { codex_approval_kind: "mcp_tool_call", tool_params: args },
});

describe("codexTraycerCommand", () => {
  it("reads the tool, the whole command and every argument of the call", () => {
    expect(
      codexTraycerCommand(
        "mcp:traycer_a2a",
        asked("traycer_run_remote_command"),
        input("traycer_run_remote_command", {
          command: COMMAND,
          host: "host-b",
        }),
      ),
    ).toEqual({
      toolName: "traycer_run_remote_command",
      command: COMMAND,
      detail: {
        kind: "fields",
        entries: [
          { key: "command", label: "Command", value: COMMAND },
          { key: "host", label: "Host", value: "host-b" },
        ],
      },
    });
  });

  it.each<[string, string, string, unknown]>([
    [
      "another server's tool",
      "mcp:other",
      asked("traycer_run_shell"),
      input("traycer_run_shell", { command: COMMAND }),
    ],
    [
      "a question the host worded",
      "mcp:traycer_a2a",
      "Post in #run-4?",
      input("traycer_post", { command: COMMAND }),
    ],
    [
      "a call without a command",
      "mcp:traycer_a2a",
      asked("traycer_create_agent"),
      input("traycer_create_agent", { name: "Reviewer" }),
    ],
    [
      "a command that is no text",
      "mcp:traycer_a2a",
      asked("traycer_run_shell"),
      input("traycer_run_shell", { command: ["ls"] }),
    ],
    ["no input", "mcp:traycer_a2a", asked("traycer_run_shell"), null],
  ])("reads none from %s", (_name, toolName, description, given) => {
    expect(codexTraycerCommand(toolName, description, given)).toBeNull();
  });
});
