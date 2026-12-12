import { describe, expect, it } from "vitest";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { accumulateEvent } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import { runtimeEventSchema } from "@traycer/protocol/host/agent/gui/agent-runtime";
import {
  chatSubscribeV155,
  chatSubscribeV156,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  projectChatServerFrameForVersion,
  type ProjectedChatSubscribeServerFrame,
} from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import type { ChatEvent } from "@traycer/protocol/persistence/epic/chat-events";
import type { ConnectorProposalStamp } from "@traycer/protocol/persistence/epic/connector-proposal";
import type { ToolCallPersonReaction } from "@traycer/protocol/persistence/epic/content-blocks";
import { z } from "zod";

const PROPOSAL: ConnectorProposalStamp = {
  catalogueId: "github",
  reason: "Find and summarize relevant GitHub issues.",
  dismissed: false,
};
const DISMISSED_PROPOSAL: ConnectorProposalStamp = {
  ...PROPOSAL,
  dismissed: true,
};
const REACTION: ToolCallPersonReaction = {
  messageId: "person-message-1",
  emoji: "\u{1F44D}",
};
const EXTERNAL_REPLY = { sendId: "send-1", status: "posted" } as const;
const REQUEST = {
  requestId: "request-1",
  input: null,
  secret: null,
  settlement: null,
};
const REQUEST_OPENED: ChatEvent = {
  eventId: "request-opened-1",
  type: "request.opened",
  timestamp: 6,
  clientActionId: null,
  actor: null,
  message: null,
  turnId: "turn-1",
  messageId: null,
  queueItemId: null,
  approvalId: null,
  blockId: "request-call-1",
  severity: "info",
  metadata: { requestId: REQUEST.requestId },
};

const recordSchema = z.record(z.string(), z.unknown());
const arraySchema = z.array(z.unknown());

function asRecord(value: unknown, label: string): Record<string, unknown> {
  const parsed = recordSchema.safeParse(value);
  if (!parsed.success) throw new Error(`expected object for ${label}`);
  return parsed.data;
}

function asArray(value: unknown, label: string): ReadonlyArray<unknown> {
  const parsed = arraySchema.safeParse(value);
  if (!parsed.success) throw new Error(`expected array for ${label}`);
  return parsed.data;
}

function toolCallBase(
  blockId: string,
  toolName: string,
): Record<string, unknown> {
  return {
    type: "tool_call",
    blockId,
    status: "completed",
    timestamp: 5,
    toolName,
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
  };
}

function proposalToolCall(): Record<string, unknown> {
  return {
    ...toolCallBase("proposal-call-1", "traycer_propose_connector"),
    connectorProposal: PROPOSAL,
  };
}

function otherToolCall(
  blockId: string,
  toolName: string,
  fields: Record<string, unknown>,
): Record<string, unknown> {
  return {
    ...toolCallBase(blockId, toolName),
    ...fields,
  };
}

function assistantRow(): Record<string, unknown> {
  return {
    role: "assistant",
    messageId: "assistant-proposal-1",
    sender: {
      type: "agent",
      harnessId: "codex",
      agentId: "agent-1",
      displayName: "Coder",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      proposalToolCall(),
      otherToolCall("reaction-call-1", "traycer_react", {
        personReaction: REACTION,
      }),
      otherToolCall("external-reply-call-1", "traycer_send_message", {
        externalReply: EXTERNAL_REPLY,
      }),
      otherToolCall("request-call-1", "ask_user", { request: REQUEST }),
    ],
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

function liveProposalFrame(): ProjectedChatSubscribeServerFrame {
  return {
    kind: "blockDelta",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: "chat-1",
    event: {
      type: "tool_call.completed",
      blockId: "proposal-call-1",
      timestamp: 5,
      toolName: "traycer_propose_connector",
      agentMessageSend: null,
      imageResults: [],
      connectorProposal: PROPOSAL,
    },
  };
}

function transcriptFrame(
  kind: "snapshot" | "range",
): ProjectedChatSubscribeServerFrame {
  const row = assistantRow();
  if (kind === "range") {
    return {
      kind,
      hasBinaryPayload: false,
      epicId: "epic-1",
      chatId: "chat-1",
      range: {
        requestId: "range-1",
        epoch: 0,
        fromOrdinal: 0,
        rowIds: ["assistant-proposal-1"],
        messages: [row],
        events: [REQUEST_OPENED],
        rowContext: {},
        reachedStart: true,
        reachedEnd: true,
      },
    };
  }
  return {
    kind,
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
        createdAt: 1,
        updatedAt: 6,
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
      tail: {
        fromOrdinal: 0,
        messages: [row],
        events: [REQUEST_OPENED],
      },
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

function blocksAndEvents(frame: unknown): {
  readonly blocks: ReadonlyArray<unknown>;
  readonly events: ReadonlyArray<unknown>;
} {
  const record = asRecord(frame, "frame");
  if (record.kind === "blockDelta") return { blocks: [], events: [] };
  const transcript =
    record.kind === "snapshot"
      ? asRecord(asRecord(record.snapshot, "snapshot").tail, "tail")
      : asRecord(record.range, "range");
  const [row] = asArray(transcript.messages, "messages");
  return {
    blocks: asArray(asRecord(row, "assistant row").blocks, "blocks"),
    events: asArray(transcript.events, "events"),
  };
}

describe("chat.subscribe@1.56 connector proposal compatibility", () => {
  it("registers the 1.56 contract above frozen 1.55", () => {
    const line = hostStreamRpcRegistry["chat.subscribe"][1];
    expect(line.latestMinor).toBe(56);
    expect(line.versions[56].contract).toBe(chatSubscribeV156);
    expect(line.versions[55].contract).toBe(chatSubscribeV155);
    expect(chatSubscribeV156.schemaVersion).toEqual({ major: 1, minor: 56 });
  });

  it("parses the live completion and transcript copies on 1.56", () => {
    const frames = [
      liveProposalFrame(),
      transcriptFrame("snapshot"),
      transcriptFrame("range"),
    ];

    for (const frame of frames) {
      const parsed = chatSubscribeV156.serverFrameSchema.parse(frame);
      if (frame.kind === "blockDelta") {
        expect(
          asRecord(asRecord(parsed, "live frame").event, "event")
            .connectorProposal,
        ).toEqual(PROPOSAL);
        continue;
      }
      const [block] = blocksAndEvents(parsed).blocks;
      expect(asRecord(block, "proposal block").connectorProposal).toEqual(
        PROPOSAL,
      );
    }
  });

  it.each([
    ["live completion", liveProposalFrame()],
    ["snapshot tail", transcriptFrame("snapshot")],
    ["range row", transcriptFrame("range")],
  ] as const)(
    "strips only the proposal for 1.55 from a %s",
    (_label, frame) => {
      const projected = projectChatServerFrameForVersion(frame, {
        major: 1,
        minor: 55,
      });
      const parsed = chatSubscribeV155.serverFrameSchema.parse(projected);

      if (frame.kind === "blockDelta") {
        const event = asRecord(
          asRecord(parsed, "legacy live frame").event,
          "event",
        );
        expect(Object.hasOwn(event, "connectorProposal")).toBe(false);
        expect(event.toolName).toBe("traycer_propose_connector");
        return;
      }

      const { blocks, events } = blocksAndEvents(parsed);
      const parsedBlocks = blocks.map((block) =>
        asRecord(block, "legacy block"),
      );
      const proposalBlock = parsedBlocks.find(
        (block) => block.blockId === "proposal-call-1",
      );
      const reactionBlock = parsedBlocks.find(
        (block) => block.blockId === "reaction-call-1",
      );
      const externalReplyBlock = parsedBlocks.find(
        (block) => block.blockId === "external-reply-call-1",
      );
      const requestBlock = parsedBlocks.find(
        (block) => block.blockId === "request-call-1",
      );
      if (
        proposalBlock === undefined ||
        reactionBlock === undefined ||
        externalReplyBlock === undefined ||
        requestBlock === undefined
      ) {
        throw new Error("expected every transcript tool call");
      }
      expect(Object.hasOwn(proposalBlock, "connectorProposal")).toBe(false);
      expect(reactionBlock.personReaction).toEqual(REACTION);
      expect(requestBlock.request).toEqual(REQUEST);
      expect(externalReplyBlock.externalReply).toEqual(EXTERNAL_REPLY);
      expect(events).toEqual([REQUEST_OPENED]);
    },
  );

  it("updates a completed tool call's stamp and retains it when a later event omits it", () => {
    const completed = runtimeEventSchema.parse({
      type: "tool_call.completed",
      blockId: "proposal-call-1",
      timestamp: 5,
      toolName: "traycer_propose_connector",
      agentMessageSend: null,
      imageResults: [],
      connectorProposal: PROPOSAL,
    });
    const initial = accumulateEvent([], completed);
    const first = initial.find((block) => block.type === "tool_call");
    if (first?.type !== "tool_call") {
      throw new Error("expected an accumulated connector proposal call");
    }
    expect(first.connectorProposal).toEqual(PROPOSAL);

    const dismissed = runtimeEventSchema.parse({
      type: "tool_call.completed",
      blockId: "proposal-call-1",
      timestamp: 6,
      toolName: "traycer_propose_connector",
      agentMessageSend: null,
      imageResults: [],
      connectorProposal: DISMISSED_PROPOSAL,
    });
    const updated = accumulateEvent([first], dismissed).find(
      (block) => block.type === "tool_call",
    );
    if (updated?.type !== "tool_call") {
      throw new Error("expected the completed call to update");
    }
    expect(updated.connectorProposal).toEqual(DISMISSED_PROPOSAL);

    const restampWithoutProposal = runtimeEventSchema.parse({
      type: "tool_call.completed",
      blockId: "proposal-call-1",
      timestamp: 7,
      toolName: "traycer_propose_connector",
      agentMessageSend: null,
      imageResults: [],
    });
    const retained = accumulateEvent([updated], restampWithoutProposal).find(
      (block) => block.type === "tool_call",
    );
    if (retained?.type !== "tool_call") {
      throw new Error("expected the tool call to remain accumulated");
    }
    expect(retained.connectorProposal).toEqual(DISMISSED_PROPOSAL);
  });
});
