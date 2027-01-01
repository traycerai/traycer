import { describe, expect, it } from "vitest";
import {
  buildConnectionManifest,
  checkCompatibility,
  getRecordSchema,
  selectConnectionManifestForPeer,
  SERVES_EVERY_INSTALLED_MAJOR,
} from "@traycer/protocol/framework/index";
import {
  buildStreamManifest,
  checkStreamMethodCompatibility,
} from "@traycer/protocol/framework/stream-compat";
import {
  chatSubscribeV147,
  chatSubscribeV148,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  projectChatServerFrameForVersion,
  type ProjectedChatSubscribeServerFrame,
} from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import { accumulateEvent } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import { runtimeEventSchema } from "@traycer/protocol/host/agent/gui/agent-runtime";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import {
  sandboxSetupRecordTaskStartedV10,
  sandboxSetupSubscribeV10,
  sandboxSetupSubscribeV11,
} from "../sandbox-setup";
import {
  contentBlockSchema,
  toolCallBlockSchema,
  toolCallBlockSchemaPreSandboxSetupProposal,
  toolCallSandboxSetupProposalStampSchema,
} from "@traycer/protocol/persistence/epic/content-blocks";
import { chatSchema } from "@traycer/protocol/persistence/epic/chat";
import { messageSchema } from "@traycer/protocol/persistence/epic/messages";
import { persistenceRecordRegistry } from "@traycer/protocol/persistence/registry";
import { z } from "zod";
import {
  desktop154SandboxSetupCatalog,
  sandboxSetupBaseVersionId,
  sandboxSetupChatId,
  sandboxSetupEnvironmentId,
  sandboxSetupOfferCards,
  sandboxSetupPreviousEpicId,
  sandboxSetupProposalStamp,
  sandboxSetupProposeToolCallCompleted,
  sandboxSetupProposeToolCallStarted,
  sandboxSetupRecordTaskStartedRequest,
  sandboxSetupRepository,
  sandboxSetupTaskFrames,
  sandboxSetupTaskSubscribeOpen,
  sandboxSetupSetupEpicId,
  sandboxSetupVersionId,
} from "./__fixtures__/sandbox-setup";

const CHAT_V147 = { major: 1, minor: 47 } as const;
const CHAT_V148 = { major: 1, minor: 48 } as const;

function accumulatedProposalCall() {
  const startedEvent = runtimeEventSchema.parse(
    sandboxSetupProposeToolCallStarted,
  );
  const completedEvent = runtimeEventSchema.parse(
    sandboxSetupProposeToolCallCompleted,
  );
  if (
    startedEvent.type !== "tool_call.started" ||
    completedEvent.type !== "tool_call.completed"
  ) {
    throw new Error("expected Propose lifecycle events");
  }
  const startedBlocks = accumulateEvent([], startedEvent);
  const completedBlocks = accumulateEvent(startedBlocks, completedEvent);
  const call = completedBlocks.find((block) => block.type === "tool_call");
  if (call?.type !== "tool_call") {
    throw new Error("expected the Propose tool call");
  }
  return { startedEvent, startedBlocks, call };
}

describe("sandbox setup task subscription", () => {
  it("parses task-only opens, unavailable state, and offer cards", () => {
    expect(
      sandboxSetupSubscribeV11.openRequestSchema.parse(
        sandboxSetupTaskSubscribeOpen,
      ),
    ).toEqual(sandboxSetupTaskSubscribeOpen);
    expect(
      sandboxSetupSubscribeV11.openRequestSchema.safeParse({
        kind: "setup",
        epicId: "epic-1",
        chatId: "setup-chat-1",
      }).success,
    ).toBe(false);

    expect(
      sandboxSetupSubscribeV11.serverFrameSchema.parse(
        sandboxSetupTaskFrames.unavailable,
      ),
    ).toEqual(sandboxSetupTaskFrames.unavailable);
    expect(
      sandboxSetupSubscribeV11.serverFrameSchema.parse(
        sandboxSetupTaskFrames.offer,
      ),
    ).toEqual(sandboxSetupTaskFrames.offer);
    expect(
      sandboxSetupSubscribeV11.serverFrameSchema.parse(
        sandboxSetupTaskFrames.linkedOffer,
      ),
    ).toEqual(sandboxSetupTaskFrames.linkedOffer);
  });

  it("accepts task links on a repository offer without an origin chat", () => {
    const linked = sandboxSetupOfferCards.linked;
    const maximumLinks = {
      ...linked,
      setupEpicIds: Array.from({ length: 8 }, (_, index) => `setup-${index}`),
    };

    expect(linked.setupEpicIds).toEqual([
      sandboxSetupPreviousEpicId,
      sandboxSetupSetupEpicId,
    ]);
    expect(
      sandboxSetupSubscribeV11.serverFrameSchema.safeParse({
        kind: "task",
        hasBinaryPayload: false,
        state: { cards: [maximumLinks] },
      }).success,
    ).toBe(true);

    const invalidLinks = [
      { ...linked, originChatId: "" },
      { ...linked, setupEpicIds: [] },
      { ...linked, setupEpicIds: [sandboxSetupPreviousEpicId, ""] },
      {
        ...linked,
        setupEpicIds: [sandboxSetupSetupEpicId, sandboxSetupSetupEpicId],
      },
      {
        ...linked,
        setupEpicIds: Array.from({ length: 9 }, (_, index) => `setup-${index}`),
      },
    ];

    for (const card of invalidLinks) {
      expect(
        sandboxSetupSubscribeV11.serverFrameSchema.safeParse({
          kind: "task",
          hasBinaryPayload: false,
          state: { cards: [card] },
        }).success,
      ).toBe(false);
    }
  });

  it("parses a review card without projecting author or chat identity", () => {
    expect(
      sandboxSetupSubscribeV11.serverFrameSchema.parse(
        sandboxSetupTaskFrames.reviewInput,
      ),
    ).toEqual(sandboxSetupTaskFrames.review);
  });

  it("keeps the origin and the task links optional", () => {
    const linked = sandboxSetupOfferCards.linked;
    const originOnly = sandboxSetupOfferCards.originOnly;
    const unlinked = sandboxSetupOfferCards.unlinked;

    expect(
      sandboxSetupSubscribeV11.serverFrameSchema.parse({
        kind: "task",
        hasBinaryPayload: false,
        state: { cards: [linked] },
      }),
    ).toEqual({
      kind: "task",
      hasBinaryPayload: false,
      state: { cards: [linked], selected: null },
    });
    expect(
      sandboxSetupSubscribeV11.serverFrameSchema.parse({
        kind: "task",
        hasBinaryPayload: false,
        state: { cards: [unlinked] },
      }),
    ).toEqual({
      kind: "task",
      hasBinaryPayload: false,
      state: { cards: [unlinked], selected: null },
    });
    expect(
      sandboxSetupSubscribeV11.serverFrameSchema.parse({
        kind: "task",
        hasBinaryPayload: false,
        state: { cards: [originOnly] },
      }),
    ).toEqual({
      kind: "task",
      hasBinaryPayload: false,
      state: { cards: [originOnly], selected: null },
    });
  });

  it("keeps a filled selected version on 1.1", () => {
    const frame = {
      kind: "task",
      hasBinaryPayload: false,
      state: {
        cards: [],
        selected: {
          versionId: sandboxSetupVersionId,
          switchedAt: 1_700_000_000_000,
          changes: [
            { tool: "node", previous: "20.0.0", current: "22.0.0" },
            { tool: "go", previous: null, current: "1.26.0" },
            { tool: "bun", previous: "1.4.0", current: null },
          ],
        },
      },
    };
    expect(
      sandboxSetupSubscribeV11.serverFrameSchema.parse(frame),
    ).toStrictEqual(frame);
  });

  it("drops the switches a 1.0 frame carries on 1.1, keeping its cards", () => {
    expect(
      sandboxSetupSubscribeV11.serverFrameSchema.parse({
        kind: "task",
        hasBinaryPayload: false,
        state: {
          cards: [sandboxSetupOfferCards.linked],
          toolSwitches: [
            {
              switchId: "switch-1",
              createdAt: 1_700_000_000_000,
              changes: [
                { tool: "node", previous: "20.0.0", current: "22.0.0" },
              ],
            },
          ],
        },
      }),
    ).toStrictEqual(sandboxSetupTaskFrames.linkedOffer);
  });

  it("still requires the switch list on 1.0", () => {
    expect(
      sandboxSetupSubscribeV10.serverFrameSchema.safeParse(
        sandboxSetupTaskFrames.offer,
      ).success,
    ).toBe(false);
    expect(
      sandboxSetupSubscribeV10.serverFrameSchema.safeParse({
        ...sandboxSetupTaskFrames.offer,
        state: { ...sandboxSetupTaskFrames.offer.state, toolSwitches: [] },
      }).success,
    ).toBe(true);
  });
});

describe("recording a started sandbox setup task", () => {
  it("parses the exact request and strict success response", () => {
    expect(
      sandboxSetupRecordTaskStartedV10.requestSchema.parse(
        sandboxSetupRecordTaskStartedRequest,
      ),
    ).toEqual(sandboxSetupRecordTaskStartedRequest);
    expect(
      sandboxSetupRecordTaskStartedV10.requestSchema.safeParse({
        ...sandboxSetupRecordTaskStartedRequest,
        chatId: "unexpected-chat-field",
      }).success,
    ).toBe(false);
    expect(
      sandboxSetupRecordTaskStartedV10.requestSchema.safeParse({
        ...sandboxSetupRecordTaskStartedRequest,
        repository: { ...sandboxSetupRepository, branch: "main" },
      }).success,
    ).toBe(false);

    expect(
      sandboxSetupRecordTaskStartedV10.responseSchema.parse({ ok: true }),
    ).toEqual({ ok: true });
    expect(
      sandboxSetupRecordTaskStartedV10.responseSchema.safeParse({
        ok: true,
        setupEpicId: "unexpected-response-field",
      }).success,
    ).toBe(false);
  });
});

describe("sandbox setup proposal persistence stamp", () => {
  it("persists the proposal's ordered repository names without checkout paths", () => {
    const { startedEvent, startedBlocks, call } = accumulatedProposalCall();
    const startedCall = startedBlocks.find(
      (block) => block.type === "tool_call",
    );
    if (startedCall?.type !== "tool_call") {
      throw new Error("expected the started Propose tool call");
    }
    const stamp = toolCallSandboxSetupProposalStampSchema.parse(
      sandboxSetupProposalStamp,
    );
    const expectedProposalRepositories = [
      {
        owner: "traycerai",
        repo: "traycer",
        path: "/workspace/traycer",
      },
      {
        owner: "traycerai",
        repo: "traycer-website",
        path: "/workspace/traycer-website",
      },
    ];
    const expectedProposeInput = {
      scriptPath: ".sandbox/setup.sh",
      proposalRepositories: expectedProposalRepositories,
      baseVersionId: sandboxSetupBaseVersionId,
      turnOnCount: 4,
    };
    expect(startedEvent.input).toEqual(expectedProposeInput);
    const detail = startedCall.inputDetail;
    if (detail?.kind !== "fields") {
      throw new Error("expected the ordinary Propose input fields");
    }
    expect(detail.entries.map(({ key }) => key)).toEqual([
      "scriptPath",
      "baseVersionId",
      "turnOnCount",
    ]);
    expect(call.inputDetail).toEqual(detail);
    expect(stamp).toEqual({
      versionId: sandboxSetupVersionId,
      environmentId: sandboxSetupEnvironmentId,
      repositories: [
        { owner: "traycerai", repo: "traycer" },
        { owner: "traycerai", repo: "traycer-website" },
      ],
    });
    expect(call.sandboxSetupProposal).toEqual(stamp);
    expect(
      toolCallSandboxSetupProposalStampSchema.safeParse({
        ...stamp,
        script: "must-not-be-carried-on-the-stamp",
      }).success,
    ).toBe(false);
    expect(
      toolCallSandboxSetupProposalStampSchema.safeParse({
        ...stamp,
        environmentId: "",
      }).success,
    ).toBe(false);
    expect(
      toolCallSandboxSetupProposalStampSchema.safeParse({
        ...stamp,
        versionId: "not-a-uuid",
      }).success,
    ).toBe(false);
    for (const repositories of [
      undefined,
      [],
      expectedProposalRepositories,
      [
        { owner: "traycerai", repo: "traycer" },
        { owner: "TraycerAI", repo: "Traycer" },
      ],
    ]) {
      expect(
        contentBlockSchema.safeParse({
          ...call,
          sandboxSetupProposal: { ...stamp, repositories },
        }).success,
      ).toBe(false);
    }

    const persistedBlock = contentBlockSchema.parse(call);
    const priorReaderBlock =
      toolCallBlockSchemaPreSandboxSetupProposal.parse(persistedBlock);
    expect(priorReaderBlock.inputDetail).toEqual(detail);
    expect(priorReaderBlock).not.toHaveProperty("sandboxSetupProposal");
    const currentReaderBlock = toolCallBlockSchema.parse(priorReaderBlock);
    expect(currentReaderBlock.inputDetail).toEqual(detail);

    const persistedMessage = messageSchema.parse({
      role: "assistant",
      messageId: "assistant-propose-message-1",
      sender: {
        type: "agent",
        harnessId: "claude",
        agentId: "agent-1",
        displayName: "Coder",
        reply: { expectsReply: false },
        inReplyTo: null,
      },
      blocks: [persistedBlock],
      startedAt: 1_700_000_000_000,
      timestamp: 1_700_000_000_001,
      turnId: "turn-propose-1",
      usage: null,
      reasoningEffort: null,
      serviceTier: null,
      envCredentialVar: null,
      imageResolutions: [],
    });
    const persistedChat = chatSchema.parse({
      parentId: null,
      id: "chat-source-1",
      userId: "user-1",
      hostId: "host-1",
      title: "Sandbox setup",
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_001,
      isTitleEditedByUser: false,
      messages: [persistedMessage],
    });
    const serializedChat = JSON.stringify(persistedChat);
    if (serializedChat === undefined) {
      throw new Error("expected the chat record to serialize");
    }
    const decodedChat: unknown = JSON.parse(serializedChat);
    const reloadedChat = chatSchema.parse(decodedChat);
    const reloadedMessage = reloadedChat.messages[0];
    if (reloadedMessage?.role !== "assistant") {
      throw new Error("expected the reloaded assistant message");
    }
    const reloadedCall = reloadedMessage.blocks.find(
      (block) => block.type === "tool_call",
    );
    if (reloadedCall?.type !== "tool_call") {
      throw new Error("expected the reloaded Propose tool call");
    }

    expect(reloadedCall.inputDetail).toEqual(detail);
    expect(reloadedCall.sandboxSetupProposal).toEqual(stamp);

    const frozenEpicSchema = getRecordSchema(
      persistenceRecordRegistry,
      "epic",
      "latest",
    );
    const frozenEpic = frozenEpicSchema.parse({
      id: "epic-source-1",
      title: "Sandbox setup",
      isTitleEditedByUser: false,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_001,
      chats: { [persistedChat.id]: persistedChat },
      artifacts: {},
      deletedArtifacts: {},
    });
    const frozenMessage = frozenEpic.chats[persistedChat.id]?.messages[0];
    if (frozenMessage?.role !== "assistant") {
      throw new Error("expected the registered epic's assistant message");
    }
    const frozenCall = frozenMessage.blocks.find(
      (block) => block.type === "tool_call",
    );
    if (frozenCall?.type !== "tool_call") {
      throw new Error("expected the registered epic's Propose tool call");
    }
    expect(frozenCall).not.toHaveProperty("sandboxSetupProposal");
  });
});

describe("chat.subscribe@1.48 sandbox setup projection", () => {
  function stampedToolCall(): unknown {
    return accumulatedProposalCall().call;
  }

  function assistantRow(): Record<string, unknown> {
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
      blocks: [stampedToolCall()],
      startedAt: 1,
      timestamp: 2,
      turnId: "turn-1",
      usage: null,
      reasoningEffort: null,
      serviceTier: null,
      envCredentialVar: null,
      imageResolutions: [],
    };
  }

  function snapshotFrame(): Record<string, unknown> {
    return {
      kind: "snapshot",
      hasBinaryPayload: false,
      epicId: "epic-1",
      chatId: sandboxSetupChatId,
      snapshot: {
        chat: {
          parentId: null,
          id: sandboxSetupChatId,
          userId: "user-1",
          hostId: "host-1",
          title: "Chat",
          createdAt: 1,
          updatedAt: 1,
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
          messages: [assistantRow()],
          events: [],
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

  function rangeFrame(): Record<string, unknown> {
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
        messages: [assistantRow()],
        events: [],
        reachedStart: true,
        reachedEnd: true,
      },
    };
  }

  function projectedFrame(frame: unknown): ProjectedChatSubscribeServerFrame {
    return z
      .object({
        kind: z.string(),
        hasBinaryPayload: z.literal(false),
      })
      .passthrough()
      .parse(frame);
  }

  function messagesFromFrame(frame: unknown): unknown[] {
    return z
      .object({
        range: z.object({ messages: z.array(z.unknown()) }).passthrough(),
      })
      .passthrough()
      .parse(frame).range.messages;
  }

  function hasProposalStamp(message: unknown): boolean {
    const blocks = z
      .object({ blocks: z.array(z.unknown()) })
      .passthrough()
      .parse(message).blocks;
    const block = z.record(z.string(), z.unknown()).parse(blocks[0]);
    return Object.hasOwn(block, "sandboxSetupProposal");
  }

  function withoutIncompatibleProposalBlock(message: unknown): unknown {
    const row = z
      .object({ blocks: z.array(z.unknown()) })
      .passthrough()
      .parse(message);
    return { ...row, blocks: [] };
  }

  it("keeps the original rows for a reader that can open Mac proposals", () => {
    const { call } = accumulatedProposalCall();
    const mac = { ...call, blockId: "traycer_propose_setup:macos:one" };
    const rows = { messages: [{ role: "assistant", blocks: [call, mac] }] };
    const older = { major: 1, minor: 84 };
    const latest = { major: 1, minor: 85 };
    const before = { messages: [{ role: "assistant", blocks: [call] }] };
    for (const [frame, expected] of [
      [{ kind: "range", range: rows }, { range: before }],
      [{ kind: "openingTranscript", tail: rows }, { tail: before }],
      [
        {
          kind: "snapshot",
          snapshot: { tail: rows, chat: rows, openingRows: [rows] },
        },
        { snapshot: { tail: before, chat: before, openingRows: [before] } },
      ],
    ] as const) {
      const original = projectedFrame({ ...frame, hasBinaryPayload: false });
      expect(projectChatServerFrameForVersion(original, older)).toMatchObject(
        expected,
      );
      expect(projectChatServerFrameForVersion(original, latest)).toMatchObject(
        frame,
      );
      expect(rows.messages[0]?.blocks).toEqual([call, mac]);
    }
  });

  it("keeps the proposal stamp on 1.48 and drops the stamped block on 1.47", () => {
    const liveSnapshot = projectedFrame(
      chatSubscribeV148.serverFrameSchema.parse(snapshotFrame()),
    );
    const liveRange = projectedFrame(
      chatSubscribeV148.serverFrameSchema.parse(rangeFrame()),
    );
    const projectedSnapshot = projectChatServerFrameForVersion(
      liveSnapshot,
      CHAT_V147,
    );
    const projectedRange = projectChatServerFrameForVersion(
      liveRange,
      CHAT_V147,
    );
    const currentSnapshot = projectChatServerFrameForVersion(
      liveSnapshot,
      CHAT_V148,
    );
    const currentRange = projectChatServerFrameForVersion(liveRange, CHAT_V148);

    expect(currentSnapshot).toBe(liveSnapshot);
    expect(currentRange).toBe(liveRange);

    const liveSnapshotMessages = z
      .object({
        snapshot: z
          .object({
            tail: z.object({ messages: z.array(z.unknown()) }).passthrough(),
          })
          .passthrough(),
      })
      .passthrough()
      .parse(currentSnapshot).snapshot.tail.messages;
    expect(hasProposalStamp(liveSnapshotMessages[0])).toBe(true);
    const liveRangeMessages = messagesFromFrame(currentRange);
    expect(hasProposalStamp(liveRangeMessages[0])).toBe(true);
    expect(liveSnapshotMessages[0]).toMatchObject({
      blocks: [
        expect.objectContaining({ type: "tool_call", toolName: "Propose" }),
      ],
    });
    expect(liveRangeMessages[0]).toMatchObject({
      blocks: [
        expect.objectContaining({ type: "tool_call", toolName: "Propose" }),
      ],
    });

    const projectedSnapshotMessages = z
      .object({
        snapshot: z
          .object({
            tail: z.object({ messages: z.array(z.unknown()) }).passthrough(),
          })
          .passthrough(),
      })
      .passthrough()
      .parse(projectedSnapshot).snapshot.tail.messages;
    const projectedRangeMessages = messagesFromFrame(projectedRange);
    expect(projectedSnapshotMessages).toStrictEqual(
      liveSnapshotMessages.map(withoutIncompatibleProposalBlock),
    );
    expect(projectedRangeMessages).toStrictEqual(
      liveRangeMessages.map(withoutIncompatibleProposalBlock),
    );
    expect(
      chatSubscribeV147.serverFrameSchema.parse(projectedSnapshot),
    ).toEqual(projectedSnapshot);
    expect(chatSubscribeV147.serverFrameSchema.parse(projectedRange)).toEqual(
      projectedRange,
    );
  });

  it("parses task links beside a loaded chat tail without a transcript event", () => {
    const loadedChat =
      chatSubscribeV148.serverFrameSchema.parse(snapshotFrame());
    const taskFrame = sandboxSetupSubscribeV11.serverFrameSchema.parse(
      sandboxSetupTaskFrames.linkedOffer,
    );

    expect(loadedChat).toMatchObject({
      snapshot: { tail: { events: [] } },
    });
    expect(loadedChat).toMatchObject({
      chatId: sandboxSetupChatId,
      snapshot: { chat: { id: sandboxSetupChatId } },
    });
    expect(taskFrame).toEqual(sandboxSetupTaskFrames.linkedOffer);
    expect(taskFrame).toMatchObject({
      state: {
        cards: [
          {
            kind: "offer",
            setupEpicIds: [sandboxSetupPreviousEpicId, sandboxSetupSetupEpicId],
          },
        ],
      },
    });
  });

  it("keeps a stamped completion on 1.48 and projects it to an ordinary tool call on 1.47", () => {
    const liveFrame = chatSubscribeV148.serverFrameSchema.parse({
      kind: "blockDelta",
      hasBinaryPayload: false,
      epicId: "epic-1",
      chatId: "chat-1",
      event: {
        type: "tool_call.completed",
        blockId: "tool-call-propose-1",
        timestamp: 1_700_000_000_000,
        toolName: "Propose",
        sandboxSetupProposal: sandboxSetupProposalStamp,
      },
    });
    if (liveFrame.kind !== "blockDelta") {
      throw new Error("expected a blockDelta frame");
    }

    const currentBlocks = accumulateEvent([], liveFrame.event);
    expect(currentBlocks).toHaveLength(1);
    expect(currentBlocks[0]).toMatchObject({
      type: "tool_call",
      toolName: "Propose",
      sandboxSetupProposal: sandboxSetupProposalStamp,
    });

    const recompletionFrame = chatSubscribeV148.serverFrameSchema.parse({
      kind: "blockDelta",
      hasBinaryPayload: false,
      epicId: "epic-1",
      chatId: "chat-1",
      event: {
        type: "tool_call.completed",
        blockId: "tool-call-propose-1",
        timestamp: 1_700_000_000_001,
        toolName: "Propose",
      },
    });
    if (recompletionFrame.kind !== "blockDelta") {
      throw new Error("expected a blockDelta re-completion");
    }
    const recompletedBlocks = accumulateEvent(
      currentBlocks,
      recompletionFrame.event,
    );
    expect(recompletedBlocks[0]).toMatchObject({
      type: "tool_call",
      toolName: "Propose",
      sandboxSetupProposal: sandboxSetupProposalStamp,
    });

    // A peer that already holds the start completes that row by its blockId,
    // so the projection may drop the stamp and nothing else.
    const unstampedEvent = Object.fromEntries(
      Object.entries(structuredClone(liveFrame.event)).filter(
        ([key]) => key !== "sandboxSetupProposal",
      ),
    );
    const projected = projectChatServerFrameForVersion(liveFrame, CHAT_V147);
    expect(projected.kind).toBe("blockDelta");
    const projectedEvent = z
      .object({ event: z.record(z.string(), z.unknown()) })
      .passthrough()
      .parse(projected).event;
    expect(projectedEvent).toStrictEqual(unstampedEvent);

    const legacyFrame = chatSubscribeV147.serverFrameSchema.parse(projected);
    if (legacyFrame.kind !== "blockDelta") {
      throw new Error("expected a blockDelta frame on chat.subscribe@1.47");
    }
    const legacyBlocks = accumulateEvent([], legacyFrame.event);
    expect(legacyBlocks).toHaveLength(1);
    expect(legacyBlocks[0]).toMatchObject({
      type: "tool_call",
      toolName: "Propose",
    });
    if (legacyBlocks[0].type === "tool_call") {
      expect(legacyBlocks[0].sandboxSetupProposal).toBeUndefined();
    }
  });
});

describe("released compatibility and optional sandbox setup capability", () => {
  it("keeps Desktop 1.5.4's released unary method compatible", () => {
    const currentUnary = buildConnectionManifest(
      hostRpcRegistry,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    const oldUnaryConnection = selectConnectionManifestForPeer(
      hostRpcRegistry,
      { "terminal.list": currentUnary["terminal.list"] },
      desktop154SandboxSetupCatalog.unary,
    );

    expect(oldUnaryConnection["terminal.list"]).toMatchObject({
      major: 1,
      minor: 0,
    });
    expect(
      checkCompatibility(
        hostRpcRegistry,
        oldUnaryConnection,
        desktop154SandboxSetupCatalog.unary,
        "host",
      ),
    ).toEqual({ ok: true });
    expect(
      checkCompatibility(
        hostRpcRegistry,
        desktop154SandboxSetupCatalog.unary,
        oldUnaryConnection,
        "client",
      ),
    ).toEqual({ ok: true });
  });

  it("reports the task stream missing when a current client requests it from the released peer", () => {
    const currentStreams = buildStreamManifest(
      hostStreamRpcRegistry,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    const taskStream = {
      "sandboxSetup.subscribe": currentStreams["sandboxSetup.subscribe"],
    };

    expect(
      checkStreamMethodCompatibility(
        hostStreamRpcRegistry,
        taskStream,
        desktop154SandboxSetupCatalog.stream,
        "client",
        "sandboxSetup.subscribe",
      ),
    ).toMatchObject({
      ok: false,
      details: {
        code: "INCOMPATIBLE",
        incompatibleMethods: [
          {
            method: "sandboxSetup.subscribe",
            clientCanonical: taskStream["sandboxSetup.subscribe"],
            hostCanonical: null,
            blocking: "host-missing-method",
          },
        ],
      },
    });
  });
});
