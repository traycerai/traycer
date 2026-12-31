import { describe, expect, it, vi } from "vitest";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { requestAnswerMessageId } from "@/components/chat/segments/use-request-session";
import {
  computeStableTranscriptListRows,
  EMPTY_STABLE_TRANSCRIPT_LIST_ROWS_STATE,
  type StableTranscriptListRowsState,
} from "@/components/chat/chat-stable-rows";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import {
  courierExchangeOf,
  NO_EXCHANGE_PEERS,
} from "@/components/courier/courier-bot-exchanges";
import { courierThreadSummary } from "@/components/courier/courier-thread-summary";
import {
  requestAnswerPlacements,
  withoutHiddenRequestAnswers,
} from "@/components/chat/segments/request-answer-links";
import {
  answerRow,
  askingRow,
} from "@/components/chat/__tests__/request-answer-fixtures";
import { settlement } from "@/stores/chats/__tests__/request-test-support";
import {
  courierRowsAdjacent,
  joinCourierLinesAcrossRows,
  projectCourierTranscript,
} from "@/components/courier/courier-transcript-projection";
import {
  emptyTranscriptWindow,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import {
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import type { ChatMessage, ToolSegment } from "@/stores/composer/chat-store";

const PEERS = new Map([
  ["peer-agent-a", "chat-a"],
  ["peer-agent-b", "chat-b"],
  ["receiver-agent", "chat-receiver"],
]);

function incoming(id: string, agentId: string): ChatMessage {
  return {
    ...makeMessage(1, "user"),
    id,
    content: `from ${agentId}`,
    agentSenderInfo: {
      agentId,
      senderTitle: agentId,
      expectReply: false,
      responseId: null,
    },
  };
}

function sendSegment(): ToolSegment {
  return {
    id: "send-peer",
    kind: "tool",
    toolName: "mcp__traycer_a2a__traycer_send_message",
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: {
      receiverAgentId: "receiver-agent",
      message: "hello",
      responseId: "send-response",
      expectReply: false,
    },
    managedCommand: null,
    agentMessageReceipt: {
      receiverAgentId: "receiver-agent",
      messageId: "send-receipt",
    },
    agentMessageDelivery: null,
    botSendReceipt: null,
    status: "completed",
    isStreaming: false,
    endState: null,
    stopped: false,
    progress: null,
    backgroundOutput: null,
    backgroundTask: false,
    imageResults: [],
    artifact: null,
    mcpApp: null,
    feedbackDraft: null,
    startedAt: 1,
    durationMs: null,
    parentId: null,
  };
}

function project(
  messages: ReadonlyArray<ChatMessage>,
  exchangePeers: ReadonlyMap<string, string>,
): ReadonlyArray<ChatMessage> {
  return projectCourierTranscript({
    messages,
    judgingApprovalIds: new Set(),
    exchangePeers,
  });
}

function join(
  messages: ReadonlyArray<ChatMessage>,
  exchangePeers: ReadonlyMap<string, string>,
  window: TranscriptWindow | null,
): ReadonlyArray<ChatMessage> {
  return joinCourierLinesAcrossRows(
    projectCourierTranscript({
      messages,
      judgingApprovalIds: new Set(),
      exchangePeers,
    }),
    courierRowsAdjacent(messages, window, NO_EXCHANGE_PEERS),
  );
}

function receivedPeers(
  row: ChatMessage | undefined,
): ReadonlyArray<string> | null {
  const exchange = row === undefined ? null : courierExchangeOf(row);
  return exchange?.direction === "received" ? exchange.peers : null;
}

function stableRows(
  rows: ReadonlyArray<ChatMessage>,
  previous: StableTranscriptListRowsState,
): StableTranscriptListRowsState {
  const joined = joinCourierLinesAcrossRows(rows, () => true);
  return computeStableTranscriptListRows(
    transcriptListRows({
      window: null,
      rendered: joined,
      splitLongTurns: true,
      oldHistory: null,
    }),
    previous,
  );
}

describe("received courier exchange line projection", () => {
  it("joins peer rows after a hidden host answer is removed", () => {
    const asked = askingRow(
      "host-permission",
      "host-request",
      settlement({ outcome: "allowedOnce", by: "host" }),
    );
    const messages = [
      {
        ...asked,
        segments: asked.segments.map((segment) =>
          segment.kind === "approval"
            ? { ...segment, decision: { approved: true, reason: null } }
            : segment,
        ),
      },
      incoming("peer-a", "peer-agent-a"),
      answerRow("host-request", null),
      incoming("peer-b", "peer-agent-b"),
    ];
    const placements = requestAnswerPlacements(messages, null);
    expect(placements.get("host-request")).toBe("hidden");
    const projected = projectCourierTranscript({
      messages,
      judgingApprovalIds: new Set(),
      exchangePeers: PEERS,
    });
    const joinedTooEarly = joinCourierLinesAcrossRows(
      projected,
      courierRowsAdjacent(projected, null, NO_EXCHANGE_PEERS),
    );
    expect(
      withoutHiddenRequestAnswers(joinedTooEarly, placements).filter(
        (row) => receivedPeers(row) !== null,
      ),
    ).toHaveLength(2);
    const visible = withoutHiddenRequestAnswers(projected, placements);
    const drawn = joinCourierLinesAcrossRows(
      visible,
      courierRowsAdjacent(visible, null, NO_EXCHANGE_PEERS),
    );
    const lines = drawn.filter((row) => receivedPeers(row) !== null);

    expect(lines).toHaveLength(1);
    expect(receivedPeers(lines[0])).toEqual(["chat-a", "chat-b"]);
  });

  it("checks adjacent pairs from the preceding received row", () => {
    const messages = [
      incoming("one", "peer-agent-a"),
      incoming("two", "peer-agent-b"),
      incoming("three", "receiver-agent"),
    ];
    const projected = project(messages, PEERS);
    const checked: Array<readonly [string, string]> = [];

    joinCourierLinesAcrossRows(projected, (earlier, later) => {
      checked.push([earlier.id, later.id]);
      return true;
    });

    expect(checked).toEqual([
      ["one", "two"],
      ["two", "three"],
    ]);
  });

  it("answers consecutive skeleton ordinals without scanning loaded rows", () => {
    const first = incoming("first", "peer-agent-a");
    const second = incoming("second", "peer-agent-b");
    const messages = [first, second];
    const loadedRowsScan = vi.spyOn(messages, "map");
    const window = {
      ...emptyTranscriptWindow(),
      rowCount: 2,
      skeleton: [first, second].map((message) => ({
        rowId: message.id,
        createdAt: message.createdAt,
        role: message.role,
        byteLength: 1,
        bodyDigest: "digest",
      })),
    };

    expect(
      courierRowsAdjacent(messages, window, NO_EXCHANGE_PEERS)(first, second),
    ).toBe(true);
    expect(loadedRowsScan).not.toHaveBeenCalled();
    loadedRowsScan.mockRestore();
  });

  // The index streams from the oldest row, so on opening a chat it reaches
  // the rows on screen last.
  it("joins the loaded newest rows before the index reaches them", () => {
    const ids = ["row-7", "row-8", "row-9"];
    const messages = ids.map((id) => incoming(id, "peer-agent-a"));
    const lineCount = (
      loaded: ReadonlyArray<ChatMessage>,
      indexed: number,
    ): number =>
      join(
        loaded,
        PEERS,
        windowOf({
          rowCount: 10,
          spans: [span(7, ids)],
          skeleton: Array.from({ length: indexed }, (_, ordinal) =>
            skeletonEntry(`row-${String(ordinal)}`),
          ),
          skeletonComplete: indexed === 10,
          invalidated: false,
        }),
      ).length;

    expect(
      [0, 4, 8, 10].map((indexed) => lineCount(messages, indexed)),
    ).toEqual([1, 1, 1, 1]);
    // A row between them that is not held keeps them apart as before.
    expect(lineCount([messages[0], messages[2]], 0)).toBe(2);
  });

  it("keeps loaded rows apart while rows between their blocks are not loaded", () => {
    const first = incoming("row-2", "peer-agent-a");
    const second = incoming("row-8", "peer-agent-a");
    const window = windowOf({
      rowCount: 9,
      spans: [span(2, ["row-2"]), span(8, ["row-8"])],
      skeleton: [],
      skeletonComplete: false,
      invalidated: false,
    });

    expect(join([first, second], PEERS, window)).toHaveLength(2);
  });

  it("does not place a block's rows its host left unnamed", () => {
    const messages = [
      incoming("row-0", "peer-agent-a"),
      incoming("row-1", "peer-agent-a"),
    ];
    const window = windowOf({
      rowCount: 2,
      spans: [span(0, ["", ""])],
      skeleton: [],
      skeletonComplete: false,
      invalidated: false,
    });

    expect(join(messages, PEERS, window)).toHaveLength(2);
  });

  it("updates the stable line when a second sender arrives", () => {
    const a = incoming("received-a", "peer-agent-a");
    const b = incoming("received-b", "peer-agent-b");
    const onlyA = project([a], PEERS);
    const beforeArrival = stableRows(
      onlyA,
      EMPTY_STABLE_TRANSCRIPT_LIST_ROWS_STATE,
    );
    const afterArrival = stableRows(project([a, b], PEERS), beforeArrival);
    const arrived = afterArrival.result[0];
    if (arrived.kind !== "hydrated")
      throw new Error("received line was not hydrated");
    expect(courierExchangeOf(arrived.model)?.peers).toEqual([
      "chat-a",
      "chat-b",
    ]);
  });

  it("updates the stable line when a sender leaves the peer map", () => {
    const a = incoming("received-a", "peer-agent-a");
    const b = incoming("received-b", "peer-agent-b");
    const beforeRemoval = stableRows(
      project([a, b], PEERS),
      EMPTY_STABLE_TRANSCRIPT_LIST_ROWS_STATE,
    );
    const afterRemoval = stableRows(
      project([a, b], new Map([["peer-agent-a", "chat-a"]])),
      beforeRemoval,
    );
    const remaining = afterRemoval.result[0];
    if (remaining.kind !== "hydrated")
      throw new Error("received line was not hydrated");
    expect(courierExchangeOf(remaining.model)?.peers).toEqual(["chat-a"]);
  });

  it("keeps a peer row as a marked copy without marking the source", () => {
    const source = incoming("10", "peer-agent-a");
    const [shown] = project([source], PEERS);
    expect(shown).not.toBe(source);
    expect(receivedPeers(shown)).toEqual(["chat-a"]);
    expect(courierExchangeOf(source)).toBeNull();
    expect(source.content).toBe("from peer-agent-a");
  });

  it("drops workers and Traycer, but keeps a request answer unchanged", () => {
    expect(project([incoming("worker", "worker-agent")], PEERS)).toEqual([]);
    expect(
      project([incoming("traycer", TRAYCER_SYSTEM_SENDER_AGENT_ID)], PEERS),
    ).toEqual([]);
    const answer = {
      ...incoming(requestAnswerMessageId("request-1"), "peer-agent-a"),
    };
    expect(project([answer], PEERS)[0]).toBe(answer);
    expect(courierExchangeOf(answer)).toBeNull();
  });

  it("joins adjacent peer rows in order and removes the later row", () => {
    const source = [
      incoming("1", "peer-agent-a"),
      incoming("2", "peer-agent-b"),
    ];
    const [line] = join(source, PEERS, null);
    expect(join(source, PEERS, null)).toHaveLength(1);
    expect(line).not.toBe(source[0]);
    expect(receivedPeers(line)).toEqual(["chat-a", "chat-b"]);
  });

  it("splits received lines around a person's message", () => {
    const person = makeMessage(2, "user");
    const messages = [
      incoming("1", "peer-agent-a"),
      person,
      incoming("2", "peer-agent-b"),
    ];
    const shown = join(messages, PEERS, null);
    expect(shown).toHaveLength(3);
    expect(receivedPeers(shown[0])).toEqual(["chat-a"]);
    expect(shown[1]).toBe(person);
    expect(receivedPeers(shown[2])).toEqual(["chat-b"]);
  });

  it("does not join a received line to a sent line", () => {
    const assistant: ChatMessage = {
      ...makeMessage(1, "assistant"),
      segments: [sendSegment()],
      completedAt: 2,
    };
    const messages = [assistant, incoming("2", "peer-agent-a")];
    const [sent, received] = join(messages, PEERS, null);
    if (sent.role !== "assistant") {
      throw new Error("the sent peer message was not projected");
    }
    expect(courierExchangeOf(sent.segments[0])?.direction).toBe("sent");
    expect(receivedPeers(received)).toEqual(["chat-a"]);
  });

  it("reuses a joined row for identical input and reprojects changed peer classification", () => {
    const messages = [
      incoming("1", "peer-agent-a"),
      incoming("2", "peer-agent-b"),
    ];
    const first = join(messages, PEERS, null);
    expect(join(messages, PEERS, null)[0]).toBe(first[0]);
    const reprojected = join(
      messages,
      new Map([
        ["peer-agent-a", "renamed-chat"],
        ["peer-agent-b", "chat-b"],
      ]),
      null,
    );
    expect(reprojected[0]).not.toBe(first[0]);
    expect(receivedPeers(reprojected[0])).toEqual(["renamed-chat", "chat-b"]);
  });

  it("leaves received rows separate on different local days", () => {
    const beforeMidnight = new Date(2026, 11, 16, 23, 59).getTime();
    const afterMidnight = new Date(2026, 11, 17, 0, 1).getTime();
    const messages = [
      {
        ...incoming("before-midnight", "peer-agent-a"),
        sentAt: beforeMidnight,
      },
      { ...incoming("after-midnight", "peer-agent-b"), sentAt: afterMidnight },
    ];

    const joined = join(messages, PEERS, null);

    expect(joined).toHaveLength(2);
    expect(receivedPeers(joined[0])).toEqual(["chat-a"]);
    expect(receivedPeers(joined[1])).toEqual(["chat-b"]);
  });

  it("does not join received rows across an unloaded skeleton row", () => {
    const first = {
      ...incoming("received-first", "peer-agent-a"),
      id: "first-row",
    };
    const worker = {
      ...makeMessage(2, "user"),
      id: "worker-row",
      agentSenderInfo: {
        agentId: "worker-agent",
        senderTitle: null,
        expectReply: false,
        responseId: null,
      },
    };
    const second = {
      ...incoming("received-second", "peer-agent-b"),
      id: "second-row",
    };
    const loaded = [first, second];
    const skeleton = [first, worker, second].map((message) => ({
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

    expect(join(loaded, PEERS, window)).toHaveLength(2);
    expect(join([first, worker, second], PEERS, window)).toHaveLength(1);
  });

  it("does not count an incoming bot message in a thread summary", () => {
    const summary = courierThreadSummary(
      [incoming("1", "peer-agent-a")],
      new Set(),
      true,
    );
    expect(summary.count).toBe(0);
    expect(summary.newest).toBeNull();
  });
});
