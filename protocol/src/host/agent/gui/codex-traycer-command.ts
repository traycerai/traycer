import {
  deriveToolInputFields,
  type ToolInputDetail,
} from "@traycer/protocol/host/agent/gui/tool-input-detail";

/** How Codex names a call of any tool of the Traycer server. */
export const CODEX_TRAYCER_CALL = "mcp:traycer_a2a";

/** A command an agent runs with one of Traycer's own tools. */
export interface CodexTraycerCommand {
  /** The tool's own name, such as `traycer_run_shell`. */
  readonly toolName: string;
  readonly command: string;
  /** Every argument of the call. */
  readonly detail: ToolInputDetail | null;
  /** The call names a computer to run on, which the command does not say. */
  readonly namesHost: boolean;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * The command in an approval Codex raises for a Traycer tool, or null for any
 * other approval. Codex asks "Allow the traycer_a2a MCP server to run tool
 * …?" and wraps the call's arguments in its request, so nothing it says shows
 * the command. A description the host worded itself is a question to show as
 * it is.
 */
export function codexTraycerCommand(
  toolName: string,
  description: string,
  input: unknown,
): CodexTraycerCommand | null {
  if (toolName !== CODEX_TRAYCER_CALL) return null;
  const request = record(input);
  const meta = record(request?.["_meta"]);
  const args = record(meta?.["tool_params"]);
  if (args === null || meta?.["codex_approval_kind"] !== "mcp_tool_call") {
    return null;
  }
  const command = args["command"];
  const tool =
    /^Allow the traycer_a2a MCP server to run tool "([^"]+)"\?$/.exec(
      description,
    )?.[1];
  if (
    tool === undefined ||
    typeof command !== "string" ||
    command.trim().length === 0
  ) {
    return null;
  }
  return {
    toolName: tool,
    command,
    detail: deriveToolInputFields(args),
    namesHost: typeof args["host"] === "string",
  };
}
