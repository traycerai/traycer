import { describe, expect, it } from "vitest";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  canAskForRow,
  coldJumpOrdinal,
  hostLocatorForJumpTarget,
  isComposerPendingApproval,
  isStreamingInterviewBlock,
  landingBlockIdForJumpTarget,
  landingOfJumpTarget,
  locatedLanding,
  messageIdForBlock,
  messageIdForTranscriptTarget,
  messageJumpRowId,
  planSegmentIdForApproval,
  receiptAnchorBlockId,
  resolveApprovalJumpLanding,
  resolveRequestJumpTarget,
  scrollRequestRowToLoad,
  sentMessageAnchorId,
} from "@/components/epic-canvas/renderers/chat-tile-jump-logic";
import type {
  ChatMessage,
  MessageSegment,
  SubagentSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";
import { personSend } from "@/components/courier/__tests__/courier-person-send-fixture";
import {
  emptyTranscriptWindow,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import { chatTranscriptEventRowId } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type {
  ChatLocateRowAnswer,
  LocatedRow,
} from "@/hooks/chats/use-chat-locate-row";
import type { ChatMessageScrollRequest } from "@/components/chat/chat-messages";

/**
 * Which cross-tile jump targets this client can place, and which it must ask
 * the host about.
 *
 * The case these exist for is a `message` target naming an ASSISTANT record.
 * Its rows are turn-keyed (`assistant:<turnKey>`), so the durable id is not a
 * row id and the skeleton read misses; the rendered model carries it as
 * `persistentMessageId`, which a COLD row does not have. Both client reads
 * therefore miss on exactly the rows a jump is most likely to land on in a long
 * chat, and without a host answer the jump parks until its TTL drops it.
 */

function skeletonEntry(rowId: string, ordinal: number): RowSkeletonEntry {
  return {
    rowId,
    createdAt: 1000 + ordinal,
    role: "user",
    byteLength: 64,
    bodyDigest: `d-${rowId}`,
  };
}

function windowNaming(rowIds: readonly string[]): TranscriptWindow {
  return {
    ...emptyTranscriptWindow(),
    epoch: 1,
    rowCount: rowIds.length,
    skeleton: rowIds.map((rowId, ordinal) => skeletonEntry(rowId, ordinal)),
    skeletonComplete: true,
    skeletonStreamCoveredThrough: rowIds.length,
  };
}

function windowWithSpans(
  rowIds: readonly string[],
  spans: ReadonlyArray<{
    readonly fromOrdinal: number;
    readonly rowIds: readonly string[];
  }>,
): TranscriptWindow {
  return {
    ...windowNaming(rowIds),
    spans: spans.map(({ fromOrdinal, rowIds: spanRowIds }) => ({
      fromOrdinal,
      rowIds: spanRowIds,
      rowContext: {},
      messageIds: [],
      eventIds: [],
      contextBytes: 0,
    })),
  };
}

/** Only the two fields either resolver reads; the rest is inert scaffolding. */
function renderedRow(input: {
  readonly id: string;
  readonly persistentMessageId: string | null;
}): ChatMessage {
  return {
    id: input.id,
    role: "assistant",
    content: "",
    segments: [],
    structuredContent: null,
    attachments: [],
    settings: null,
    createdAt: 1,
    completedAt: null,
    stopped: null,
    persistentMessageId: input.persistentMessageId,
    senderLabel: null,
    assistantMeta: null,
    statusLabel: null,
    agentSenderInfo: null,
    agentMessage: null,
    runState: null,
    sessionAnchor: null,
    steerBadge: null,
  };
}

/** Only the fields either resolver reads; the rest is inert scaffolding. */
function toolSegment(input: {
  readonly id: string;
  readonly agentMessageReceipt: { readonly messageId: string } | null;
  readonly agentMessageSend?: {
    readonly receiverAgentId: string;
    readonly message: string;
  };
  readonly startedAt?: number;
}): ToolSegment {
  return {
    id: input.id,
    kind: "tool",
    toolName: "traycer_send_message",
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend:
      input.agentMessageSend === undefined
        ? null
        : {
            receiverAgentId: input.agentMessageSend.receiverAgentId,
            message: input.agentMessageSend.message,
            responseId: null,
            expectReply: false,
          },
    managedCommand: null,
    agentMessageReceipt:
      input.agentMessageReceipt === null
        ? null
        : {
            receiverAgentId: "receiver-1",
            messageId: input.agentMessageReceipt.messageId,
          },
    agentMessageDelivery: null,
    botSendReceipt: null,
    status: "completed",
    isStreaming: false,
    endState: null,
    stopped: false,
    progress: null,
    backgroundOutput: null,
    backgroundTask: null,
    startedAt: input.startedAt ?? 0,
    durationMs: null,
    parentId: null,
    imageResults: [],
    artifact: null,
    mcpApp: null,
    feedbackDraft: null,
  };
}

function subagentSegment(input: {
  readonly id: string;
  readonly children: SubagentSegment["children"];
}): SubagentSegment {
  return {
    id: input.id,
    kind: "subagent",
    name: null,
    agentType: null,
    task: null,
    progressUpdates: [],
    result: null,
    isStreaming: false,
    endState: null,
    stopped: false,
    startedAt: null,
    durationMs: null,
    spawnToolCallId: null,
    parentId: null,
    workflowMeta: null,
    toolImageResults: [],
    children: input.children,
  };
}

function messageWithSegments(
  id: string,
  segments: ReadonlyArray<MessageSegment>,
): ChatMessage {
  return {
    id,
    role: "assistant",
    content: "",
    segments,
    structuredContent: null,
    attachments: [],
    settings: null,
    createdAt: 1,
    completedAt: null,
    stopped: null,
    persistentMessageId: null,
    senderLabel: null,
    assistantMeta: null,
    statusLabel: null,
    agentSenderInfo: null,
    agentMessage: null,
    runState: null,
    sessionAnchor: null,
    steerBadge: null,
  };
}

describe("isStreamingInterviewBlock", () => {
  it("is true only for a streaming interview with that block id", () => {
    const messages = [
      messageWithSegments("m-1", [
        {
          id: "q1:interview",
          kind: "interview",
          status: "streaming",
          toolName: "AskUserQuestion",
          questions: [],
          answers: [],
          draftAnswers: [],
          outcome: null,
          settlement: null,
          error: null,
          delivery: null,
          forkedWithoutAnswer: false,
        },
      ]),
    ];

    expect(isStreamingInterviewBlock(messages, "q1:interview")).toBe(true);
    expect(isStreamingInterviewBlock(messages, "other")).toBe(false);
  });
});

describe("hostLocatorForJumpTarget: a pending-interview `block` target", () => {
  it("does not ask the host when the composer already holds that interview", () => {
    const locator = hostLocatorForJumpTarget({
      target: { kind: "block", blockId: "q1:interview" },
      transcriptWindow: windowNaming(["assistant:turn-1"]),
      messages: [],
      pendingInterviewBlockId: "q1:interview",
    });

    expect(locator).toBeNull();
  });

  it("does not ask the host when the block is a streaming interview segment", () => {
    const messages = [
      messageWithSegments("m-1", [
        {
          id: "q1:interview",
          kind: "interview",
          status: "streaming",
          toolName: "AskUserQuestion",
          questions: [],
          answers: [],
          draftAnswers: [],
          outcome: null,
          settlement: null,
          error: null,
          delivery: null,
          forkedWithoutAnswer: false,
        },
      ]),
    ];

    const locator = hostLocatorForJumpTarget({
      target: { kind: "block", blockId: "q1:interview" },
      transcriptWindow: windowNaming(["m-1"]),
      messages,
      pendingInterviewBlockId: null,
    });

    expect(locator).toBeNull();
  });

  it("asks the host for a cold non-interview block", () => {
    const locator = hostLocatorForJumpTarget({
      target: { kind: "block", blockId: "tool-1" },
      transcriptWindow: windowNaming(["assistant:turn-1"]),
      messages: [],
      pendingInterviewBlockId: "q1:interview",
    });

    expect(locator).toEqual({ kind: "block", blockId: "tool-1" });
  });
});

describe("isComposerPendingApproval", () => {
  it("matches tool approvals in the composer queue and ignores plan approvals", () => {
    const tool = {
      approvalId: "tool-1",
      toolName: "Bash",
      description: "run",
      input: null,
      requestedAt: 1,
      kind: "tool" as const,
      planId: null,
      actions: [],
      reason: null,
      reviewing: null,
    };
    const plan = {
      approvalId: "plan-1",
      toolName: "plan",
      description: "implement",
      input: null,
      requestedAt: 1,
      kind: "plan" as const,
      planId: "p1",
      actions: [],
      reason: null,
      reviewing: null,
    };
    expect(isComposerPendingApproval([tool, plan], [], "tool-1")).toBe(true);
    expect(isComposerPendingApproval([tool, plan], [], "plan-1")).toBe(false);
  });

  it("matches a pending file-edit approval", () => {
    const fileEdit = {
      approvalId: "file-1",
      toolName: "Edit",
      description: "edit",
      paths: ["a.ts"],
      operation: "edit" as const,
      input: null,
      requestedAt: 1,
    };
    expect(isComposerPendingApproval([], [fileEdit], "file-1")).toBe(true);
    expect(isComposerPendingApproval([], [fileEdit], "missing")).toBe(false);
  });
});

describe("planSegmentIdForApproval", () => {
  it("returns the plan segment id that carries the approval", () => {
    const messages = [
      messageWithSegments("m-1", [
        {
          id: "plan-block",
          kind: "plan",
          planId: "p1",
          planStatus: "awaiting_approval",
          harnessId: "claude",
          source: {
            harnessId: "claude",
            sessionId: "s1",
            turnId: "t1",
            kind: "approval-plan",
          },
          title: "Plan",
          summary: null,
          markdownPreview: "",
          fullContentRef: null,
          steps: [],
          actions: [],
          approvalId: "approval-plan",
          supersededByPlanId: null,
          isStreaming: false,
          contentIdentity: "id",
        },
      ]),
    ];
    expect(planSegmentIdForApproval(messages, "approval-plan")).toBe(
      "plan-block",
    );
    expect(planSegmentIdForApproval(messages, "other")).toBeNull();
  });
});

describe("resolveApprovalJumpLanding", () => {
  const toolApproval = {
    approvalId: "tool-1",
    toolName: "Bash",
    description: "run",
    input: null,
    requestedAt: 1,
    kind: "tool" as const,
    planId: null,
    actions: [],
    reason: null,
    reviewing: null,
  };
  const fileEdit = {
    approvalId: "file-1",
    toolName: "Edit",
    description: "edit",
    paths: ["a.ts"],
    operation: "edit" as const,
    input: null,
    requestedAt: 1,
  };

  it("lands on the composer for a visible tool or file-edit approval", () => {
    expect(
      resolveApprovalJumpLanding({
        approvalId: "tool-1",
        pendingApprovals: [toolApproval],
        pendingFileEditApprovals: [],
        messages: [],
      }),
    ).toEqual({ kind: "composer", approvalId: "tool-1" });
    expect(
      resolveApprovalJumpLanding({
        approvalId: "file-1",
        pendingApprovals: [],
        pendingFileEditApprovals: [fileEdit],
        messages: [],
      }),
    ).toEqual({ kind: "composer", approvalId: "file-1" });
  });

  it("lands on the inline plan card when the approval is not in the composer queue", () => {
    const messages = [
      messageWithSegments("m-1", [
        {
          id: "plan-block",
          kind: "plan",
          planId: "p1",
          planStatus: "awaiting_approval",
          harnessId: "claude",
          source: {
            harnessId: "claude",
            sessionId: "s1",
            turnId: "t1",
            kind: "approval-plan",
          },
          title: "Plan",
          summary: null,
          markdownPreview: "",
          fullContentRef: null,
          steps: [],
          actions: [],
          approvalId: "approval-plan",
          supersededByPlanId: null,
          isStreaming: false,
          contentIdentity: "id",
        },
      ]),
    ];
    expect(
      resolveApprovalJumpLanding({
        approvalId: "approval-plan",
        pendingApprovals: [
          {
            approvalId: "approval-plan",
            toolName: "plan",
            description: "implement",
            input: null,
            requestedAt: 1,
            kind: "plan",
            planId: "p1",
            actions: [],
            reason: null,
            reviewing: null,
          },
        ],
        pendingFileEditApprovals: [],
        messages,
      }),
    ).toEqual({ kind: "plan", blockId: "plan-block" });
  });

  it("holds when the approval is not in the composer queue and no plan card exists", () => {
    expect(
      resolveApprovalJumpLanding({
        approvalId: "missing",
        pendingApprovals: [toolApproval],
        pendingFileEditApprovals: [],
        messages: [],
      }),
    ).toEqual({ kind: "hold" });
  });
});

describe("landingBlockIdForJumpTarget: sent-message", () => {
  it("resolves the send tool's block id from receiver and verbatim text", () => {
    const messages = [
      messageWithSegments("m-1", [
        toolSegment({
          id: "send-block",
          agentMessageReceipt: null,
          agentMessageSend: {
            receiverAgentId: "receiver-1",
            message: "hello there",
          },
        }),
      ]),
    ];

    expect(
      landingBlockIdForJumpTarget(messages, {
        kind: "sent-message",
        receiverAgentId: "receiver-1",
        messageText: "hello there",
        timestamp: 0,
      }),
    ).toBe("send-block");
  });
});

describe("receiptAnchorBlockId", () => {
  it("finds a top-level tool segment whose receipt names the message", () => {
    const messages = [
      messageWithSegments("m-1", [
        toolSegment({ id: "block-1", agentMessageReceipt: null }),
        toolSegment({
          id: "block-2",
          agentMessageReceipt: { messageId: "m-received" },
        }),
      ]),
    ];

    expect(receiptAnchorBlockId(messages, "m-received")).toBe("block-2");
  });

  it("finds a receipt nested inside a subagent card's children", () => {
    const messages = [
      messageWithSegments("m-1", [
        subagentSegment({
          id: "subagent-1",
          children: [
            toolSegment({
              id: "nested-block",
              agentMessageReceipt: { messageId: "m-received" },
            }),
          ],
        }),
      ]),
    ];

    expect(receiptAnchorBlockId(messages, "m-received")).toBe("nested-block");
  });

  it("returns null when no rendered tool segment carries the receipt", () => {
    const messages = [
      messageWithSegments("m-1", [
        toolSegment({
          id: "block-1",
          agentMessageReceipt: { messageId: "some-other-message" },
        }),
      ]),
    ];

    expect(receiptAnchorBlockId(messages, "m-received")).toBeNull();
  });
});

describe("resolveRequestJumpTarget", () => {
  const target = { kind: "request", requestId: "request-1" } as const;
  const stamp = {
    requestId: "request-1",
    input: null,
    secret: null,
    settlement: null,
  };

  it("finds an answered request by the stamp on its card, nested or not", () => {
    const card = {
      ...toolSegment({ id: "card-block", agentMessageReceipt: null }),
      request: stamp,
    };
    const block = { kind: "block", blockId: "card-block" };
    expect(
      resolveRequestJumpTarget(
        [messageWithSegments("row-1", [card])],
        target,
        null,
      ),
    ).toEqual(block);
    expect(
      resolveRequestJumpTarget(
        [
          messageWithSegments("row-1", [
            subagentSegment({ id: "subagent-1", children: [card] }),
          ]),
        ],
        target,
        null,
      ),
    ).toEqual(block);
  });

  it("takes the open request's block while its row is cold", () => {
    expect(resolveRequestJumpTarget([], target, "cold-block")).toEqual({
      kind: "block",
      blockId: "cold-block",
    });
  });

  it("keeps waiting while nothing names the request's block", () => {
    expect(resolveRequestJumpTarget([], target, null)).toBe(target);
  });
});

describe("hostLocatorForJumpTarget: a `receipt` target", () => {
  it("asks the host when no rendered tool segment carries the receipt", () => {
    const locator = hostLocatorForJumpTarget({
      target: { kind: "receipt", messageId: "m-received" },
      transcriptWindow: windowNaming(["m-1"]),
      messages: [],
      pendingInterviewBlockId: null,
    });

    expect(locator).toEqual({ kind: "receipt", messageId: "m-received" });
  });

  it("does NOT ask once the send block carrying the receipt is rendered", () => {
    const messages = [
      messageWithSegments("m-1", [
        toolSegment({
          id: "block-1",
          agentMessageReceipt: { messageId: "m-received" },
        }),
      ]),
    ];

    const locator = hostLocatorForJumpTarget({
      target: { kind: "receipt", messageId: "m-received" },
      transcriptWindow: windowNaming(["m-1"]),
      messages,
      pendingInterviewBlockId: null,
    });

    expect(locator).toBeNull();
  });

  it("asks for nothing on the legacy line, which holds the whole transcript", () => {
    const locator = hostLocatorForJumpTarget({
      target: { kind: "receipt", messageId: "m-received" },
      transcriptWindow: null,
      messages: [],
      pendingInterviewBlockId: null,
    });

    expect(locator).toBeNull();
  });
});

describe("an `approval` jump target", () => {
  it("does not ask the host when the approval is already in the composer queue", () => {
    expect(
      hostLocatorForJumpTarget({
        target: { kind: "approval", approvalId: "tool-1" },
        transcriptWindow: windowNaming(["m-1"]),
        messages: [],
        pendingInterviewBlockId: null,
        pendingApprovals: [
          {
            approvalId: "tool-1",
            toolName: "Bash",
            description: "run",
            input: null,
            requestedAt: 1,
            kind: "tool",
            planId: null,
            actions: [],
            reason: null,
            reviewing: null,
          },
        ],
      }),
    ).toBeNull();
  });

  it("does not ask the host when the inline plan card is already rendered", () => {
    const messages = [
      messageWithSegments("m-1", [
        {
          id: "plan-block",
          kind: "plan",
          planId: "p1",
          planStatus: "awaiting_approval",
          harnessId: "claude",
          source: {
            harnessId: "claude",
            sessionId: "s1",
            turnId: "t1",
            kind: "approval-plan",
          },
          title: "Plan",
          summary: null,
          markdownPreview: "",
          fullContentRef: null,
          steps: [],
          actions: [],
          approvalId: "approval-plan",
          supersededByPlanId: null,
          isStreaming: false,
          contentIdentity: "id",
        },
      ]),
    ];
    expect(
      hostLocatorForJumpTarget({
        target: { kind: "approval", approvalId: "approval-plan" },
        transcriptWindow: windowNaming(["m-1"]),
        messages,
        pendingInterviewBlockId: null,
      }),
    ).toBeNull();
  });

  it("asks the host to locate a cold inline plan approval", () => {
    expect(
      hostLocatorForJumpTarget({
        target: { kind: "approval", approvalId: "approval-plan" },
        transcriptWindow: windowNaming(["m-1"]),
        messages: [],
        pendingInterviewBlockId: null,
      }),
    ).toEqual({ kind: "approval", approvalId: "approval-plan" });
  });

  it("uses the host's ordinal for a cold plan card", () => {
    expect(
      coldJumpOrdinal(
        windowNaming(["m-1"]),
        { kind: "approval", approvalId: "a-1" },
        4,
      ),
    ).toBe(4);
  });
});

describe("coldJumpOrdinal: a `receipt` target", () => {
  const window = windowNaming(["m-1", "m-2"]);

  it("returns the host's answer, mirroring `block` and `sent-message`", () => {
    expect(
      coldJumpOrdinal(window, { kind: "receipt", messageId: "m-received" }, 1),
    ).toBe(1);
  });

  it("stays null while the host has not answered", () => {
    expect(
      coldJumpOrdinal(
        window,
        { kind: "receipt", messageId: "m-received" },
        null,
      ),
    ).toBeNull();
  });
});

describe("hostLocatorForJumpTarget: a `message` target", () => {
  it("asks the host for an assistant record whose turn-keyed rows are cold", () => {
    // The skeleton names the turn's rows, not the record - and nothing is
    // hydrated, so there is no `persistentMessageId` to match either.
    const locator = hostLocatorForJumpTarget({
      target: { kind: "message", messageId: "m-turn" },
      transcriptWindow: windowNaming(["m-1", "assistant:turn-1"]),
      messages: [],
      pendingInterviewBlockId: null,
    });

    expect(locator).toEqual({ kind: "message", messageId: "m-turn" });
  });

  it("does NOT ask for a cold USER row, whose row id is its message id", () => {
    // The common case. The skeleton alone places it, so a request here would be
    // a round trip whose answer `coldJumpOrdinal` never reads.
    const locator = hostLocatorForJumpTarget({
      target: { kind: "message", messageId: "m-1" },
      transcriptWindow: windowNaming(["m-1", "assistant:turn-1"]),
      messages: [],
      pendingInterviewBlockId: null,
    });

    expect(locator).toBeNull();
  });

  it("does NOT ask once the assistant row is hydrated and carries the durable id", () => {
    const locator = hostLocatorForJumpTarget({
      target: { kind: "message", messageId: "m-turn" },
      transcriptWindow: windowNaming(["m-1", "assistant:turn-1"]),
      messages: [
        renderedRow({ id: "assistant:turn-1", persistentMessageId: "m-turn" }),
      ],
      pendingInterviewBlockId: null,
    });

    expect(locator).toBeNull();
  });

  it("asks for nothing on the legacy line, which holds the whole transcript", () => {
    const locator = hostLocatorForJumpTarget({
      target: { kind: "message", messageId: "m-turn" },
      transcriptWindow: null,
      messages: [],
      pendingInterviewBlockId: null,
    });

    expect(locator).toBeNull();
  });
});

describe("coldJumpOrdinal: a `message` target", () => {
  const window = windowNaming(["m-1", "assistant:turn-1", "m-2"]);

  it("falls through to the host's answer when the skeleton does not name the id", () => {
    // Without the fallback this is `null` forever: the record is an assistant
    // one, so no skeleton entry will ever carry its id however long the jump
    // waits.
    expect(
      coldJumpOrdinal(window, { kind: "message", messageId: "m-turn" }, 1),
    ).toBe(1);
  });

  it("prefers the skeleton, so a placed row does not wait on an RPC", () => {
    expect(
      coldJumpOrdinal(window, { kind: "message", messageId: "m-2" }, 99),
    ).toBe(2);
  });

  it("stays null while neither the skeleton nor the host has an answer", () => {
    expect(
      coldJumpOrdinal(window, { kind: "message", messageId: "m-turn" }, null),
    ).toBeNull();
  });
});

describe("sentMessageAnchorId", () => {
  // The same candidates as the host locator's chat-publication-reads fixture:
  // identical text to one receiver starting at 100, 110, 200 and 400, plus a
  // send to another receiver and a different text that must never match.
  function sendTo(
    id: string,
    receiverAgentId: string,
    message: string,
    startedAt: number,
  ): ToolSegment {
    return toolSegment({
      id,
      agentMessageReceipt: null,
      agentMessageSend: { receiverAgentId, message },
      startedAt,
    });
  }

  const messages = [
    messageWithSegments("m1", [sendTo("s100", "agent-r1", "ping", 100)]),
    messageWithSegments("m2", [
      sendTo("s110", "agent-r1", "ping", 110),
      sendTo("s120", "agent-r2", "ping", 120),
    ]),
    messageWithSegments("m3", [
      sendTo("s200", "agent-r1", "ping", 200),
      sendTo("s210", "agent-r1", "different text", 210),
    ]),
    messageWithSegments("m5", [sendTo("s400", "agent-r1", "ping", 400)]),
  ];

  it.each([
    ["a time tie goes to the first send", 105, "m1"],
    ["a capture just after a send picks that send", 111, "m2"],
    ["a capture nearer a later send picks it", 199, "m3"],
    ["a capture past the last send picks the last", 9_999, "m5"],
  ] as const)("%s", (_name, timestamp, expected) => {
    expect(
      sentMessageAnchorId(messages, {
        receiverAgentId: "agent-r1",
        messageText: "ping",
        timestamp,
      }),
    ).toBe(expected);
  });

  it("matches only the receiver and verbatim text", () => {
    expect(
      sentMessageAnchorId(messages, {
        receiverAgentId: "agent-r2",
        messageText: "ping",
        timestamp: 0,
      }),
    ).toBe("m2");
    expect(
      sentMessageAnchorId(messages, {
        receiverAgentId: "agent-r1",
        messageText: "no such text",
        timestamp: 105,
      }),
    ).toBeNull();
  });
});

describe("a `person-reply` jump target", () => {
  const RECORD = "record-1";

  /** One assistant record drawn as two rows around a steer. */
  function slicedRecord(
    firstRowSegments: ReadonlyArray<MessageSegment>,
    secondRowSegments: ReadonlyArray<MessageSegment>,
  ): ReadonlyArray<ChatMessage> {
    return [
      {
        ...messageWithSegments("row-a", firstRowSegments),
        persistentMessageId: RECORD,
      },
      {
        ...messageWithSegments("row-b", secondRowSegments),
        persistentMessageId: RECORD,
      },
    ];
  }

  const FIRST = "The release shipped to every region";
  const SECOND = "The rollback plan is ready";

  function landOn(
    messages: ReadonlyArray<ChatMessage>,
    snippet: string,
    at: number,
  ): string | null {
    return landingBlockIdForJumpTarget(messages, {
      kind: "person-reply",
      messageId: RECORD,
      snippet,
      at,
    });
  }

  it("lands on the send's block in the row holding it, not the record's trailing row", () => {
    const messages = slicedRecord([personSend("send-1", FIRST, 1)], []);

    expect(landOn(messages, FIRST, FIRST.indexOf("shipped"))).toBe("send-1");
    expect(messageIdForBlock(messages, "send-1")).toBe("row-a");
  });

  it("maps the match's offset in the joined sends to the send it falls in, and falls back to the first send when the snippet is not found", () => {
    const messages = slicedRecord(
      [personSend("send-1", FIRST, 1), personSend("send-2", SECOND, 2)],
      [],
    );
    const joined = `${FIRST}\n${SECOND}`;

    expect(landOn(messages, joined, joined.indexOf("rollback"))).toBe("send-2");
    expect(landOn(messages, "no such words", 0)).toBe("send-1");
  });

  it("lands a match inside a later send on it, not on an earlier send that holds the word", () => {
    const messages = slicedRecord(
      [personSend("send-1", "friendship", 1), personSend("send-2", "ship", 2)],
      [],
    );

    expect(landOn(messages, "friendship\nship", 11)).toBe("send-2");
  });

  it("lands on the completed retry, not on an errored send of the same text before a steer", () => {
    const errored: ToolSegment = {
      ...personSend("send-errored", "The release shipped", 1),
      status: "errored",
      error: null,
    };
    const messages = slicedRecord(
      [errored],
      [personSend("send-retry", "The release shipped", 2)],
    );

    expect(landOn(messages, "The release shipped", 4)).toBe("send-retry");
    expect(messageIdForBlock(messages, "send-retry")).toBe("row-b");
  });

  it("lands on nothing when the record's only send to the person was refused", () => {
    const messages = slicedRecord(
      [{ ...personSend("send-errored", FIRST, 1), status: "errored" }],
      [],
    );

    expect(landOn(messages, FIRST, 0)).toBeNull();
  });

  it("asks the host to locate the record until a row of it is rendered", () => {
    const target = {
      kind: "person-reply",
      messageId: RECORD,
      snippet: "shipped",
      at: 0,
    } as const;
    const ask = (messages: ReadonlyArray<ChatMessage>) =>
      hostLocatorForJumpTarget({
        target,
        transcriptWindow: windowNaming(["row-a", "row-b"]),
        messages,
        pendingInterviewBlockId: null,
      });

    expect(ask([])).toEqual({ kind: "message", messageId: RECORD });
    expect(ask(slicedRecord([personSend("send-1", FIRST, 1)], []))).toBeNull();
  });
});

function focusedWindowNaming(rowIds: readonly string[]): TranscriptWindow {
  return { ...windowNaming(rowIds), focused: { ruleVersion: 1 } };
}

describe("hostLocatorForJumpTarget: a `block` target that a held row holds", () => {
  const BLOCK_ID = "held-block";
  const card = subagentSegment({ id: BLOCK_ID, children: [] });
  const nestedCard = subagentSegment({ id: "outer", children: [card] });
  const tool = toolSegment({ id: BLOCK_ID, agentMessageReceipt: null });

  function locatorForRow(
    transcriptWindow: TranscriptWindow,
    rowId: string,
    segment: MessageSegment,
  ) {
    return hostLocatorForJumpTarget({
      target: { kind: "block", blockId: BLOCK_ID },
      transcriptWindow,
      messages: [messageWithSegments(rowId, [segment])],
      pendingInterviewBlockId: null,
    });
  }

  it.each([
    { name: "a helper's card", segment: card },
    {
      name: "a helper's card nested in another card",
      segment: nestedCard,
    },
  ])("asks the host in a Focused window for $name", ({ segment }) => {
    expect(locatorForRow(focusedWindowNaming(["m-1"]), "m-1", segment)).toEqual(
      {
        kind: "block",
        blockId: BLOCK_ID,
      },
    );
  });

  it("does not ask for a helper's card in a window of every row", () => {
    expect(locatorForRow(windowNaming(["m-1"]), "m-1", card)).toBeNull();
  });

  it("does not ask for a tool's block in a Focused window", () => {
    expect(locatorForRow(focusedWindowNaming(["m-1"]), "m-1", tool)).toBeNull();
  });

  it.each([
    { name: "a helper's card", segment: card },
    {
      name: "a helper's card nested in another card",
      segment: nestedCard,
    },
  ])(
    "asks the host in a window of every row when an earlier row is unseated for $name",
    ({ segment }) => {
      expect(
        locatorForRow(
          windowWithSpans(
            ["m-0", "m-1"],
            [{ fromOrdinal: 1, rowIds: ["m-1"] }],
          ),
          "m-1",
          segment,
        ),
      ).toEqual({
        kind: "block",
        blockId: BLOCK_ID,
      });
    },
  );

  it("does not ask for a tool's block in a window of every row when an earlier row is unseated", () => {
    expect(
      locatorForRow(
        windowWithSpans(["m-0", "m-1"], [{ fromOrdinal: 1, rowIds: ["m-1"] }]),
        "m-1",
        tool,
      ),
    ).toBeNull();
  });

  it("does not ask for a helper's card in a window of every row once every earlier row is seated", () => {
    expect(
      locatorForRow(
        windowWithSpans(
          ["m-0", "m-1"],
          [{ fromOrdinal: 0, rowIds: ["m-0", "m-1"] }],
        ),
        "m-1",
        card,
      ),
    ).toBeNull();
  });

  it("asks the host for a live row's helper card until every skeleton row is seated", () => {
    expect(locatorForRow(windowNaming(["m-0"]), "m-live", card)).toEqual({
      kind: "block",
      blockId: BLOCK_ID,
    });
    expect(
      locatorForRow(
        windowWithSpans(["m-0"], [{ fromOrdinal: 0, rowIds: ["m-0"] }]),
        "m-live",
        card,
      ),
    ).toBeNull();
  });
});

describe("a `message` jump in a window of the Focused index", () => {
  const RECORD_ID = "record-1";
  const EARLIER_ROW_ID = "assistant:turn-1:slice:0";
  const LAST_ROW: LocatedRow = {
    rowId: "assistant:turn-1:slice:1",
    blockId: null,
  };
  /** The record's listed rows: its last one is hidden, so not among them. */
  const HELD = [
    renderedRow({ id: EARLIER_ROW_ID, persistentMessageId: RECORD_ID }),
  ];

  function jumpRow(input: {
    readonly transcriptWindow: TranscriptWindow;
    readonly messageId: string;
    readonly located: ChatLocateRowAnswer;
    readonly landed: LocatedRow | null;
    readonly locateGivenUp: boolean;
  }): string | null {
    return messageJumpRowId({ messages: HELD, ...input });
  }

  it("lands on the host's row, not an earlier listed row of the same record", () => {
    expect(
      jumpRow({
        transcriptWindow: focusedWindowNaming([EARLIER_ROW_ID]),
        messageId: RECORD_ID,
        located: { status: "hidden", row: LAST_ROW, lastListedOrdinal: 0 },
        landed: LAST_ROW,
        locateGivenUp: false,
      }),
    ).toBe(LAST_ROW.rowId);
  });

  it("waits while the host has not answered", () => {
    expect(
      jumpRow({
        transcriptWindow: focusedWindowNaming([EARLIER_ROW_ID]),
        messageId: RECORD_ID,
        located: { status: "waiting" },
        landed: null,
        locateGivenUp: false,
      }),
    ).toBeNull();
  });

  it.each<{ name: string; located: ChatLocateRowAnswer }>([
    { name: "does not answer", located: { status: "waiting" } },
    {
      name: "names a row that does not load",
      located: { status: "found", ordinal: 1, row: LAST_ROW },
    },
  ])(
    "falls back to the held rows when the host $name in time",
    ({ located }) => {
      expect(
        jumpRow({
          transcriptWindow: focusedWindowNaming([EARLIER_ROW_ID]),
          messageId: RECORD_ID,
          located,
          landed: null,
          locateGivenUp: true,
        }),
      ).toBe(EARLIER_ROW_ID);
    },
  );

  it("lands on the host's row though the wait for it is over", () => {
    expect(
      jumpRow({
        transcriptWindow: focusedWindowNaming([EARLIER_ROW_ID]),
        messageId: RECORD_ID,
        located: { status: "hidden", row: LAST_ROW, lastListedOrdinal: 0 },
        landed: LAST_ROW,
        locateGivenUp: true,
      }),
    ).toBe(LAST_ROW.rowId);
  });

  it("falls back to the held rows when the host has no such row", () => {
    expect(
      jumpRow({
        transcriptWindow: focusedWindowNaming([EARLIER_ROW_ID]),
        messageId: RECORD_ID,
        located: { status: "missing", cause: "absent" },
        landed: null,
        locateGivenUp: false,
      }),
    ).toBe(EARLIER_ROW_ID);
  });

  it("needs no host for a row drawn under its own id", () => {
    expect(
      jumpRow({
        transcriptWindow: focusedWindowNaming([EARLIER_ROW_ID]),
        messageId: EARLIER_ROW_ID,
        located: { status: "waiting" },
        landed: null,
        locateGivenUp: false,
      }),
    ).toBe(EARLIER_ROW_ID);
  });

  it("resolves among the held rows in a window of every row", () => {
    expect(
      jumpRow({
        transcriptWindow: windowNaming([EARLIER_ROW_ID]),
        messageId: RECORD_ID,
        located: { status: "waiting" },
        landed: null,
        locateGivenUp: false,
      }),
    ).toBe(messageIdForTranscriptTarget(HELD, RECORD_ID));
  });

  it("asks the host although a held row carries the record", () => {
    expect(
      hostLocatorForJumpTarget({
        target: { kind: "message", messageId: RECORD_ID },
        transcriptWindow: focusedWindowNaming([EARLIER_ROW_ID]),
        messages: HELD,
        pendingInterviewBlockId: null,
      }),
    ).toEqual({ kind: "message", messageId: RECORD_ID });
  });

  it("does not ask the host for a record drawn under its own id", () => {
    expect(
      hostLocatorForJumpTarget({
        target: { kind: "message", messageId: RECORD_ID },
        transcriptWindow: focusedWindowNaming([]),
        messages: [
          renderedRow({ id: RECORD_ID, persistentMessageId: RECORD_ID }),
        ],
        pendingInterviewBlockId: null,
      }),
    ).toBeNull();
  });
});

describe("locatedLanding", () => {
  const ROW: LocatedRow = { rowId: "row-1", blockId: "tool-1" };
  const listed: ChatLocateRowAnswer = {
    status: "found",
    ordinal: 1,
    row: ROW,
  };

  it("waits for a listed row to be loaded", () => {
    expect(locatedLanding(listed, [])).toBeNull();
  });

  it("lands on a listed row once it is loaded", () => {
    expect(
      locatedLanding(listed, [
        renderedRow({ id: ROW.rowId, persistentMessageId: null }),
      ]),
    ).toEqual(ROW);
  });

  it("lands on a hidden row, which is never loaded", () => {
    expect(
      locatedLanding(
        { status: "hidden", row: ROW, lastListedOrdinal: null },
        [],
      ),
    ).toEqual(ROW);
  });
});

/** A window of the Focused index whose one row is listed as `focusedClass`. */
function focusedWindowListing(
  rowId: string,
  focusedClass: "drawn" | "none",
): TranscriptWindow {
  return {
    ...focusedWindowNaming([rowId]),
    skeleton: [{ ...skeletonEntry(rowId, 0), focusedClass }],
  };
}

describe("scrollRequestRowToLoad", () => {
  const request: ChatMessageScrollRequest = {
    kind: "message",
    messageId: "row-1",
    blockId: null,
    requestId: 1,
  };

  it("waits for nothing once the row is held", () => {
    expect(
      scrollRequestRowToLoad(
        request,
        [renderedRow({ id: "row-1", persistentMessageId: null })],
        windowNaming(["row-0", "row-1"]),
      ),
    ).toBeNull();
  });

  it("names the ordinal of a listed row that is not loaded", () => {
    expect(
      scrollRequestRowToLoad(request, [], windowNaming(["row-0", "row-1"])),
    ).toEqual({ ordinal: 1 });
  });

  it("keeps waiting while the index is still arriving", () => {
    expect(
      scrollRequestRowToLoad(request, [], {
        ...windowNaming(["row-0"]),
        skeletonComplete: false,
      }),
    ).toEqual({ ordinal: null });
  });

  it("waits for nothing when a complete index has no such row", () => {
    expect(
      scrollRequestRowToLoad(request, [], windowNaming(["row-0"])),
    ).toBeNull();
  });
  it("waits for nothing for a row that has left the Focused view", () => {
    expect(
      scrollRequestRowToLoad(
        request,
        [],
        focusedWindowListing("row-1", "none"),
      ),
    ).toBeNull();
  });
});

describe("landingOfJumpTarget", () => {
  const rowId = chatTranscriptEventRowId("event-1");

  function landingListedAs(focusedClass: "drawn" | "none"): LocatedRow | null {
    return landingOfJumpTarget({
      target: { kind: "event", eventId: "event-1" },
      messages: [],
      transcriptWindow: focusedWindowListing(rowId, focusedClass),
      located: { status: "waiting" },
      locateGivenUp: false,
    });
  }

  it("lands on a row that has left the Focused view, which is never loaded", () => {
    expect(landingListedAs("none")).toEqual({ rowId, blockId: null });
  });

  it("waits for a listed row that is still to be loaded", () => {
    expect(landingListedAs("drawn")).toBeNull();
  });

  const BLOCK_ID = "held-block";
  const helperCard = subagentSegment({ id: BLOCK_ID, children: [] });
  const helperRows = ["m-0", "m-start", "m-copy"] as const;

  function blockLanding(input: {
    readonly seatedFrom: 1 | 2;
    readonly messages: ReadonlyArray<ChatMessage>;
    readonly located: ChatLocateRowAnswer;
  }): LocatedRow | null {
    return landingOfJumpTarget({
      target: { kind: "block", blockId: BLOCK_ID },
      messages: input.messages,
      transcriptWindow: windowWithSpans(helperRows, [
        {
          fromOrdinal: input.seatedFrom,
          rowIds: helperRows.slice(input.seatedFrom),
        },
      ]),
      located: input.located,
      locateGivenUp: false,
    });
  }

  it("waits for a helper's block in a window of every row while an earlier row is unseated", () => {
    expect(
      blockLanding({
        seatedFrom: 2,
        messages: [messageWithSegments("m-copy", [helperCard])],
        located: { status: "waiting" },
      }),
    ).toBeNull();
  });

  it("waits for the host's starting row to load rather than landing on a later copy", () => {
    expect(
      blockLanding({
        seatedFrom: 2,
        messages: [messageWithSegments("m-copy", [helperCard])],
        located: { status: "found", ordinal: 1, row: null },
      }),
    ).toBeNull();
  });

  it("lands on the host's starting row once loaded even if an earlier row stays unseated", () => {
    expect(
      blockLanding({
        seatedFrom: 1,
        messages: [
          messageWithSegments("m-start", [helperCard]),
          messageWithSegments("m-copy", [helperCard]),
        ],
        located: { status: "found", ordinal: 1, row: null },
      }),
    ).toEqual({ rowId: "m-start", blockId: BLOCK_ID });
  });

  it("falls back to the first loaded copy when the host cannot locate the helper", () => {
    expect(
      blockLanding({
        seatedFrom: 2,
        messages: [messageWithSegments("m-copy", [helperCard])],
        located: { status: "missing", cause: "absent" },
      }),
    ).toEqual({ rowId: "m-copy", blockId: BLOCK_ID });
  });
});

describe("canAskForRow", () => {
  const computer = {
    connectionStatus: "open",
    servedFromPool: false,
    poolSubscriptionId: null,
    computerOutOfReach: false,
  } as const;
  const pool = {
    ...computer,
    servedFromPool: true,
    poolSubscriptionId: "subscription-1",
  } as const;

  it.each([
    { name: "a connected computer", input: computer, can: true },
    {
      name: "a computer whose stream is at rest",
      input: { ...computer, connectionStatus: "closed" as const },
      can: false,
    },
    {
      name: "a computer whose stream is reconnecting",
      input: { ...computer, connectionStatus: "reconnecting" as const },
      can: false,
    },
    {
      name: "a computer that is out of reach",
      input: { ...computer, computerOutOfReach: true },
      can: false,
    },
    {
      name: "the pool, for a computer that is out of reach",
      input: { ...pool, computerOutOfReach: true },
      can: true,
    },
    {
      name: "the pool with its stream closed",
      input: { ...pool, connectionStatus: "closed" as const },
      can: false,
    },
    {
      name: "the pool before its subscription answered",
      input: { ...pool, poolSubscriptionId: null },
      can: false,
    },
  ])("says $can for $name", ({ input, can }) => {
    expect(canAskForRow(input)).toBe(can);
  });
});
