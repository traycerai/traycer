import { contentBlockSchema } from "@traycer/protocol/persistence/epic/content-blocks";
import type { OpenContentBlock } from "@traycer/protocol/persistence/epic/open-harness-records";

/** Real records for the focused-view tests, built through the schemas. */

export type Block = Record<string, unknown>;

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
