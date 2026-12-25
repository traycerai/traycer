import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import {
  messageSchema,
  type Message,
} from "@traycer/protocol/persistence/epic/messages";

// The conversation the chat tile's reaction tests draw: what the person said
// first, and the bot's one message to them.

export const SEND_BLOCK_ID = "send-1";
export const SEND_RECORD_ID = "message-send";

const BOT_SENDER = {
  type: "agent",
  harnessId: "claude",
  agentId: "claude",
  displayName: "Claude",
  reply: { expectsReply: false },
  inReplyTo: null,
} as const;

export function assistantRecord(
  messageId: string,
  timestamp: number,
  blocks: ReadonlyArray<Record<string, unknown>>,
): Message {
  return messageSchema.parse({
    role: "assistant",
    messageId,
    sender: BOT_SENDER,
    blocks,
    startedAt: timestamp,
    timestamp,
    turnId: `turn-${messageId}`,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  });
}

/** The bot's message to the person. */
export function botSend(): Message {
  return botSendOf("The release notes are consistent with the changelog.");
}

export function botSendOf(message: string): Message {
  return assistantRecord(SEND_RECORD_ID, 100, [
    {
      type: "tool_call",
      blockId: SEND_BLOCK_ID,
      status: "completed",
      timestamp: 100,
      toolName: "mcp__traycer_a2a__traycer_send_message",
      agentMessageSend: {
        receiverAgentId: COURIER_PERSON_RECIPIENT,
        message,
        responseId: null,
        expectReply: false,
      },
      agentMessageReceipt: null,
      error: null,
    },
  ]);
}

/** What the person said first, so the conversation has a beginning. */
export function opening(): Message {
  return messageSchema.parse({
    role: "user",
    messageId: "message-opening",
    sender: { type: "user", userId: "owner-1" },
    message: {
      kind: "user",
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Can you check the notes?" }],
          },
        ],
      },
      browserAnnotations: [],
    },
    timestamp: 50,
    sessionAnchor: null,
  });
}
