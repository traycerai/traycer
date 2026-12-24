import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import type {
  RenderedMessagesDisplayContext,
  RenderedMessagesInput,
} from "@/stores/chats/rendered-messages";
import type {
  AssistantTurnMeta,
  SubagentChildSegment,
  SubagentSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";

export function sendToPerson(input: {
  readonly id: string;
  readonly message: string;
  readonly status: ToolSegment["status"];
  readonly parentId: string | null;
}): ToolSegment {
  return {
    id: input.id,
    kind: "tool",
    toolName: "mcp__traycer_a2a__traycer_send_message",
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: {
      receiverAgentId: COURIER_PERSON_RECIPIENT,
      message: input.message,
      responseId: `${input.id}-response`,
      expectReply: false,
    },
    managedCommand: null,
    agentMessageReceipt: null,
    agentMessageDelivery: null,
    botSendReceipt: null,
    status: input.status,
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
    startedAt: 1,
    durationMs: null,
    parentId: input.parentId,
  };
}

export function subagent(
  id: string,
  parentId: string | null,
  children: ReadonlyArray<SubagentChildSegment>,
): SubagentSegment {
  return {
    id,
    kind: "subagent",
    toolImageResults: [],
    name: id,
    agentType: null,
    task: `${id} task`,
    progressUpdates: [],
    result: null,
    isStreaming: false,
    endState: null,
    stopped: false,
    startedAt: null,
    durationMs: null,
    spawnToolCallId: null,
    parentId,
    workflowMeta: null,
    children,
  };
}

export const DISPLAY: RenderedMessagesDisplayContext = {
  resolveUserSenderLabel: () => "You",
  resolveUserSenderAvatarUrl: () => null,
  resolveAgentSenderDisplay: () => ({
    senderLabel: "Bot",
    providerLabel: "Claude Code",
    modelLabel: null,
  }),
  resolveAgentReasoningLabel: () => null,
  resolveAgentServiceTierLabel: () => null,
  contentBlocksPreview: () => "",
};

/** What `useRenderedMessages` reads for a chat at rest holding `messages`. */
export function renderedInput(
  messages: ReadonlyArray<Message>,
): RenderedMessagesInput {
  return {
    messages,
    events: [],
    rowContext: {},
    pendingUserMessages: [],
    withdrawnMessageId: null,
    liveAssistantMessage: null,
    activeTurn: null,
    runStatus: "idle",
    setupCardWindows: [],
    epicId: "epic-1",
    ownerId: "owner-1",
    ownerKind: "chat",
    viewTabId: "tab-1",
  };
}

export const FULL_META: AssistantTurnMeta = {
  provider: "claude",
  providerLabel: "Claude Code",
  profileLabel: "Work profile",
  envCredentialVar: null,
  modelLabel: "Opus 5",
  reasoningEffort: "high",
  reasoningEffortLabel: "High",
  serviceTier: "fast",
  serviceTierLabel: "Fast",
  costUsd: 0.42,
  costEstimated: false,
};
