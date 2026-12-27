import type { ProjectedChatSubscribeServerFrame } from "@traycer/protocol/host/agent/gui/chat-frame-compat";

/** A completed tool-call block as the host stores it; `stamps` overrides fields. */
export function toolCallBlock(
  blockId: string,
  stamps: Record<string, unknown>,
): Record<string, unknown> {
  return {
    type: "tool_call",
    blockId,
    status: "completed",
    timestamp: 5,
    toolName: "traycer_sandbox_create",
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: null,
    agentMessageReceipt: null,
    managedCommand: null,
    sandbox: null,
    progress: null,
    backgroundOutput: null,
    startedAt: 4,
    endedAt: 5,
    backgroundTask: false,
    stopped: false,
    imageResults: [],
    artifact: null,
    mcpApp: null,
    feedbackDraft: null,
    agentMessageDelivery: null,
    botSendReceipt: null,
    ...stamps,
  };
}

export function assistantRow(
  blocks: readonly unknown[],
): Record<string, unknown> {
  return {
    role: "assistant",
    messageId: "assistant-1",
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "agent-1",
      displayName: "Coder",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks,
    startedAt: 1,
    timestamp: 6,
    turnId: "turn-1",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

export function snapshotFrame(
  message: unknown,
): ProjectedChatSubscribeServerFrame {
  return {
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: "chat-1",
    snapshot: {
      chat: {
        parentId: null,
        id: "chat-1",
        userId: "user-1",
        hostId: "host-1",
        title: "Chat",
        createdAt: 1000,
        updatedAt: 1000,
        isTitleEditedByUser: false,
      },
      access: { role: "owner", ownerUserId: "user-1", canAct: true },
      queue: { status: "idle", items: [] },
      runStatus: "idle",
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: [],
      worktreeBinding: null,
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChangeCount: 0,
      transcriptEpoch: 0,
      rowCount: 1,
      indexRevision: null,
      tail: { fromOrdinal: 0, messages: [message], events: [] },
      derived: {
        latestAssistantUsage: null,
        pinnedTodo: null,
        pinnedTaskTodoItems: [],
        latestForkableAssistantMessageId: null,
        restorableSetupInterruption: null,
        interviewAnswerability: [],
        latestAssistantAuthFailureTurnKey: null,
        setupCardWindows: [],
      },
    },
  };
}

export function rangeFrame(
  message: unknown,
): ProjectedChatSubscribeServerFrame {
  return {
    kind: "range",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: "chat-1",
    range: {
      requestId: "range-1",
      epoch: 0,
      fromOrdinal: 0,
      rowIds: ["assistant-1"],
      messages: [message],
      events: [],
      reachedStart: true,
      reachedEnd: true,
    },
  };
}

function blocksOf(messages: unknown): readonly Record<string, unknown>[] {
  const rows = messages as Array<{ blocks: Record<string, unknown>[] }>;
  return rows.flatMap((row) => row.blocks);
}

/** The blocks of each transcript a frame carries. */
export function transcripts(
  frame: unknown,
): readonly (readonly Record<string, unknown>[])[] {
  const value = frame as {
    snapshot?: {
      chat?: { messages?: unknown };
      tail?: { messages?: unknown };
    };
    range?: { messages?: unknown };
  };
  return [
    value.snapshot?.chat?.messages,
    value.snapshot?.tail?.messages,
    value.range?.messages,
  ]
    .filter((messages) => messages !== undefined)
    .map(blocksOf);
}

/** A snapshot carrying the row in both its whole-chat and tail transcripts. */
export function bothTranscriptsFrame(
  row: () => Record<string, unknown>,
): ProjectedChatSubscribeServerFrame {
  const frame = snapshotFrame(row());
  if (frame.kind !== "snapshot") throw new Error("wrong frame");
  const snapshot = frame.snapshot as { chat: Record<string, unknown> };
  return {
    ...frame,
    snapshot: {
      ...snapshot,
      chat: { ...snapshot.chat, messages: [row()] },
    },
  };
}

const envelope = {
  hasBinaryPayload: false,
  epicId: "epic-1",
  chatId: "chat-1",
} as const;

const settings = {
  harnessId: "codex",
  model: "gpt-5.4",
  permissionMode: "supervised",
  reasoningEffort: "high",
  agentMode: "epic",
} as const;

export const typedSend = {
  kind: "send",
  ...envelope,
  clientActionId: "action-1",
  messageId: "message-1",
  content: { type: "doc", content: [] },
  sender: { type: "user", userId: "user-1" },
  settings,
  accountContext: { type: "PERSONAL" },
  browserAnnotations: [],
} as const;
