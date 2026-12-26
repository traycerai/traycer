import type { Message } from "@traycer/protocol/persistence/epic/schemas";

/** The person whose task a saved conversation's page belongs to. */
export const SAVED_CONVERSATION_VIEWER_ID = "saved-conversation-viewer";

type AssistantBlock = Extract<Message, { role: "assistant" }>["blocks"][number];
type ToolCallBlock = Extract<AssistantBlock, { type: "tool_call" }>;

/** A finished tool call; `stamps` is what the host wrote on it. */
export function savedToolCall(
  blockId: string,
  toolName: string,
  timestamp: number,
  options: {
    readonly detail: string;
    readonly stamps: Partial<ToolCallBlock>;
  },
): AssistantBlock {
  return {
    type: "tool_call",
    blockId,
    toolName,
    status: "completed",
    timestamp,
    startedAt: timestamp,
    endedAt: timestamp + 1,
    inputSummary: options.detail,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: null,
    request: null,
    managedCommand: null,
    sandbox: null,
    agentMessageReceipt: null,
    agentMessageDelivery: null,
    botSendReceipt: null,
    artifact: null,
    mcpApp: null,
    feedbackDraft: null,
    progress: null,
    backgroundOutput: null,
    backgroundTask: false,
    stopped: false,
    imageResults: [],
    ...options.stamps,
  };
}

/** One finished turn of the conversation's bot. */
export function savedTurn(
  messageId: string,
  botName: string,
  blocks: ReadonlyArray<AssistantBlock>,
): Extract<Message, { role: "assistant" }> {
  return {
    role: "assistant",
    messageId,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: `agent-${messageId}`,
      displayName: botName,
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [...blocks],
    startedAt: 1_010,
    timestamp: 1_010,
    turnId: messageId,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}
