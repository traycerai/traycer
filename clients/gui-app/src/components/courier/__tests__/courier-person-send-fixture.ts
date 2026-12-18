import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import { messageSchema } from "@traycer/protocol/persistence/epic/messages";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";
import type { ToolSegment } from "@/stores/composer/chat-store";

/** A bot's completed send to the person: one bubble of its conversation. */
export function personSend(
  id: string,
  message: string,
  startedAt: number,
): ToolSegment {
  return {
    id,
    kind: "tool",
    toolName: "mcp__traycer_a2a__traycer_send_message",
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: {
      receiverAgentId: COURIER_PERSON_RECIPIENT,
      message,
      responseId: null,
      expectReply: false,
    },
    managedCommand: null,
    agentMessageReceipt: null,
    agentMessageDelivery: null,
    botSendReceipt: null,
    status: "completed",
    isStreaming: false,
    endState: null,
    stopped: false,
    progress: null,
    backgroundOutput: null,
    backgroundTask: false,
    imageResults: [],
    artifact: null,
    mcpApp: null,
    feedbackDraft: null,
    startedAt,
    durationMs: null,
    parentId: null,
  };
}

/** A persisted assistant row holding a tool call made by {@link personSend}. */
export function personSendMessage(
  messageId: string,
  send: ToolSegment,
  timestamp: number,
): Extract<Chat["messages"][number], { role: "assistant" }> {
  const parsed = messageSchema.parse({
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
    blocks: [
      {
        type: "tool_call",
        blockId: send.id,
        status: send.status,
        timestamp,
        toolName: send.toolName,
        agentMessageReceipt: null,
        error: send.error,
        agentMessageSend: send.agentMessageSend,
      },
    ],
    startedAt: timestamp,
    timestamp,
    turnId: `${messageId}-turn`,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  });
  if (parsed.role !== "assistant")
    throw new Error("expected assistant message");
  return parsed;
}
