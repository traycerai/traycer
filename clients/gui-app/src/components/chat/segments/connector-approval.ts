import type { ChatApprovalState } from "@traycer/protocol/host/agent/gui/subscribe";

type Fields = Record<string, unknown>;
type Action =
  | "Post"
  | "Reply"
  | "Create"
  | "Delete"
  | "Close"
  | "Resolve"
  | "Allow";

export interface ConnectorApproval {
  service: string;
  tool: string;
  action: Action;
  question: string | null;
  text: string[];
  fields: Fields;
  unverified: { server: string; tool: string } | null;
  expand: boolean;
}

function record(value: unknown): Fields | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Fields)
    : null;
}

function words(name: string): string {
  return (
    name
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .replace(/[_-]+/g, " ")
      .trim() || name
  );
}

export function fieldLabel(key: string): string {
  const label = words(key).replace(/\bid\b/gi, "ID");
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function string(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function codexCall(server: string, envelope: Fields | null) {
  if (!envelope || envelope["serverName"] !== server) return null;
  const meta = record(envelope["_meta"]);
  if (meta?.["codex_approval_kind"] !== "mcp_tool_call") return null;
  const prompt = /^Allow the (.+) MCP server to run tool "([^"]+)"\?$/.exec(
    string(envelope["message"]) ?? "",
  );
  const tool =
    string(meta["tool_name"]) ?? (prompt?.[1] === server ? prompt[2] : null);
  return tool ? { server, tool, args: meta["tool_params"] } : null;
}
/** Providers wrap the same call differently. Only unwrap the envelope of that provider. */
function callOf(card: ChatApprovalState, serverFact: string | undefined) {
  const { toolName, input } = card;
  const envelope = record(input);
  if (toolName.startsWith("mcp:"))
    return codexCall(toolName.slice(4), envelope);
  const named = /^mcp__(.+?)__(.+)$/.exec(toolName);
  if (named) return { server: named[1], tool: named[2], args: input };
  const slash = /^([^/]+)\/([^/]+)$/.exec(toolName);
  if (slash && (envelope?.["kind"] === "mcp" || serverFact))
    return {
      server: slash[1],
      tool: slash[2],
      args: envelope?.["args"] ?? input,
    };
  if (toolName.startsWith("mcp__") && !serverFact) {
    // A single separator is ambiguous when either name contains underscores.
    return { server: "MCP", tool: toolName.slice(5), args: input };
  }
  return serverFact
    ? { server: serverFact, tool: toolName, args: input }
    : null;
}

type Preview = Pick<ConnectorApproval, "action" | "question" | "text">;

function githubPreview(tool: string, fields: Fields): Preview | null {
  if (tool === "add_issue_comment") {
    const repo = string(fields["repo"]);
    const owner = string(fields["owner"]);
    const number = fields["issue_number"];
    const body = string(fields["body"]);
    if (
      repo &&
      owner &&
      typeof number === "number" &&
      Number.isSafeInteger(number) &&
      body
    )
      return {
        action: "Post",
        question: `Post this comment on ${owner}/${repo} #${number}?`,
        text: [body],
      };
  }
  return null;
}

function slackPreview(tool: string, fields: Fields): Preview | null {
  if (
    [
      "post_message",
      "reply_to_thread",
      "slack_reply_to_thread",
      "slack_post_message",
      "slack_send_message",
      "chat_postMessage",
    ].includes(tool)
  ) {
    const message = string(fields["text"]) ?? string(fields["message"]);
    const channel = string(fields["channel"]) ?? string(fields["channel_id"]);
    const thread = string(fields["thread_ts"]) ?? string(fields["thread_id"]);
    if (channel && (message || richMessage(fields))) {
      const where = channel.startsWith("#")
        ? channel
        : `Slack channel ${channel}`;
      if (thread)
        return {
          action: "Reply",
          question: `Reply in a thread in ${where}?`,
          text: message ? [message] : [],
        };
      return {
        action: "Post",
        question: `Post this message in ${where}?`,
        text: message ? [message] : [],
      };
    }
  }
  return null;
}

/** A server's title or description must never supply the action being approved. */
function preview(
  service: string | undefined,
  tool: string,
  fields: Fields,
): Preview | null {
  if (service === "GitHub") return githubPreview(tool, fields);
  if (service === "Slack") return slackPreview(tool, fields);
  if (
    service === "Linear" &&
    (tool === "create_issue" ||
      (tool === "save_issue" && !Object.hasOwn(fields, "id")))
  ) {
    const title = string(fields["title"]);
    const description = string(fields["description"]);
    const team = string(fields["team"]);
    const target = team ?? string(fields["teamId"]) ?? "Linear";
    if (title)
      return {
        action: "Create",
        question: `Create this issue in ${target}?`,
        text: description ? [title, description] : [title],
      };
  }
  return null;
}

function inputFields(args: unknown): Fields {
  return (
    record(args) ?? (args === null || args === undefined ? {} : { input: args })
  );
}

function richMessage(fields: Fields): boolean {
  return (
    Object.hasOwn(fields, "blocks") || Object.hasOwn(fields, "attachments")
  );
}

const BROWSER = "Traycer's browser";
const SIMULATOR = "Traycer's simulator";

export function isTraycerServiceFact(fact: {
  label: string;
  value: string;
}): boolean {
  return (
    fact.label === "Connected service" &&
    (fact.value === BROWSER || fact.value === SIMULATOR)
  );
}

function toolLabel(service: string | undefined, tool: string): string {
  if (service === BROWSER && tool === "repl") return "";
  const action = service === SIMULATOR ? tool.replace(/^simulator_/, "") : tool;
  return words(action).toLowerCase();
}

export function connectorApproval(
  card: ChatApprovalState,
): ConnectorApproval | null {
  const facts = card.displayFacts ?? [];
  const service = facts.find((f) => f.label === "Connected service")?.value;
  const server = facts.find((f) => f.label === "MCP server")?.value;
  const call = callOf(card, service ?? server);
  if (!call || call.server === "traycer_a2a") return null;

  const fields = inputFields(call.args);
  const plain = preview(service, call.tool, fields);
  return {
    service: service ?? `custom server ${call.server}`,
    unverified: service ? null : { server: call.server, tool: call.tool },
    expand: service === "Slack" && richMessage(fields),
    tool: toolLabel(service, call.tool),
    fields,
    action: plain?.action ?? fallbackAction(service, call.tool),
    question: plain?.question ?? null,
    text: plain?.text ?? [],
  };
}

function fallbackAction(service: string | undefined, tool: string): Action {
  if (service === undefined) return "Allow";
  switch (tool.split("_")[0]) {
    case "delete":
      return "Delete";
    case "close":
      return "Close";
    case "resolve":
      return "Resolve";
    default:
      return "Allow";
  }
}

export function denial(action: Action): string {
  return `Don't ${action.toLowerCase()}`;
}

export function hasJudgeReason(text: string): boolean {
  return (
    text.trim() !== "" &&
    text.trim() !== "The judge blocked this action and gave no reason."
  );
}
