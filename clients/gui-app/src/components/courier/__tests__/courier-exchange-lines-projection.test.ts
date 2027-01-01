import { describe, expect, it } from "vitest";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import {
  accumulateTurnContent,
  createTurnContentState,
  type TurnContentState,
} from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import {
  runtimeEventSchema,
  type RuntimeEvent,
} from "@traycer/protocol/host/agent/gui/agent-runtime";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import {
  courierExchangeOf,
  exchangeLineFailure,
  exchangeLineWords,
  NO_EXCHANGE_PEERS,
} from "@/components/courier/courier-bot-exchanges";
import { askingRow } from "@/components/chat/__tests__/request-answer-fixtures";
import {
  courierRowsAdjacent,
  joinCourierLinesAcrossRows,
  projectCourierTranscript,
} from "@/components/courier/courier-transcript-projection";
import { courierDocumentsOf } from "@/components/courier/courier-documents";
import { courierThreadMarks } from "@/components/courier/courier-thread-marks";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import { settlement } from "@/stores/chats/__tests__/request-test-support";
import type {
  ArtifactOperationSegment,
  ChatMessage,
  MessageSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";
import { emptyTranscriptWindow } from "@/stores/chats/transcript-window";

function send({
  id,
  receiver,
  status,
  receipt,
  startedAt,
}: {
  readonly id: string;
  readonly receiver: string;
  readonly status: ToolSegment["status"];
  readonly receipt: string | null;
  readonly startedAt: number;
}): ToolSegment {
  return {
    id,
    kind: "tool",
    toolName: "mcp__traycer_a2a__traycer_send_message",
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: {
      receiverAgentId: receiver,
      message: "hello",
      responseId: `${id}-r`,
      expectReply: false,
    },
    managedCommand: null,
    agentMessageReceipt:
      receipt === null
        ? null
        : { receiverAgentId: receipt, messageId: `${id}-receipt` },
    agentMessageDelivery: null,
    botSendReceipt: null,
    status,
    isStreaming: status === "streaming",
    endState: null,
    stopped: false,
    progress: null,
    backgroundOutput: null,
    backgroundTask: false,
    imageResults: [],
    artifact: null,
    mcpApp: null,
    feedbackDraft: null,
    startedAt,
    durationMs: null,
    parentId: null,
  };
}

function withDelivery(
  segment: ToolSegment,
  state: "queued" | "failed" | "expired",
  targetHostOffline: boolean,
): ToolSegment {
  return {
    ...segment,
    agentMessageDelivery: {
      targetHostId: "host-b",
      eventId: `${segment.id}-event`,
      state,
      targetHostOffline,
    },
  };
}

function parseRuntimeEvent(event: unknown): RuntimeEvent {
  return runtimeEventSchema.parse(event);
}

function sendStarted(blockId: string, timestamp: number): RuntimeEvent {
  return parseRuntimeEvent({
    type: "tool_call.started",
    blockId,
    timestamp,
    toolName: "mcp__traycer_a2a__traycer_send_message",
    agentMessageSend: {
      receiverAgentId: "agent-a",
      message: "hello",
      responseId: `${blockId}-response`,
      expectReply: false,
    },
  });
}

function accumulateEvents(events: ReadonlyArray<RuntimeEvent>) {
  return events.reduce(
    (state, event) => accumulateTurnContent(state, event),
    createTurnContentState(),
  );
}

function sendSegmentsFromEvents(
  events: ReadonlyArray<RuntimeEvent>,
): ReadonlyArray<ToolSegment> {
  return sendSegmentsFromState(accumulateEvents(events));
}

function sendSegmentsFromState(
  state: TurnContentState,
): ReadonlyArray<ToolSegment> {
  return state.blocks.flatMap((block) => {
    if (block.type !== "tool_call" || block.agentMessageSend === null) {
      return [];
    }
    return [
      {
        ...send({
          id: block.blockId,
          receiver: block.agentMessageSend.receiverAgentId,
          status: block.status,
          receipt: null,
          startedAt: block.startedAt ?? block.timestamp,
        }),
        error: block.error,
        agentMessageSend: block.agentMessageSend,
        agentMessageReceipt: block.agentMessageReceipt,
        agentMessageDelivery: block.agentMessageDelivery,
        stopped: block.stopped,
      },
    ];
  });
}

function exchangeOfProjectedSend(segment: ToolSegment) {
  const line = project(row(segment), peers).at(0);
  if (line?.role !== "assistant")
    throw new Error("settled peer send was not projected");
  const projected = line.segments.at(0);
  if (projected === undefined) throw new Error("projected send is missing");
  const exchange = courierExchangeOf(projected);
  if (exchange === null) throw new Error("projected exchange is missing");
  return exchange;
}
function row(...segments: MessageSegment[]): ChatMessage {
  return { ...makeMessage(1, "assistant"), segments, completedAt: 2 };
}
function received(id: string, agentId: string, createdAt: number): ChatMessage {
  return {
    ...makeMessage(2, "user"),
    id,
    createdAt,
    agentSenderInfo: {
      agentId,
      senderTitle: null,
      expectReply: false,
      responseId: null,
    },
  };
}
function project(
  message: ChatMessage,
  exchangePeers: ReadonlyMap<string, string>,
) {
  return projectCourierTranscript({
    messages: [message],
    judgingApprovalIds: new Set(),
    exchangePeers,
  });
}
const peers = new Map([
  ["agent-a", "chat-a"],
  ["agent-b", "chat-b"],
  ["full-agent-id", "chat-full"],
]);

const marksContext = {
  now: new Date(2026, 11, 17, 10).getTime(),
  unseen: null,
  greetedAt: null,
  teamChat: false,
  authors: null,
  viewerUserId: null,
  ownerUserId: null,
};

function operation(
  id: string,
  change: ArtifactOperationSegment["operation"],
  changedAt: number,
): ArtifactOperationSegment {
  return {
    id: `${id}-${change}`,
    kind: "artifact_operation",
    operation: change,
    artifactKind: "ticket",
    artifactId: id,
    title: `Document ${id}`,
    change: null,
    changedAt,
  };
}

function projectRows(messages: ReadonlyArray<ChatMessage>) {
  return projectCourierTranscript({
    messages,
    judgingApprovalIds: new Set(),
    exchangePeers: peers,
  });
}

function segmentAt(message: ChatMessage, index: number): MessageSegment {
  const segment = message.segments.at(index);
  if (segment === undefined) throw new Error("message segment is missing");
  return segment;
}

function joinRows(
  messages: ReadonlyArray<ChatMessage>,
  adjacent: (earlier: ChatMessage, later: ChatMessage) => boolean,
) {
  return joinCourierLinesAcrossRows(projectRows(messages), adjacent);
}

/** A turn ending on a send to a peer, then a worker's message the view hides. */
function firstTurnAndWorker(): readonly [ChatMessage, ChatMessage] {
  const first = row(
    send({
      id: "first-bubble",
      receiver: COURIER_PERSON_RECIPIENT,
      status: "completed",
      receipt: null,
      startedAt: 10,
    }),
    send({
      id: "first-peer",
      receiver: "agent-a",
      status: "completed",
      receipt: null,
      startedAt: 11,
    }),
  );
  const worker = {
    ...makeMessage(2, "user"),
    agentSenderInfo: {
      agentId: "worker",
      senderTitle: null,
      expectReply: false,
      responseId: null,
    },
  };
  return [first, worker];
}

describe("Focused bot exchange line projection", () => {
  it("keeps clean peer sends and drops workers and running sends", () => {
    const clean = project(
      row(
        send({
          id: "ok",
          receiver: "agent-a",
          status: "completed",
          receipt: null,
          startedAt: 1,
        }),
      ),
      peers,
    )[0];
    expect(clean.role).toBe("assistant");
    if (clean.role === "assistant")
      expect(courierExchangeOf(clean.segments[0])?.peers).toEqual(["chat-a"]);
    expect(
      project(
        row(
          send({
            id: "worker",
            receiver: "worker",
            status: "completed",
            receipt: null,
            startedAt: 1,
          }),
        ),
        peers,
      ),
    ).toEqual([]);
    expect(
      project(
        row(
          send({
            id: "running",
            receiver: "agent-a",
            status: "streaming",
            receipt: null,
            startedAt: 1,
          }),
        ),
        peers,
      ),
    ).toEqual([]);
  });
  it.each([
    [
      send({
        id: "errored",
        receiver: "agent-a",
        status: "errored",
        receipt: null,
        startedAt: 1,
      }),
      ["chat-a"],
    ],
    [
      {
        ...send({
          id: "refused",
          receiver: "agent-a",
          status: "completed",
          receipt: null,
          startedAt: 1,
        }),
        error:
          "traycer_send_message failed: not reachable from this host: owner mismatch",
      },
      ["chat-a"],
    ],
    [
      withDelivery(
        send({
          id: "failed-delivery",
          receiver: "agent-a",
          status: "completed",
          receipt: null,
          startedAt: 1,
        }),
        "failed",
        false,
      ),
      ["chat-a"],
    ],
    [
      withDelivery(
        send({
          id: "expired-delivery",
          receiver: "agent-a",
          status: "completed",
          receipt: null,
          startedAt: 1,
        }),
        "expired",
        false,
      ),
      ["chat-a"],
    ],
  ] as const)("marks a failed send to its peer: %o", (segment, failedPeers) => {
    expect(exchangeOfProjectedSend(segment)).toMatchObject({
      messages: 1,
      failed: 1,
      failedPeers,
    });
  });

  it("keeps queued sends unfailed and still drops a streaming send", () => {
    expect(
      exchangeOfProjectedSend(
        withDelivery(
          send({
            id: "queued",
            receiver: "agent-a",
            status: "completed",
            receipt: null,
            startedAt: 1,
          }),
          "queued",
          false,
        ),
      ),
    ).toMatchObject({ messages: 1, failed: 0, failedPeers: [] });
    expect(
      exchangeOfProjectedSend(
        withDelivery(
          send({
            id: "queued-offline",
            receiver: "agent-a",
            status: "completed",
            receipt: null,
            startedAt: 1,
          }),
          "queued",
          true,
        ),
      ),
    ).toMatchObject({ messages: 1, failed: 0, failedPeers: [] });
    expect(
      project(
        row(
          send({
            id: "streaming",
            receiver: "agent-a",
            status: "streaming",
            receipt: null,
            startedAt: 1,
          }),
        ),
        peers,
      ),
    ).toEqual([]);
  });

  it("drops a send cut off by turn.stopped without a tool result", () => {
    const segments = sendSegmentsFromEvents([
      sendStarted("stopped-send", 1),
      parseRuntimeEvent({
        type: "turn.stopped",
        blockId: "stop-event",
        timestamp: 2,
        turnId: "turn-1",
      }),
    ]);
    expect(segments.map((segment) => segment.status)).toEqual(["interrupted"]);
    expect(project(row(...segments), peers)).toEqual([]);
  });

  it("drops a send superseded by a steer restart without a tool result", () => {
    const segments = sendSegmentsFromEvents([
      sendStarted("steered-send", 1),
      parseRuntimeEvent({
        type: "turn.interrupted",
        blockId: "steer-event",
        timestamp: 2,
        turnId: "turn-1",
        reason: "A new instruction replaced the turn.",
        code: "STEER_RESTART",
      }),
    ]);
    expect(segments.map((segment) => segment.status)).toEqual(["superseded"]);
    expect(project(row(...segments), peers)).toEqual([]);
  });

  it("counts only a completed retry after an interrupted attempt", () => {
    const segments = sendSegmentsFromEvents([
      sendStarted("attempt-1", 1),
      parseRuntimeEvent({
        type: "turn.interrupted",
        blockId: "steer-event",
        timestamp: 2,
        turnId: "turn-1",
        reason: "A new instruction replaced the turn.",
        code: "STEER_RESTART",
      }),
      parseRuntimeEvent({
        type: "turn.started",
        blockId: "turn-2-start",
        timestamp: 3,
        turnId: "turn-2",
      }),
      sendStarted("attempt-2", 4),
      parseRuntimeEvent({
        type: "tool_call.completed",
        blockId: "attempt-2",
        timestamp: 5,
        toolName: "mcp__traycer_a2a__traycer_send_message",
        agentMessageReceipt: {
          receiverAgentId: "agent-a",
          messageId: "retry-receipt",
        },
      }),
    ]);
    const projected = project(row(...segments), peers);
    expect(projected).toHaveLength(1);
    const projectedRow = projected.at(0);
    if (projectedRow?.role !== "assistant")
      throw new Error("completed retry line is missing");
    const projectedSegment = projectedRow.segments.at(0);
    if (projectedSegment === undefined)
      throw new Error("completed retry segment is missing");
    const exchange = courierExchangeOf(projectedSegment);
    if (exchange === null)
      throw new Error("completed retry exchange is missing");
    expect(exchange).toMatchObject({
      direction: "sent",
      peers: ["chat-a"],
      messages: 1,
      failed: 0,
      failedPeers: [],
      messageId: "retry-receipt",
    });
    expect(exchangeLineWords(exchange)).toEqual({
      before: "Messaged",
      after: null,
    });
  });

  it("clears an earlier errored frame when a send completes, and still counts a legacy stored stale error with a receipt as reached", () => {
    const events = [
      sendStarted("same-send", 1),
      parseRuntimeEvent({
        type: "tool_call.errored",
        blockId: "same-send",
        timestamp: 2,
        toolName: "mcp__traycer_a2a__traycer_send_message",
        error: "A replayed terminal error.",
      }),
      parseRuntimeEvent({
        type: "tool_call.completed",
        blockId: "same-send",
        timestamp: 3,
        toolName: "mcp__traycer_a2a__traycer_send_message",
        agentMessageReceipt: {
          receiverAgentId: "agent-a",
          messageId: "replayed-receipt",
        },
      }),
    ];
    const state = accumulateEvents(events);
    const block = state.blocks.find(
      (candidate) => candidate.blockId === "same-send",
    );
    if (block?.type !== "tool_call")
      throw new Error("accumulated send block is missing");
    expect(block.error).toBeNull();
    const segments = sendSegmentsFromState(state);
    const projected = project(row(...segments), peers);
    expect(projected).toHaveLength(1);
    const projectedRow = projected.at(0);
    if (projectedRow?.role !== "assistant")
      throw new Error("replayed completion line is missing");
    const projectedSegment = projectedRow.segments.at(0);
    if (projectedSegment === undefined)
      throw new Error("replayed completion segment is missing");
    const exchange = courierExchangeOf(projectedSegment);
    if (exchange === null)
      throw new Error("replayed completion exchange is missing");
    expect(exchange).toMatchObject({
      messages: 1,
      failed: 0,
      failedPeers: [],
      messageId: "replayed-receipt",
    });

    const legacyStored: ToolSegment = {
      ...send({
        id: "legacy-stored-send",
        receiver: "agent-a",
        status: "completed",
        receipt: "agent-a",
        startedAt: 4,
      }),
      error: "A replayed terminal error.",
    };
    const legacyProjected = project(row(legacyStored), peers);
    const legacyRow = legacyProjected.at(0);
    if (legacyRow?.role !== "assistant")
      throw new Error("legacy completion line is missing");
    const legacySegment = legacyRow.segments.at(0);
    if (legacySegment === undefined)
      throw new Error("legacy completion segment is missing");
    expect(courierExchangeOf(legacySegment)).toMatchObject({
      messages: 1,
      failed: 0,
      failedPeers: [],
      messageId: "legacy-stored-send-receipt",
    });
  });

  it("does not draw an errored send whose termination reason is stopped", () => {
    const segments = sendSegmentsFromEvents([
      sendStarted("stopped-error", 1),
      parseRuntimeEvent({
        type: "tool_call.errored",
        blockId: "stopped-error",
        timestamp: 2,
        toolName: "mcp__traycer_a2a__traycer_send_message",
        error: "The send was stopped.",
        terminationReason: "stopped",
      }),
    ]);
    expect(segments).toHaveLength(1);
    expect(project(row(...segments), peers)).toEqual([]);
  });

  it.each([
    [
      [
        send({
          id: "first",
          receiver: "agent-a",
          status: "completed",
          receipt: null,
          startedAt: 1,
        }),
        withDelivery(
          send({
            id: "second",
            receiver: "agent-a",
            status: "completed",
            receipt: null,
            startedAt: 2,
          }),
          "failed",
          false,
        ),
        send({
          id: "third",
          receiver: "agent-a",
          status: "completed",
          receipt: null,
          startedAt: 3,
        }),
      ],
      1,
      "1 not delivered",
    ],
    [
      [
        withDelivery(
          send({
            id: "first",
            receiver: "agent-a",
            status: "completed",
            receipt: null,
            startedAt: 1,
          }),
          "failed",
          false,
        ),
        withDelivery(
          send({
            id: "second",
            receiver: "agent-a",
            status: "completed",
            receipt: null,
            startedAt: 2,
          }),
          "expired",
          false,
        ),
        send({
          id: "third",
          receiver: "agent-a",
          status: "errored",
          receipt: null,
          startedAt: 3,
        }),
      ],
      3,
      "3 not delivered",
    ],
  ] as const)(
    "joins a run with its failed sends",
    (segments, failed, wording) => {
      const line = project(row(...segments), peers).at(0);
      if (line?.role !== "assistant")
        throw new Error("exchange row is missing");
      const projected = line.segments.at(0);
      if (projected === undefined)
        throw new Error("exchange segment is missing");
      const exchange = courierExchangeOf(projected);
      if (exchange === null) throw new Error("exchange is missing");
      expect(exchange).toMatchObject({
        messages: 3,
        failed,
        failedPeers: ["chat-a"],
      });
      expect(exchangeLineFailure(exchange)).toEqual(wording);
    },
  );
  it("joins adjacent peer sends in order, dedupes and splits at a person bubble", () => {
    const joined = project(
      row(
        send({
          id: "1",
          receiver: "agent-a",
          status: "completed",
          receipt: null,
          startedAt: 1,
        }),
        send({
          id: "2",
          receiver: "agent-b",
          status: "completed",
          receipt: null,
          startedAt: 1,
        }),
        send({
          id: "3",
          receiver: "agent-a",
          status: "completed",
          receipt: null,
          startedAt: 1,
        }),
      ),
      peers,
    );
    expect(joined).toHaveLength(1);
    if (joined[0]?.role === "assistant") {
      expect(courierExchangeOf(joined[0].segments[0])?.peers).toEqual([
        "chat-a",
        "chat-b",
      ]);
      expect(joined[0].segments).toHaveLength(1);
    }
    const split = project(
      row(
        send({
          id: "1",
          receiver: "agent-a",
          status: "completed",
          receipt: null,
          startedAt: 1,
        }),
        send({
          id: "to-person",
          receiver: COURIER_PERSON_RECIPIENT,
          status: "completed",
          receipt: null,
          startedAt: 1,
        }),
        send({
          id: "2",
          receiver: "agent-b",
          status: "completed",
          receipt: null,
          startedAt: 1,
        }),
      ),
      peers,
    );
    expect(
      split[0]?.role === "assistant"
        ? split[0].segments.map(
            (segment) => courierExchangeOf(segment)?.peers ?? null,
          )
        : [],
    ).toEqual([["chat-a"], null, ["chat-b"]]);
    expect(split).toHaveLength(1);
    if (split[0]?.role === "assistant") {
      expect(split[0].segments.map((segment) => segment.id)).toEqual([
        "1",
        "to-person",
        "2",
      ]);
    }
  });
  it("uses the receipt's full receiver id and reprojects when peer classification changes", () => {
    const message = row(
      send({
        id: "short",
        receiver: "full",
        status: "completed",
        receipt: "full-agent-id",
        startedAt: 1,
      }),
    );
    const first = project(message, peers);
    expect(
      first[0]?.role === "assistant"
        ? courierExchangeOf(first[0].segments[0])?.peers
        : null,
    ).toEqual(["chat-full"]);
    const reprojected = project(
      message,
      new Map([["full-agent-id", "new-chat"]]),
    );
    expect(
      reprojected[0]?.role === "assistant"
        ? courierExchangeOf(reprojected[0].segments[0])?.peers
        : null,
    ).toEqual(["new-chat"]);
  });

  it("reuses the list projection across a summary and reprojects a streamed row only", () => {
    const retained = row(
      send({
        id: "retained",
        receiver: "agent-a",
        status: "completed",
        receipt: null,
        startedAt: 1,
      }),
    );
    const first = projectCourierTranscript({
      messages: [retained],
      judgingApprovalIds: new Set(),
      exchangePeers: peers,
    });
    projectCourierTranscript({
      messages: [retained],
      judgingApprovalIds: new Set(),
      exchangePeers: new Map(),
    });
    const again = projectCourierTranscript({
      messages: [retained],
      judgingApprovalIds: new Set(),
      exchangePeers: peers,
    });
    expect(again[0]).toBe(first[0]);

    const stable = row(
      send({
        id: "stable",
        receiver: "agent-a",
        status: "completed",
        receipt: null,
        startedAt: 1,
      }),
    );
    const changing = row(
      send({
        id: "stream",
        receiver: "agent-b",
        status: "completed",
        receipt: null,
        startedAt: 1,
      }),
    );
    const before = projectCourierTranscript({
      messages: [stable, makeMessage(2, "user"), changing],
      judgingApprovalIds: new Set(),
      exchangePeers: peers,
    });
    const updated = {
      ...changing,
      segments: [
        send({
          id: "stream",
          receiver: "agent-a",
          status: "completed",
          receipt: null,
          startedAt: 1,
        }),
      ],
    };
    const after = projectCourierTranscript({
      messages: [stable, makeMessage(2, "user"), updated],
      judgingApprovalIds: new Set(),
      exchangePeers: peers,
    });
    expect(after[0]).toBe(before[0]);
    expect(after[2]).not.toBe(before[2]);
  });

  it("joins peer lines across hidden worker rows on the newest turn and leaves earlier bubbles in place", () => {
    const [first, worker] = firstTurnAndWorker();
    const second = row(
      send({
        id: "second-peer",
        receiver: "agent-b",
        status: "completed",
        receipt: null,
        startedAt: 12,
      }),
      send({
        id: "second-bubble",
        receiver: COURIER_PERSON_RECIPIENT,
        status: "completed",
        receipt: null,
        startedAt: 13,
      }),
    );
    const projected = projectCourierTranscript({
      messages: [first, worker, second],
      judgingApprovalIds: new Set(),
      exchangePeers: peers,
    });
    const joined = joinCourierLinesAcrossRows(
      projected,
      courierRowsAdjacent([first, worker, second], null, NO_EXCHANGE_PEERS),
    );
    expect(joined).toHaveLength(2);
    const earlierBubble = joined[0];
    const newestTurn = joined[1];
    expect(earlierBubble.role).toBe("assistant");
    expect(newestTurn.role).toBe("assistant");
    if (earlierBubble.role === "assistant" && newestTurn.role === "assistant") {
      expect(earlierBubble.id).toBe(first.id);
      expect(earlierBubble.segments.map((segment) => segment.id)).toEqual([
        "first-bubble",
      ]);
      expect(newestTurn.id).toBe(second.id);
      expect(newestTurn.segments.map((segment) => segment.id)).toEqual([
        "second-peer",
        "second-bubble",
      ]);
      expect(courierExchangeOf(newestTurn.segments[0])?.peers).toEqual([
        "chat-a",
        "chat-b",
      ]);
      expect(courierExchangeOf(newestTurn.segments[0])?.messageId).toBeNull();
    }
  });

  it("keeps an earlier bubble and puts a later line-only join on its newest turn", () => {
    const [first, worker] = firstTurnAndWorker();
    const secondOnlyLine = row(
      send({
        id: "only-second-peer",
        receiver: "agent-b",
        status: "completed",
        receipt: null,
        startedAt: 14,
      }),
    );
    const messages = [first, worker, secondOnlyLine];
    const only = joinCourierLinesAcrossRows(
      projectCourierTranscript({
        messages,
        judgingApprovalIds: new Set(),
        exchangePeers: peers,
      }),
      courierRowsAdjacent(messages, null, NO_EXCHANGE_PEERS),
    );
    expect(only).toHaveLength(2);
    const earlierBubble = only[0];
    const newestLine = only[1];
    expect(earlierBubble.role).toBe("assistant");
    expect(newestLine.role).toBe("assistant");
    if (earlierBubble.role === "assistant" && newestLine.role === "assistant") {
      expect(earlierBubble.id).toBe(first.id);
      expect(earlierBubble.segments.map(({ id }) => id)).toEqual([
        "first-bubble",
      ]);
      expect(newestLine.id).toBe(secondOnlyLine.id);
      expect(courierExchangeOf(newestLine.segments[0])?.peers).toEqual([
        "chat-a",
        "chat-b",
      ]);
    }
  });

  it("keeps lines on two local days apart", () => {
    const dayOne = new Date(2026, 11, 16, 23, 59).getTime();
    const dayTwo = new Date(2026, 11, 17, 0, 1).getTime();
    const firstOnDayOne = row(
      send({
        id: "day-one-peer",
        receiver: "agent-a",
        status: "completed",
        receipt: null,
        startedAt: dayOne,
      }),
    );
    const secondOnDayTwo = row(
      send({
        id: "day-two-peer",
        receiver: "agent-b",
        status: "completed",
        receipt: null,
        startedAt: dayTwo,
      }),
      send({
        id: "day-two-bubble",
        receiver: COURIER_PERSON_RECIPIENT,
        status: "completed",
        receipt: null,
        startedAt: dayTwo,
      }),
    );
    const messages = [firstOnDayOne, secondOnDayTwo];
    const divided = joinCourierLinesAcrossRows(
      projectCourierTranscript({
        messages,
        judgingApprovalIds: new Set(),
        exchangePeers: peers,
      }),
      courierRowsAdjacent(messages, null, NO_EXCHANGE_PEERS),
    );
    expect(divided).toHaveLength(2);
    const firstDayLine = divided[0];
    const secondDayLine = divided[1];
    if (
      firstDayLine.role === "assistant" &&
      secondDayLine.role === "assistant"
    ) {
      expect(courierExchangeOf(firstDayLine.segments[0])?.peers).toEqual([
        "chat-a",
      ]);
      expect(courierExchangeOf(secondDayLine.segments[0])?.peers).toEqual([
        "chat-b",
      ]);
    }
  });

  it("keeps an exchange apart when a turn opens one day and ends after midnight", () => {
    const dayOne = new Date(2026, 11, 16, 23, 59).getTime();
    const dayTwo = new Date(2026, 11, 17, 0, 1).getTime();
    const turn = {
      ...row(
        send({
          id: "before-midnight-bubble",
          receiver: COURIER_PERSON_RECIPIENT,
          status: "completed",
          receipt: null,
          startedAt: dayOne,
        }),
        send({
          id: "after-midnight-send",
          receiver: "agent-a",
          status: "completed",
          receipt: null,
          startedAt: dayTwo,
        }),
      ),
      id: "crossing-turn",
    };
    const incoming = received("after-midnight-received", "agent-a", dayTwo + 1);
    const messages = [turn, incoming];
    const joined = joinRows(messages, () => true);
    expect(joined).toHaveLength(2);
    expect(joined.map((item) => item.id)).toEqual([turn.id, incoming.id]);
    if (joined[0]?.role !== "assistant")
      throw new Error("crossing turn is missing");
    const lastTurnSegment = segmentAt(joined[0], joined[0].segments.length - 1);
    expect(courierExchangeOf(lastTurnSegment)?.direction).toBe("sent");
    const receivedLine = joined.at(1);
    if (receivedLine === undefined) throw new Error("received line is missing");
    expect(courierExchangeOf(receivedLine)?.direction).toBe("received");

    const rows = transcriptListRows({
      window: null,
      rendered: joined,
      splitLongTurns: true,
      oldHistory: null,
    });
    const marks = courierThreadMarks(rows, marksContext);
    expect(marks.dayBefore.has(incoming.id)).toBe(true);
  });

  it("keeps a received line apart from a turn whose first bubble is on the next day", () => {
    const dayOne = new Date(2026, 11, 16, 23, 58).getTime();
    const dayTwo = new Date(2026, 11, 17, 0, 1).getTime();
    const incoming = received("before-midnight-received", "agent-a", dayOne);
    const turn = {
      ...row(
        send({
          id: "before-midnight-send",
          receiver: "agent-a",
          status: "completed",
          receipt: null,
          startedAt: dayOne + 1,
        }),
        send({
          id: "after-midnight-bubble",
          receiver: COURIER_PERSON_RECIPIENT,
          status: "completed",
          receipt: null,
          startedAt: dayTwo,
        }),
      ),
      id: "next-day-turn",
    };
    const joined = joinRows([incoming, turn], () => true);
    expect(joined).toHaveLength(2);
    expect(joined.map((item) => item.id)).toEqual([incoming.id, turn.id]);
    const receivedLine = joined.at(0);
    if (receivedLine === undefined) throw new Error("received line is missing");
    expect(courierExchangeOf(receivedLine)?.direction).toBe("received");
    if (joined[1]?.role !== "assistant")
      throw new Error("next-day turn is missing");
    expect(courierExchangeOf(segmentAt(joined[1], 0))?.direction).toBe("sent");
  });

  it("joins across a loaded skeleton row onto the newest turn", () => {
    const earlier = {
      ...row(
        send({
          id: "earlier",
          receiver: "agent-a",
          status: "completed",
          receipt: null,
          startedAt: 10,
        }),
      ),
      id: "earlier-row",
    };
    const hiddenMiddle = {
      ...makeMessage(2, "user"),
      id: "middle-worker-row",
      agentSenderInfo: {
        agentId: "worker",
        senderTitle: null,
        expectReply: false,
        responseId: null,
      },
    };
    const later = {
      ...row(
        send({
          id: "later",
          receiver: "agent-b",
          status: "completed",
          receipt: null,
          startedAt: 11,
        }),
        send({
          id: "later-bubble",
          receiver: COURIER_PERSON_RECIPIENT,
          status: "completed",
          receipt: null,
          startedAt: 12,
        }),
      ),
      id: "later-row",
    };
    const messages = [earlier, later];
    const skeleton = [earlier, hiddenMiddle, later].map((message) => ({
      rowId: message.id,
      createdAt: message.createdAt,
      role: message.role,
      byteLength: 1,
      bodyDigest: "digest",
    }));
    const window = {
      ...emptyTranscriptWindow(),
      rowCount: skeleton.length,
      skeleton,
    };
    const projected = projectCourierTranscript({
      messages,
      judgingApprovalIds: new Set(),
      exchangePeers: peers,
    });
    const unjoined = joinCourierLinesAcrossRows(
      projected,
      courierRowsAdjacent(messages, window, NO_EXCHANGE_PEERS),
    );
    expect(unjoined).toHaveLength(2);
    const loadedMessages = [earlier, hiddenMiddle, later];
    const loadedProjection = projectCourierTranscript({
      messages: loadedMessages,
      judgingApprovalIds: new Set(),
      exchangePeers: peers,
    });
    const joined = joinCourierLinesAcrossRows(
      loadedProjection,
      courierRowsAdjacent(loadedMessages, window, NO_EXCHANGE_PEERS),
    );
    expect(joined).toHaveLength(1);
    const joinedLine = joined[0];
    expect(joinedLine.role).toBe("assistant");
    if (joinedLine.role === "assistant") {
      expect(joinedLine.id).toBe(later.id);
      expect(joinedLine.segments.map(({ id }) => id)).toEqual([
        "later",
        "later-bubble",
      ]);
      expect(courierExchangeOf(joinedLine.segments[0])?.peers).toEqual([
        "chat-a",
        "chat-b",
      ]);
    }
  });

  it("joins alternating received and sent rows onto the newest row", () => {
    const first = received("received-first", "agent-a", 3);
    const messages = [
      first,
      {
        ...row(
          send({
            id: "sent-1",
            receiver: "agent-a",
            status: "completed",
            receipt: null,
            startedAt: 4,
          }),
        ),
        id: "sent-row-1",
      },
      received("received-second", "agent-a", 5),
      {
        ...row(
          send({
            id: "sent-2",
            receiver: "agent-a",
            status: "completed",
            receipt: null,
            startedAt: 6,
          }),
        ),
        id: "sent-row-2",
      },
    ];
    const joined = joinRows(messages, () => true);
    expect(joined).toHaveLength(1);
    const firstJoined = joined.at(0);
    if (firstJoined === undefined) throw new Error("joined line is missing");
    expect(firstJoined.id).toBe("sent-row-2");
    if (firstJoined.role !== "assistant")
      throw new Error("newest send row is missing");
    const line = courierExchangeOf(firstJoined.segments[0]);
    expect(line).toEqual({
      direction: "both",
      peers: ["chat-a"],
      messages: 4,
      failed: 0,
      failedPeers: [],
      messageId: first.id,
      receiptPeer: { agentId: "agent-a", direction: "received" },
    });
  });

  it("joins a received row after a turn ending in a peer send onto the received row", () => {
    const turn = {
      ...row(
        send({
          id: "bubble",
          receiver: COURIER_PERSON_RECIPIENT,
          status: "completed",
          receipt: null,
          startedAt: 10,
        }),
        send({
          id: "sent",
          receiver: "agent-a",
          status: "completed",
          receipt: null,
          startedAt: 11,
        }),
      ),
      id: "turn-with-last-line",
    };
    const joined = joinRows(
      [turn, received("incoming", "agent-a", 12)],
      () => true,
    );
    expect(joined).toHaveLength(2);
    expect(joined[0]?.id).toBe(turn.id);
    expect(joined[1]?.id).toBe("incoming");
    if (joined[1]?.role !== "user") throw new Error("received row is missing");
    expect(joined[0]?.role).toBe("assistant");
    if (joined[0]?.role !== "assistant") throw new Error("turn is missing");
    expect(joined[0].segments.map(({ id }) => id)).toEqual(["bubble"]);
    const line = courierExchangeOf(joined[1]);
    expect(line).toMatchObject({
      direction: "both",
      peers: ["chat-a"],
      messages: 2,
    });
  });

  it("moves a leading send and the received line onto the newest turn", () => {
    const first = received("incoming", "agent-a", 10);
    const turn = {
      ...row(
        send({
          id: "sent",
          receiver: "agent-a",
          status: "completed",
          receipt: null,
          startedAt: 11,
        }),
        send({
          id: "bubble",
          receiver: COURIER_PERSON_RECIPIENT,
          status: "completed",
          receipt: null,
          startedAt: 12,
        }),
      ),
      id: "turn-with-bubble",
    };
    const joined = joinRows([first, turn], () => true);
    expect(joined.map(({ id }) => id)).toEqual([turn.id]);
    if (joined[0]?.role !== "assistant")
      throw new Error("newest turn is missing");
    expect(courierExchangeOf(joined[0].segments[0])?.direction).toBe("both");
    expect(joined[0].segments.map(({ id }) => id)).toEqual(["sent", "bubble"]);
  });

  it("keeps exchange runs apart across a bubble, a local day, or a non-adjacent row", () => {
    const makeLine = (id: string, at: number, receiver: string) => ({
      ...row(
        send({
          id,
          receiver,
          status: "completed",
          receipt: null,
          startedAt: at,
        }),
      ),
      id: `${id}-row`,
    });
    const bubble = {
      ...row(
        send({
          id: "between-bubble",
          receiver: COURIER_PERSON_RECIPIENT,
          status: "completed",
          receipt: null,
          startedAt: 2,
        }),
      ),
      id: "bubble-row",
    };
    expect(
      joinRows(
        [
          makeLine("before", 1, "agent-a"),
          bubble,
          makeLine("after", 3, "agent-a"),
        ],
        () => true,
      ),
    ).toHaveLength(3);

    const late = new Date(2026, 11, 17, 0, 1).getTime();
    const early = new Date(2026, 11, 16, 23, 59).getTime();
    expect(
      joinRows(
        [
          makeLine("day-before", early, "agent-a"),
          makeLine("day-after", late, "agent-a"),
        ],
        () => true,
      ),
    ).toHaveLength(2);
    expect(
      joinRows(
        [
          makeLine("unloaded-before", 1, "agent-a"),
          makeLine("unloaded-after", 2, "agent-a"),
        ],
        () => false,
      ),
    ).toHaveLength(2);
  });

  it("keeps opposite directions to different peers apart and joins same-direction peers without a count", () => {
    const opposite = joinRows(
      [
        received("incoming-a", "agent-a", 1),
        {
          ...row(
            send({
              id: "sent-b",
              receiver: "agent-b",
              status: "completed",
              receipt: null,
              startedAt: 2,
            }),
          ),
          id: "sent-b-row",
        },
      ],
      () => true,
    );
    expect(opposite).toHaveLength(2);

    const sameWay = joinRows(
      [
        {
          ...row(
            send({
              id: "sent-a",
              receiver: "agent-a",
              status: "completed",
              receipt: null,
              startedAt: 1,
            }),
          ),
          id: "sent-a-row",
        },
        {
          ...row(
            send({
              id: "sent-b",
              receiver: "agent-b",
              status: "completed",
              receipt: null,
              startedAt: 2,
            }),
          ),
          id: "sent-b-row",
        },
      ],
      () => true,
    );
    expect(sameWay).toHaveLength(1);
    const sameWayTurn = sameWay.at(0);
    if (sameWayTurn?.role !== "assistant")
      throw new Error("joined turn is missing");
    const firstSegment = sameWayTurn.segments.at(0);
    if (firstSegment === undefined)
      throw new Error("joined exchange line is missing");
    const line = courierExchangeOf(firstSegment);
    expect(line).toMatchObject({
      direction: "sent",
      peers: ["chat-a", "chat-b"],
      messages: 2,
    });
  });

  it("joins a settled request card, send and received line while retaining the card", () => {
    const question = askingRow(
      "request-turn",
      "request-id",
      settlement({ outcome: "allowedOnce", by: "host" }),
    );
    const requestCard = question.segments.at(0);
    if (requestCard?.kind !== "approval")
      throw new Error("settled request card fixture is missing");
    const turn = {
      ...question,
      id: "request-turn",
      segments: [
        { ...requestCard, decision: { approved: true, reason: null } },
        send({
          id: "after-request-card",
          receiver: "agent-a",
          status: "completed",
          receipt: null,
          startedAt: 2,
        }),
      ],
    };
    const joined = joinRows(
      [turn, received("incoming", "agent-a", 3)],
      () => true,
    );
    expect(joined).toHaveLength(2);
    const cardRow = joined.at(0);
    const exchangeRow = joined.at(1);
    if (cardRow?.role !== "assistant" || exchangeRow?.role !== "user")
      throw new Error("joined card and received rows are missing");
    expect(cardRow.id).toBe(turn.id);
    expect(cardRow.segments.map(({ kind }) => kind)).toEqual(["approval"]);
    expect(exchangeRow.id).toBe("incoming");
    expect(courierExchangeOf(exchangeRow)).toMatchObject({
      direction: "both",
      peers: ["chat-a"],
      messages: 2,
    });
  });

  it("joins a decided approval with a received line and keeps its card time above it", () => {
    const card = {
      id: "approval",
      kind: "approval",
      toolName: "bash",
      description: "Run command",
      inputSummary: "run command",
      inputDetail: null,
      decision: { approved: true, reason: null },
    } as const;
    const turn = {
      ...row(
        card,
        send({
          id: "after-card",
          receiver: "agent-a",
          status: "completed",
          receipt: null,
          startedAt: 2,
        }),
      ),
      id: "card-turn",
    };
    const joined = joinRows(
      [turn, received("incoming", "agent-a", 3)],
      () => true,
    );
    expect(joined).toHaveLength(2);
    const cardRow = joined.at(0);
    const exchangeRow = joined.at(1);
    if (cardRow?.role !== "assistant" || exchangeRow?.role !== "user")
      throw new Error("joined card and received rows are missing");
    expect(cardRow.id).toBe(turn.id);
    expect(cardRow.segments.map(({ id }) => id)).toEqual(["approval"]);
    expect(courierExchangeOf(exchangeRow)).toMatchObject({
      direction: "both",
      messages: 2,
    });

    const listRows = transcriptListRows({
      window: null,
      rendered: joined,
      splitLongTurns: true,
      oldHistory: null,
    });
    const marks = courierThreadMarks(listRows, marksContext);
    expect(marks.cardRunTime.has(cardRow.id)).toBe(true);
    expect(listRows[0]?.key).toBe(cardRow.id);
    expect(listRows[1]?.key).toBe(exchangeRow.id);
  });

  it("caches unchanged inputs and keeps the newest row through append and paging", () => {
    const r1 = received("r1", "agent-a", 1);
    const r2 = {
      ...row(
        send({
          id: "s2",
          receiver: "agent-a",
          status: "completed",
          receipt: null,
          startedAt: 2,
        }),
      ),
      id: "r2",
    };
    const r3 = received("r3", "agent-a", 3);
    const r4 = {
      ...row(
        send({
          id: "s4",
          receiver: "agent-a",
          status: "completed",
          receipt: null,
          startedAt: 4,
        }),
      ),
      id: "r4",
    };
    const firstInput = [r1, r2, r3];
    const first = joinRows(firstInput, () => true);
    const stable = joinRows(firstInput, () => true);
    expect(stable[0]).toBe(first[0]);
    expect(first[0]?.id).toBe(r3.id);

    const appendedInput = [r1, r2, r3, r4];
    const appended = joinRows(appendedInput, () => true);
    expect(appended).toHaveLength(1);
    expect(appended[0]?.id).toBe(r4.id);
    const appendedLine = appended.at(0);
    if (appendedLine === undefined) throw new Error("appended line is missing");
    if (appendedLine.role !== "assistant")
      throw new Error("newest appended turn is missing");
    expect(courierExchangeOf(segmentAt(appendedLine, 0))?.messages).toBe(4);

    const older = received("r0", "agent-a", 0);
    const pageIn = joinRows([r2, r3, r4], () => true);
    expect(pageIn).toHaveLength(1);
    const paged = joinRows([older, r2, r3, r4], () => true);
    expect(paged).toHaveLength(1);
    expect(paged[0]?.id).toBe(r4.id);
    expect(paged[0]?.id).toBe(pageIn[0]?.id);
  });

  it("rechecks a growing sent-peer set after received lines combine", () => {
    const firstTurn = {
      ...row(
        send({
          id: "send-a",
          receiver: "agent-a",
          status: "completed",
          receipt: null,
          startedAt: 1,
        }),
        send({
          id: "send-b",
          receiver: "agent-b",
          status: "completed",
          receipt: null,
          startedAt: 2,
        }),
      ),
      id: "send-run",
    };
    const lastReceived = received("received-a", "agent-a", 4);
    const joined = joinRows(
      [firstTurn, received("received-b", "agent-b", 3), lastReceived],
      () => true,
    );
    expect(joined).toHaveLength(1);
    expect(joined[0]?.id).toBe(lastReceived.id);
    const lineRow = joined.at(0);
    if (lineRow === undefined)
      throw new Error("joined exchange row is missing");
    const line = courierExchangeOf(lineRow);
    expect(line).toMatchObject({
      direction: "both",
      peers: ["chat-a", "chat-b"],
      messages: 4,
    });
    if (line === null) throw new Error("joined exchange is missing");
    expect(exchangeLineWords(line)).toEqual({
      before: "Exchanged messages with",
      after: null,
    });
  });

  it("rechecks a growing received-peer set before turns send to those peers", () => {
    const lastTurn = {
      ...row(
        send({
          id: "send-a",
          receiver: "agent-a",
          status: "completed",
          receipt: null,
          startedAt: 4,
        }),
      ),
      id: "send-a-row",
    };
    const joined = joinRows(
      [
        received("received-a", "agent-a", 1),
        received("received-b", "agent-b", 2),
        {
          ...row(
            send({
              id: "send-b",
              receiver: "agent-b",
              status: "completed",
              receipt: null,
              startedAt: 3,
            }),
          ),
          id: "send-b-row",
        },
        lastTurn,
      ],
      () => true,
    );
    expect(joined).toHaveLength(1);
    expect(joined[0]?.id).toBe(lastTurn.id);
    if (joined[0]?.role !== "assistant")
      throw new Error("newest turn is missing");
    expect(courierExchangeOf(segmentAt(joined[0], 0))).toMatchObject({
      direction: "both",
      peers: ["chat-a", "chat-b"],
      messages: 4,
      messageId: "received-a",
    });
  });

  it("joins an unindexed live append after loaded rows and rejects missing bodies", () => {
    const r0 = received("r0", "agent-a", 1);
    const r1 = {
      ...row(
        send({
          id: "s1",
          receiver: "agent-a",
          status: "completed",
          receipt: null,
          startedAt: 2,
        }),
      ),
      id: "r1",
    };
    const r2 = received("r2", "agent-a", 3);
    const r3 = {
      ...row(
        send({
          id: "s3",
          receiver: "agent-a",
          status: "completed",
          receipt: null,
          startedAt: 4,
        }),
      ),
      id: "r3",
    };
    const indexed = [r0, r1, r2];
    const skeleton = indexed.map((message) => ({
      rowId: message.id,
      createdAt: message.createdAt,
      role: message.role,
      byteLength: 1,
      bodyDigest: message.id,
    }));
    const window = { ...emptyTranscriptWindow(), rowCount: 3, skeleton };
    const adjacent = courierRowsAdjacent(indexed, window, NO_EXCHANGE_PEERS);
    expect(adjacent(r2, r3)).toBe(true);
    expect(adjacent(r3, r0)).toBe(false);
    expect(
      courierRowsAdjacent([r0, r2], window, NO_EXCHANGE_PEERS)(r0, r3),
    ).toBe(false);

    const joined = joinRows([r0, r1, r2, r3], adjacent);
    expect(joined).toHaveLength(1);
    expect(joined[0]?.id).toBe(r3.id);
    const newestLine = joined.at(0);
    if (newestLine === undefined)
      throw new Error("live exchange line is missing");
    if (newestLine.role !== "assistant")
      throw new Error("live appended turn is missing");
    expect(courierExchangeOf(segmentAt(newestLine, 0))).toMatchObject({
      direction: "both",
      messages: 4,
      messageId: "r0",
    });
  });

  it("cancels document changes before joining the exchange line", () => {
    const created = {
      ...row(operation("D", "create", 1)),
      id: "create-document",
    };
    const deleteAndSend = {
      ...row(
        operation("D", "delete", 2),
        send({
          id: "send-a",
          receiver: "agent-a",
          status: "completed",
          receipt: null,
          startedAt: 3,
        }),
      ),
      id: "delete-and-send",
    };
    const firstReceived = received("received-first", "agent-a", 0);
    const joined = joinRows(
      [firstReceived, created, deleteAndSend],
      () => true,
    );
    expect(joined).toHaveLength(1);
    expect(joined[0]?.id).toBe(deleteAndSend.id);
    const newestLine = joined.at(0);
    if (newestLine === undefined)
      throw new Error("joined exchange line is missing");
    if (newestLine.role !== "assistant")
      throw new Error("newest send turn is missing");
    expect(courierExchangeOf(segmentAt(newestLine, 0))).toMatchObject({
      direction: "both",
      peers: ["chat-a"],
      messages: 2,
    });

    const control = joinRows(
      [
        received("received-control", "agent-a", 0),
        created,
        {
          ...row(
            send({
              id: "only-send",
              receiver: "agent-a",
              status: "completed",
              receipt: null,
              startedAt: 3,
            }),
          ),
          id: "only-send-row",
        },
      ],
      () => true,
    );
    const exchangeLines = control.filter(
      (item) =>
        courierExchangeOf(item) !== null ||
        item.segments.some((segment) => courierExchangeOf(segment) !== null),
    );
    expect(exchangeLines).toHaveLength(2);
    expect(
      control.some((item) =>
        item.segments.some((segment) => courierDocumentsOf(segment) !== null),
      ),
    ).toBe(true);
  });

  it("keeps the run a turn of only sends ended when its line joins the next turn", () => {
    const card = {
      id: "approval",
      kind: "approval",
      toolName: "bash",
      description: "Run command",
      inputSummary: "run command",
      inputDetail: null,
      decision: { approved: true, reason: null },
    } as const;
    const peerSend = (id: string, receiver: string, at: number) =>
      send({ id, receiver, status: "completed", receipt: null, startedAt: at });
    const nextTurn = {
      ...row(
        peerSend("next-send", "agent-b", 3),
        peerSend("next-bubble", COURIER_PERSON_RECIPIENT, 4),
      ),
      id: "next-turn",
      createdAt: 3,
    };
    const marksOf = (rendered: ReadonlyArray<ChatMessage>) =>
      courierThreadMarks(
        transcriptListRows({
          window: null,
          rendered,
          splitLongTurns: true,
          oldHistory: null,
        }),
        marksContext,
      );
    // A turn of nothing but a send stands between runs, so the card before
    // it shows its time; a send at the end of the card's own turn does not.
    for (const rows of [
      [
        { ...row(card), id: "card-turn", createdAt: 1 },
        { ...row(peerSend("only-send", "agent-a", 2)), id: "send-turn" },
        nextTurn,
      ],
      [
        {
          ...row(card, peerSend("card-send", "agent-a", 2)),
          id: "card-turn",
          createdAt: 1,
        },
        nextTurn,
      ],
    ]) {
      const projected = projectRows(rows);
      const joined = joinCourierLinesAcrossRows(projected, () => true);
      expect(joined.map(({ id }) => id)).toEqual(["card-turn", "next-turn"]);
      const unjoined = marksOf(
        joinCourierLinesAcrossRows(projected, () => false),
      );
      const marks = marksOf(joined);
      expect(marks.cardRunTime.get("card-turn")).toEqual(
        unjoined.cardRunTime.get("card-turn"),
      );
      expect(marks.afterRunEnd.has("next-turn")).toBe(
        unjoined.afterRunEnd.has(rows.length === 3 ? "send-turn" : "next-turn"),
      );
    }
  });

  it("keeps a day line between lines when the document rows between them cancel out", () => {
    const at = (day: number, hour: number, minute: number) =>
      new Date(2026, 11, day, hour, minute).getTime();
    const created = {
      ...row(operation("D", "create", at(17, 0, 1))),
      id: "create-row",
      createdAt: at(17, 0, 1),
    };
    const deleted = {
      ...row(operation("D", "delete", at(17, 0, 2))),
      id: "delete-row",
      createdAt: at(17, 0, 2),
    };
    const sendRow = {
      ...row(
        send({
          id: "after-midnight-send",
          receiver: "agent-a",
          status: "completed",
          receipt: null,
          startedAt: at(17, 0, 3),
        }),
      ),
      id: "send-row",
      createdAt: at(17, 0, 3),
    };
    const joined = joinRows(
      [
        received("before-midnight", "agent-a", at(16, 23, 59)),
        created,
        deleted,
        sendRow,
      ],
      () => true,
    );
    expect(joined.map(({ id }) => id)).toEqual(["before-midnight", "send-row"]);
    const marks = courierThreadMarks(
      transcriptListRows({
        window: null,
        rendered: joined,
        splitLongTurns: true,
        oldHistory: null,
      }),
      marksContext,
    );
    expect(marks.dayBefore.has("send-row")).toBe(true);
  });

  it("joins sends a cancelled document leaves next to each other on two turns", () => {
    const peerSend = (id: string, at: number) =>
      send({
        id,
        receiver: "agent-a",
        status: "completed",
        receipt: null,
        startedAt: at,
      });
    const bubble = send({
      id: "bubble",
      receiver: COURIER_PERSON_RECIPIENT,
      status: "completed",
      receipt: null,
      startedAt: 5,
    });
    const first = {
      ...row(peerSend("first-send", 1), operation("D", "create", 2)),
      id: "first-turn",
    };
    const joined = joinRows(
      [
        first,
        {
          ...row(
            operation("D", "delete", 3),
            peerSend("second-send", 4),
            bubble,
          ),
          id: "second-turn",
        },
      ],
      () => true,
    );
    expect(joined.map(({ id }) => id)).toEqual(["second-turn"]);
    const turn = joined.at(0);
    if (turn?.role !== "assistant") throw new Error("joined turn is missing");
    expect(courierExchangeOf(segmentAt(turn, 0))).toMatchObject({
      direction: "sent",
      peers: ["chat-a"],
      messages: 2,
    });

    // A document still shown between the sends keeps them apart.
    const kept = joinRows(
      [
        first,
        {
          ...row(
            operation("D", "update", 3),
            peerSend("second-send", 4),
            bubble,
          ),
          id: "second-turn",
        },
      ],
      () => true,
    );
    expect(kept.map(({ id }) => id)).toEqual(["first-turn", "second-turn"]);
  });
});
