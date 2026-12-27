export type AgentMessageReceiverChannel = "gui" | "cli";

export type AgentMessageReply =
  | {
      readonly expectsReply: true;
      readonly responseId: string;
    }
  | {
      readonly expectsReply: false;
    };

export interface AgentMessageSenderDisplay {
  readonly agentId: string;
  readonly title: string | null;
  readonly harnessId: string | null;
}

export interface FormatAgentMessageInput {
  readonly receiverChannel: AgentMessageReceiverChannel;
  readonly sender: AgentMessageSenderDisplay;
  /**
   * `null`: no reply line at all, for a host message whose body says what to
   * do next, where "No reply is required." would read as "do nothing".
   */
  readonly reply: AgentMessageReply | null;
  /**
   * How the receiver is told to answer a message that expects a reply, up to
   * "to reply with responseId=…". Absent: the line every receiver gets,
   * "Use the traycer_send_message tool".
   */
  readonly replyInstruction?: string;
  readonly body: string;
}

/**
 * One body for both channels. Every A2A-capable agent — GUI turn or terminal
 * launch — is handed the same host-owned `traycer_a2a` MCP catalog, so the
 * reply instruction names `traycer_send_message` on both. The `cli` channel
 * discriminator survives for transport-specific recovery: terminal background
 * notifications can be truncated, so their footer retains the durable inbox
 * read command. Reply mechanics remain MCP-only; the CLI is not advertised as
 * a second A2A control surface.
 */
export function formatAgentMessage(input: FormatAgentMessageInput): string {
  switch (input.receiverChannel) {
    case "gui":
      return formatToolAddressedAgentMessage(input);
    case "cli":
      return `${formatToolAddressedAgentMessage(input)}
[traycer:agent-message] ─── end of message ───
[traycer:agent-message] If the message above looks cut off, read it in full with: traycer agent inbox`;
    default: {
      const _exhaustiveCheck: never = input.receiverChannel;
      throw new Error(`Unhandled agent message channel: ${_exhaustiveCheck}`);
    }
  }
}

function formatToolAddressedAgentMessage(
  input: FormatAgentMessageInput,
): string {
  const header = `[traycer:agent-message] from ${formatAgentMessageSenderLabel(input.sender)}`;
  if (input.reply === null) return `${header}\n\n${input.body}`;
  const replyLine = input.reply.expectsReply
    ? `[traycer:agent-message] A reply is expected. ${input.replyInstruction ?? "Use the traycer_send_message tool"} to reply with responseId="${singleLine(input.reply.responseId)}".
[traycer:agent-message] The responseId names this sender's thread, not this single message: follow-up messages may arrive with the same responseId, and one reply with it answers everything on the thread. Only a reply carrying the responseId completes the request — a fresh message does not.`
    : "[traycer:agent-message] No reply is required.";

  return `${header}
${replyLine}

${input.body}`;
}

/**
 * The sender's label on one line. Every field is the sending peer's to set, so
 * each is passed through {@link singleLine}: none can end the header and write
 * a line of its own.
 */
export function formatAgentMessageSenderLabel(
  sender: AgentMessageSenderDisplay,
): string {
  const agentId = singleLine(sender.agentId);
  const senderName =
    sender.title !== null
      ? `${singleLine(sender.title)} (agent ${agentId})`
      : `agent ${agentId}`;
  const harnessSuffix =
    sender.harnessId !== null ? ` [${singleLine(sender.harnessId)}]` : "";
  return `${senderName}${harnessSuffix}`;
}

/**
 * `text` with every line break and control character written as an escape
 * (`\n`, `\r`, `\t`, or `\uXXXX`), so a header field stays on its line. Only
 * header fields pass through it; the message body is never changed.
 */
function singleLine(text: string): string {
  return text.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, (char) => {
    switch (char) {
      case "\n":
        return "\\n";
      case "\r":
        return "\\r";
      case "\t":
        return "\\t";
      default:
        return `\\u${(char.codePointAt(0) ?? 0).toString(16).padStart(4, "0")}`;
    }
  });
}
