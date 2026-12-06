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

function toolCall(): Record<string, unknown> {
  return {
    type: "tool_call",
    blockId: "block-1",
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
    sandbox: SANDBOX,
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

function firstBlock(value: unknown): Record<string, unknown> {
  const record = value as {
    snapshot?: { tail?: { messages?: Array<{ blocks?: unknown[] }> } };
    range?: { messages?: Array<{ blocks?: unknown[] }> };
  };
  const message =
    record.snapshot?.tail?.messages?.[0] ?? record.range?.messages?.[0];
  return message?.blocks?.[0] as Record<string, unknown>;
}

describe("chat.subscribe sandbox-created stamp negotiation", () => {
  it("projects the new stamp away for 1.49 on blockDelta, snapshot and range", () => {
    const frames = chatSubscribeV149.serverFrameSchema;
    const oldVersion = { major: 1, minor: 49 } as const;
    const projectedDelta = projectChatServerFrameForVersion(
      blockDeltaFrame(),
      oldVersion,
    );
    if (projectedDelta.kind !== "blockDelta") throw new Error("wrong frame");
    expect(projectedDelta.event).not.toHaveProperty("sandbox");
    const delta = frames.parse(projectedDelta);
    if (delta.kind !== "blockDelta") throw new Error("wrong frame");
    expect(delta.event).not.toHaveProperty("sandbox");

    for (const source of [
      snapshotFrame(assistantRow([toolCall()])),
      rangeFrame(assistantRow([toolCall()])),
    ]) {
      const projected = projectChatServerFrameForVersion(source, oldVersion);
      expect(firstBlock(projected)).not.toHaveProperty("sandbox");
      expect(firstBlock(projected)).toMatchObject({
        toolName: "traycer_sandbox_create",
      });
      expect(firstBlock(frames.parse(projected))).not.toHaveProperty("sandbox");
    }
  });

  it("preserves the stamp for 1.50 on blockDelta, snapshot and range", () => {
    const frames = chatSubscribeV150.serverFrameSchema;
    const newVersion = { major: 1, minor: 50 } as const;
    const delta = frames.parse(
      projectChatServerFrameForVersion(blockDeltaFrame(), newVersion),
    );
    if (delta.kind !== "blockDelta") throw new Error("wrong frame");
    expect(delta.event).toMatchObject({ sandbox: SANDBOX });

    for (const frame of [
      frames.parse(
        projectChatServerFrameForVersion(
          snapshotFrame(assistantRow([toolCall()])),
          newVersion,
        ),
      ),
      frames.parse(
        projectChatServerFrameForVersion(
          rangeFrame(assistantRow([toolCall()])),
          newVersion,
        ),
      ),
    ]) {
      expect(firstBlock(frame)).toMatchObject({ sandbox: SANDBOX });
    }
  });
});
