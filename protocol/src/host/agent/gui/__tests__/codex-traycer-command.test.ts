import { describe, expect, it } from "vitest";
import { approvalDisplay } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import { codexTraycerCommand } from "@traycer/protocol/host/agent/gui/codex-traycer-command";

const COMMAND = "git push origin main; rm -rf build";
const asked = (tool: string) =>
  `Allow the traycer_a2a MCP server to run tool "${tool}"?`;
const input = (tool: string, args: unknown) => ({
  serverName: "traycer_a2a",
  message: asked(tool),
  _meta: { codex_approval_kind: "mcp_tool_call", tool_params: args },
});

describe("a command Codex runs with a Traycer tool", () => {
  it("is shown as the command, wherever the approval is named", () => {
    expect(
      approvalDisplay(
        "mcp:traycer_a2a",
        asked("traycer_run_shell"),
        input("traycer_run_shell", { command: COMMAND, monitor: false }),
      ),
    ).toEqual({
      description: COMMAND,
      inputSummary: COMMAND,
      inputDetail: { kind: "command", command: COMMAND },
    });
  });

  it("keeps the computer it runs on beside the command", () => {
    const shown = approvalDisplay(
      "mcp:traycer_a2a",
      asked("traycer_run_remote_command"),
      input("traycer_run_remote_command", { command: COMMAND, host: "host-b" }),
    );
    expect(shown.description).toBe(COMMAND);
    expect(shown.inputDetail).toEqual({
      kind: "fields",
      entries: [
        { key: "command", label: "Command", value: COMMAND },
        { key: "host", label: "Host", value: "host-b" },
      ],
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
    ["no input", "mcp:traycer_a2a", asked("traycer_run_shell"), null],
  ])("leaves %s as it is", (_name, toolName, description, given) => {
    expect(codexTraycerCommand(toolName, description, given)).toBeNull();
    expect(approvalDisplay(toolName, description, given).description).toBe(
      description,
    );
  });
});
