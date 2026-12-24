import { describe, expect, it } from "vitest";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { accumulateEvent } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import { runtimeEventSchema } from "@traycer/protocol/host/agent/gui/agent-runtime";
import {
  chatSubscribeV155,
  chatSubscribeV156,
  chatSubscribeV157,
  chatSubscribeV158,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  CHAT_SUBSCRIBE_CONNECTOR_PROPOSAL_MINOR,
  CHAT_SUBSCRIBE_EXTERNAL_MESSAGE_MINOR,
  CHAT_SUBSCRIBE_PERSON_REACTION_HOST_MINOR,
  CHAT_SUBSCRIBE_RETIREMENT_HOLD_MINOR,
  CHAT_SUBSCRIBE_TRIGGER_PROPOSAL_MINOR,
  projectChatServerFrameForVersion,
  type ProjectedChatSubscribeServerFrame,
} from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import { selectStreamSubscribeVersion } from "@traycer/protocol/host-transport/remote/stream-codec";
import type { ChatEvent } from "@traycer/protocol/persistence/epic/chat-events";
import type {
  ConnectorProposalStamp,
  TriggerProposalStamp,
} from "@traycer/protocol/persistence/epic/connector-proposal";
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
const TRIGGER_PROPOSAL: TriggerProposalStamp = {
  catalogueId: "sentry",
  scopeKey: "project:checkout-web",
  scopeLabel: "checkout-web",
  eventKind: "issue.created",
  filters: { levels: ["fatal"] },
  reason: "Find fatal checkout errors.",
  installSnapshot: {
    state: "connected",
    installKeys: ["sentry-install-a", "sentry-install-b"],
  },
  dismissed: false,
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

function proposalToolCall(triggerProposal: boolean): Record<string, unknown> {
  return {
    ...toolCallBase(
      "proposal-call-1",
      triggerProposal ? "traycer_propose_trigger" : "traycer_propose_connector",
    ),
    ...(triggerProposal
      ? { triggerProposal: TRIGGER_PROPOSAL }
      : { connectorProposal: PROPOSAL }),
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

function assistantRow(triggerProposal: boolean): Record<string, unknown> {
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
      proposalToolCall(triggerProposal),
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

function liveProposalFrame(
  triggerProposal: boolean,
): ProjectedChatSubscribeServerFrame {
  return {
    kind: "blockDelta",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: "chat-1",
    event: {
      type: "tool_call.completed",
      blockId: "proposal-call-1",
      timestamp: 5,
      toolName: triggerProposal
        ? "traycer_propose_trigger"
        : "traycer_propose_connector",
      agentMessageSend: null,
      imageResults: [],
      ...(triggerProposal
        ? { triggerProposal: TRIGGER_PROPOSAL }
        : { connectorProposal: PROPOSAL }),
    },
  };
}

function transcriptFrame(
  kind: "snapshot" | "range",
  triggerProposal: boolean,
): ProjectedChatSubscribeServerFrame {
  const row = assistantRow(triggerProposal);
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

describe("chat.subscribe@1.58 connector proposal compatibility", () => {
  const line = hostStreamRpcRegistry["chat.subscribe"][1];
  const hostVersion = { major: 1, minor: line.latestMinor } as const;

  it("keeps retirement hold, reactions, external messages, and proposals on distinct consecutive lines", () => {
    expect([
      CHAT_SUBSCRIBE_RETIREMENT_HOLD_MINOR,
      CHAT_SUBSCRIBE_PERSON_REACTION_HOST_MINOR,
      CHAT_SUBSCRIBE_EXTERNAL_MESSAGE_MINOR,
      CHAT_SUBSCRIBE_CONNECTOR_PROPOSAL_MINOR,
    ]).toEqual([55, 56, 57, 58]);
    expect(line.latestMinor).toBe(69);
    expect(line.versions[55].contract).toBe(chatSubscribeV155);
    expect(line.versions[56].contract).toBe(chatSubscribeV156);
    expect(line.versions[57].contract).toBe(chatSubscribeV157);
    expect(line.versions[58].contract).toBe(chatSubscribeV158);
    expect(chatSubscribeV157.schemaVersion).toEqual({ major: 1, minor: 57 });
    expect(chatSubscribeV158.schemaVersion).toEqual({ major: 1, minor: 58 });
  });

  it("parses live completion and transcript copies on 1.58", () => {
    const frames = [
      liveProposalFrame(false),
      transcriptFrame("snapshot", false),
      transcriptFrame("range", false),
    ];

    for (const frame of frames) {
      const projected = projectChatServerFrameForVersion(
        frame,
        chatSubscribeV158.schemaVersion,
      );
      const parsed = chatSubscribeV158.serverFrameSchema.parse(projected);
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

  it("drops the whole trigger proposal block below its reserved minor", () => {
    expect(CHAT_SUBSCRIBE_TRIGGER_PROPOSAL_MINOR).toBe(62);
    const frames = [
      liveProposalFrame(true),
      transcriptFrame("snapshot", true),
      transcriptFrame("range", true),
    ];

    for (const frame of frames) {
      const older = projectChatServerFrameForVersion(frame, {
        major: 1,
        minor: CHAT_SUBSCRIBE_TRIGGER_PROPOSAL_MINOR - 1,
      });
      if (frame.kind === "blockDelta") {
        const event = asRecord(asRecord(older, "older frame").event, "event");
        expect(Object.hasOwn(event, "triggerProposal")).toBe(false);
      } else {
        const blockIds = blocksAndEvents(older).blocks.map(
          (block) => asRecord(block, "block").blockId,
        );
        expect(blockIds).toEqual([
          "reaction-call-1",
          "external-reply-call-1",
          "request-call-1",
        ]);
      }

      const current = projectChatServerFrameForVersion(frame, {
        major: 1,
        minor: CHAT_SUBSCRIBE_TRIGGER_PROPOSAL_MINOR,
      });
      if (frame.kind === "blockDelta") {
        expect(
          asRecord(asRecord(current, "current frame").event, "event")
            .triggerProposal,
        ).toEqual(TRIGGER_PROPOSAL);
      } else {
        expect(
          blocksAndEvents(current).blocks.some(
            (block) => asRecord(block, "block").triggerProposal !== undefined,
          ),
        ).toBe(true);
      }
    }
  });

  it.each([
    {
      label: "1.55 retirement-hold peer",
      version: chatSubscribeV155.schemaVersion,
      contract: chatSubscribeV155,
      hasExternalReply: false,
      hasProposal: false,
    },
    {
      label: "1.56 reactions peer",
      version: chatSubscribeV156.schemaVersion,
      contract: chatSubscribeV156,
      hasExternalReply: false,
      hasProposal: false,
    },
    {
      label: "1.57 external-message peer",
      version: chatSubscribeV157.schemaVersion,
      contract: chatSubscribeV157,
      hasExternalReply: true,
      hasProposal: false,
    },
    {
      label: "1.58 proposal peer",
      version: chatSubscribeV158.schemaVersion,
      contract: chatSubscribeV158,
      hasExternalReply: true,
      hasProposal: true,
    },
  ] as const)("negotiates and projects for $label", (peer) => {
    const negotiated = selectStreamSubscribeVersion(hostVersion, peer.version);
    expect(negotiated).toEqual(peer.version);

    for (const frame of [
      liveProposalFrame(false),
      transcriptFrame("snapshot", false),
      transcriptFrame("range", false),
    ]) {
      const projected = projectChatServerFrameForVersion(frame, negotiated);
      if (frame.kind === "blockDelta") {
        const rawEvent = asRecord(
          asRecord(projected, "projected frame").event,
          "projected event",
        );
        expect(Object.hasOwn(rawEvent, "connectorProposal")).toBe(
          peer.hasProposal,
        );
        const parsed = peer.contract.serverFrameSchema.parse(projected);
        const parsedEvent = asRecord(
          asRecord(parsed, "parsed frame").event,
          "parsed event",
        );
        expect(Object.hasOwn(parsedEvent, "connectorProposal")).toBe(
          peer.hasProposal,
        );
        expect(parsedEvent.toolName).toBe("traycer_propose_connector");
        continue;
      }

      const rawBlocks = blocksAndEvents(projected).blocks.map((block) =>
        asRecord(block, "projected block"),
      );
      const rawProposal = rawBlocks.find(
        (block) => block.blockId === "proposal-call-1",
      );
      const rawExternalReply = rawBlocks.find(
        (block) => block.blockId === "external-reply-call-1",
      );
      if (rawProposal === undefined || rawExternalReply === undefined) {
        throw new Error("expected proposal and external-reply blocks");
      }
      expect(Object.hasOwn(rawProposal, "connectorProposal")).toBe(
        peer.hasProposal,
      );
      expect(Object.hasOwn(rawExternalReply, "externalReply")).toBe(
        peer.hasExternalReply,
      );

      const parsed = peer.contract.serverFrameSchema.parse(projected);
      const { blocks, events } = blocksAndEvents(parsed);
      const parsedBlocks = blocks.map((block) =>
        asRecord(block, "parsed block"),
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
      expect(Object.hasOwn(proposalBlock, "connectorProposal")).toBe(
        peer.hasProposal,
      );
      expect(Object.hasOwn(externalReplyBlock, "externalReply")).toBe(
        peer.hasExternalReply,
      );
      expect(reactionBlock.personReaction).toEqual(REACTION);
      expect(requestBlock.request).toEqual(REQUEST);
      expect(events).toEqual([REQUEST_OPENED]);
    }
  });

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
