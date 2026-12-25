import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import { messageSchema } from "@traycer/protocol/persistence/epic/messages";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";

/** A reply the agent sent to the person: what the bots view draws as a bubble. */
export function bubbleReply(
  messageId: string,
  text: string,
  timestamp: number,
): Chat["messages"][number] {
  return reply(messageId, timestamp, {
    type: "tool_call",
    blockId: `${messageId}-send`,
    status: "completed",
    timestamp,
    toolName: "mcp__traycer_a2a__traycer_send_message",
    agentMessageSend: {
      receiverAgentId: COURIER_PERSON_RECIPIENT,
      message: text,
      responseId: null,
      expectReply: false,
    },
    agentMessageReceipt: null,
    error: null,
  });
}

/** A reply the agent wrote, as Detailed view draws it. */
export function writtenReply(
  messageId: string,
  text: string,
  timestamp: number,
): Chat["messages"][number] {
  return reply(messageId, timestamp, {
    type: "text",
    blockId: `${messageId}-text`,
    status: "completed",
    timestamp,
    text,
  });
}

function reply(
  messageId: string,
  timestamp: number,
  block: Record<string, unknown>,
): Chat["messages"][number] {
  return messageSchema.parse({
    role: "assistant",
    messageId,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "claude",
      displayName: "Claude",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [block],
    startedAt: timestamp,
    timestamp,
    turnId: `${messageId}-turn`,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  });
}
