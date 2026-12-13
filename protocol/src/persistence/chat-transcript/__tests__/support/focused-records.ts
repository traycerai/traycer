import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  chatEventSchema,
  type ChatEvent,
} from "@traycer/protocol/persistence/epic/chat-events";
import { contentBlockSchema } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  messageSchema,
  type Message,
} from "@traycer/protocol/persistence/epic/messages";
import type {
  OpenChatEvent,
  OpenContentBlock,
  OpenMessage,
} from "@traycer/protocol/persistence/epic/open-harness-records";

/** Real records for the focused-view tests, built through the schemas. */

export type Block = Record<string, unknown>;

export const AGENT_SENDER = {
  type: "agent",
  harnessId: "claude",
  agentId: "agent-1",
  displayName: null,
  reply: { expectsReply: false },
  inReplyTo: null,
};

export const SYSTEM_AGENT_SENDER = {
  type: "agent",
  harnessId: "claude",
  agentId: "traycer:system",
  displayName: null,
  reply: { expectsReply: false },
  inReplyTo: null,
};

export const PERSON_SENDER = { type: "user", userId: "u-1" };

export const REACTION_STAMP = { messageId: "m-1", emoji: "\u{1F44D}" };

export const ARTIFACT_STAMP = {
  artifactId: "a-1",
  title: "Doc",
  manifest: { files: {}, capturedAt: 1 },
  originChatId: "chat-1",
};

export const INPUT_REQUEST_STAMP = {
  requestId: "req-1",
  input: {
    title: "Confirm",
    fields: [],
  },
  secret: null,
  settlement: null,
};

export const PERMISSION_REQUEST_STAMP = {
  requestId: "req-perm-1",
  input: null,
  secret: null,
  settlement: null,
};

export const RECEIPT_PROVIDER_NOTICE = {
  harnessId: "claude",
  noticeKind: "fallback_settled",
  tone: "warning",
  title: "Switched provider",
  message: null,
  details: [],
  metadata: null,
  receipt: {
    causeLabel: "Rate limited",
    steps: [],
  },
};

export const FAILURE_DETAIL = { reason: "rate_limit" };

let blockSeq = 0;

export function resetBlockSeq(): void {
  blockSeq = 0;
}

export function blockBase(type: string, extra: Block): Block {
  blockSeq += 1;
  return {
    blockId: `b-${blockSeq}`,
    status: "completed",
    timestamp: 1,
    type,
    ...extra,
  };
}

export function parseBlock(raw: Block): OpenContentBlock {
  return contentBlockSchema.parse(raw);
}

export const text = (extra: Block): Block =>
  blockBase("text", { text: "words", providerNotice: null, ...extra });

export const reasoning = (extra: Block): Block =>
  blockBase("reasoning", { content: "thinking", ...extra });

export const toolCall = (extra: Block): Block =>
  blockBase("tool_call", { toolName: "Read", error: null, ...extra });

export const commandBlock = (extra: Block): Block =>
  blockBase("command", {
    command: "echo ok",
    cwd: null,
    exitCode: 0,
    ...extra,
  });

export const sendToPerson = (extra: Block): Block =>
  toolCall({
    toolName: "traycer_send_message",
    agentMessageSend: {
      receiverAgentId: "person",
      message: "done",
      responseId: null,
      expectReply: false,
    },
    ...extra,
  });

export const subagent = (extra: Block): Block =>
  blockBase("subagent", {
    name: "helper",
    task: "look into it",
    progressUpdates: [],
    result: null,
    ...extra,
  });

export const steer = (extra: Block): Block =>
  blockBase("steer", {
    queueItemId: "q-1",
    messageId: "m-gone",
    content: { type: "doc" },
    mode: "safe_point",
    sender: null,
    ...extra,
  });

export const errorBlock = (extra: Block): Block =>
  blockBase("error", {
    message: "boom",
    recoverable: true,
    code: null,
    ...extra,
  });

export const approval = (extra: Block): Block =>
  blockBase("approval", {
    toolName: "Bash",
    description: null,
    decision: null,
    ...extra,
  });

export const interview = (extra: Block): Block =>
  blockBase("interview", {
    toolName: null,
    title: null,
    description: null,
    questions: [],
    answers: [],
    error: null,
    metadata: null,
    ...extra,
  });

export const fileChange = (extra: Block): Block =>
  blockBase("file_change", {
    filePath: "a.ts",
    operation: "edit",
    diffSource: "none",
    reason: "snapshot",
    ...extra,
  });

export const artifactOperation = (extra: Block): Block =>
  blockBase("artifact_operation", {
    operation: "create",
    kind: "html",
    artifactId: "art-1",
    title: "Page",
    beforeHash: null,
    afterHash: null,
    ...extra,
  });

export function sessionAnchor(extra: Block): Block {
  return {
    harnessId: "claude",
    hostId: "host-1",
    sessionId: "sess-1",
    sessionWorkspaceSnapshot: {
      workspaceKind: "session-snapshot",
      primaryWorkspace: "repo",
      secondaryWorkspaces: [],
    },
    claudeMessageUuid: "uuid-1",
    createdAt: 1,
    profileId: null,
    labelSnapshot: null,
    ...extra,
  };
}

export const planBlock = (extra: Block): Block =>
  blockBase("plan", {
    planStatus: "ready",
    planId: "plan-1",
    harnessId: "claude",
    source: {
      harnessId: "claude",
      sessionId: null,
      turnId: null,
      kind: "agent",
    },
    title: null,
    summary: null,
    markdownPreview: "",
    fullContentRef: null,
    steps: [],
    actions: [],
    approvalId: null,
    supersededByPlanId: null,
    metadata: null,
    ...extra,
  });

export function assistantTurn(
  blocks: readonly Block[],
  turnId: string,
): Message {
  return assistantTurnWith(blocks, turnId, {});
}

export function assistantTurnWith(
  blocks: readonly Block[],
  turnId: string,
  extra: Block,
): Extract<Message, { readonly role: "assistant" }> {
  const parsed = messageSchema.parse({
    role: "assistant",
    messageId: `m-${turnId}`,
    sender: AGENT_SENDER,
    blocks,
    startedAt: 1,
    timestamp: 10,
    turnId,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    imageResolutions: [],
    ...extra,
  });
  if (parsed.role !== "assistant") {
    throw new Error("expected assistant message");
  }
  return parsed;
}

export function userMessage(
  messageId: string,
  sender: unknown,
  content: JsonContent,
): Message {
  return userMessageWith(messageId, sender, content, {});
}

export function userMessageWith(
  messageId: string,
  sender: unknown,
  content: JsonContent,
  extra: Block,
): Extract<Message, { readonly role: "user" }> {
  const parsed = messageSchema.parse({
    role: "user",
    messageId,
    sender,
    message:
      typeof sender === "object" &&
      sender !== null &&
      "type" in sender &&
      sender.type === "agent"
        ? {
            kind: "agent",
            content,
            fromAgentId:
              "agentId" in sender && typeof sender.agentId === "string"
                ? sender.agentId
                : "agent-1",
            senderTitle: null,
            senderHarnessId: null,
            reply: { expectsReply: false },
          }
        : { kind: "user", content },
    timestamp: 1,
    sessionAnchor: null,
    ...extra,
  });
  if (parsed.role !== "user") {
    throw new Error("expected user message");
  }
  return parsed;
}

export function eventOf(type: string, fields: Block): ChatEvent {
  return chatEventSchema.parse({
    eventId: "e-1",
    type,
    timestamp: 5,
    clientActionId: null,
    actor: null,
    message: null,
    turnId: null,
    messageId: null,
    queueItemId: null,
    approvalId: null,
    blockId: null,
    severity: "info",
    metadata: null,
    ...fields,
  });
}

export function chat(
  messages: readonly OpenMessage[],
  events: readonly OpenChatEvent[],
): {
  readonly messages: readonly OpenMessage[];
  readonly events: readonly OpenChatEvent[];
  readonly activeTurnId: null;
  readonly chatId: string;
} {
  return { messages, events, activeTurnId: null, chatId: "chat-1" };
}
