import { describe, expect, it } from "vitest";
import {
  chatSubscribeV149,
  chatSubscribeV150,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { projectChatServerFrameForVersion } from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import type { ProjectedChatSubscribeServerFrame } from "@traycer/protocol/host/agent/gui/chat-frame-compat";

const SANDBOX = {
  sandboxId: "sandbox-1",
  hostId: "host-1",
  name: "Build machine",
  os: "linux",
  cpus: 4,
  memoryMb: 8192,
};

function toolCall(
  blockId: string,
  sandbox: typeof SANDBOX | null,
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
    sandbox,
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
  };
}

function assistantRow(blocks: readonly unknown[]): Record<string, unknown> {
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

function snapshotFrame(message: unknown): ProjectedChatSubscribeServerFrame {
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

function rangeFrame(message: unknown): ProjectedChatSubscribeServerFrame {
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

function blockDeltaFrame(): ProjectedChatSubscribeServerFrame {
  return {
    kind: "blockDelta",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: "chat-1",
    event: {
      type: "tool_call.completed",
      blockId: "block-1",
      timestamp: 5,
      toolName: "traycer_sandbox_create",
      agentMessageSend: null,
      sandbox: SANDBOX,
    },
  };
}

// A transcript row as the host stores it: the host's card beside an ordinary
// call, whose `sandbox` is null.
function mixedRow(): Record<string, unknown> {
  return assistantRow([toolCall("card", SANDBOX), toolCall("ordinary", null)]);
}

function blocksOf(messages: unknown): readonly Record<string, unknown>[] {
  const rows = messages as Array<{ blocks: Record<string, unknown>[] }>;
  return rows.flatMap((row) => row.blocks);
}

/** The blocks of each transcript a frame carries. */
function transcripts(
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
function bothTranscriptsFrame(): ProjectedChatSubscribeServerFrame {
  const frame = snapshotFrame(mixedRow());
  if (frame.kind !== "snapshot") throw new Error("wrong frame");
  const snapshot = frame.snapshot as { chat: Record<string, unknown> };
  return {
    ...frame,
    snapshot: {
      ...snapshot,
      chat: { ...snapshot.chat, messages: [mixedRow()] },
    },
  };
}

describe("chat.subscribe sandbox-created stamp negotiation", () => {
  it("drops the host's card for 1.49 from snapshot chat, tail and range, keeping other calls without the key", () => {
    const oldVersion = { major: 1, minor: 49 } as const;
    const snapshot = projectChatServerFrameForVersion(
      bothTranscriptsFrame(),
      oldVersion,
    );
    const range = projectChatServerFrameForVersion(
      rangeFrame(mixedRow()),
      oldVersion,
    );

    const projected = [...transcripts(snapshot), ...transcripts(range)];
    expect(projected).toHaveLength(3);
    for (const blocks of projected) {
      expect(blocks.map((block) => block.blockId)).toEqual(["ordinary"]);
      expect(blocks[0]).not.toHaveProperty("sandbox");
    }
    expect(chatSubscribeV149.serverFrameSchema.safeParse(range).success).toBe(
      true,
    );
  });

  it("strips the key from a live event that reaches the 1.49 projection", () => {
    const projected = projectChatServerFrameForVersion(blockDeltaFrame(), {
      major: 1,
      minor: 49,
    });
    if (projected.kind !== "blockDelta") throw new Error("wrong frame");
    expect(projected.event).not.toHaveProperty("sandbox");
  });

  it("preserves the card and the stamp for 1.50 on blockDelta, snapshot and range", () => {
    const frames = chatSubscribeV150.serverFrameSchema;
    const newVersion = { major: 1, minor: 50 } as const;
    const delta = frames.parse(
      projectChatServerFrameForVersion(blockDeltaFrame(), newVersion),
    );
    if (delta.kind !== "blockDelta") throw new Error("wrong frame");
    expect(delta.event).toMatchObject({ sandbox: SANDBOX });

    for (const source of [snapshotFrame(mixedRow()), rangeFrame(mixedRow())]) {
      const parsed = frames.parse(
        projectChatServerFrameForVersion(source, newVersion),
      );
      const [blocks] = transcripts(parsed);
      expect(blocks).toMatchObject([
        { blockId: "card", sandbox: SANDBOX },
        { blockId: "ordinary", sandbox: null },
      ]);
    }
  });
});
