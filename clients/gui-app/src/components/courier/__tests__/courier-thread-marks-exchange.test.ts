import { describe, expect, it } from "vitest";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { courierExchangeOf } from "@/components/courier/courier-bot-exchanges";
import {
  joinCourierLinesAcrossRows,
  projectCourierTranscript,
} from "@/components/courier/courier-transcript-projection";
import {
  courierSegmentKey,
  courierThreadMarks,
} from "@/components/courier/courier-thread-marks";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import type { ChatMessage, ToolSegment } from "@/stores/composer/chat-store";

const AT = new Date(2026, 11, 16, 9).getTime();
function send(receiver: string, startedAt: number): ToolSegment {
  return {
    id: "line",
    kind: "tool",
    toolName: "mcp__traycer_a2a__traycer_send_message",
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: {
      receiverAgentId: receiver,
      message: "hello",
      responseId: "r",
      expectReply: false,
    },
    managedCommand: null,
    agentMessageReceipt:
      receiver === COURIER_PERSON_RECIPIENT
        ? null
        : { receiverAgentId: receiver, messageId: "receipt" },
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
    startedAt,
    durationMs: null,
    parentId: null,
  };
}
function rows(messages: ChatMessage[], peers: ReadonlyMap<string, string>) {
  const projected = projectCourierTranscript({
    messages,
    judgingApprovalIds: new Set(),
    exchangePeers: peers,
  });
  return transcriptListRows({
    window: null,
    rendered: projected,
    splitLongTurns: true,
    oldHistory: null,
  });
}
const context = {
  now: AT,
  unseen: { after: AT, upTo: AT + 10 },
  greetedAt: null,
  teamChat: true,
  group: true,
  authors: null,
  viewerUserId: null,
  ownerUserId: null,
};

describe("courierThreadMarks exchange lines", () => {
  it("counts each send by its own time while keeping the displayed clock in order", () => {
    const turn = {
      ...makeMessageAt(1, "assistant", AT),
      completedAt: AT + 20,
      segments: [
        { ...send(COURIER_PERSON_RECIPIENT, AT), id: "seen" },
        { ...send(COURIER_PERSON_RECIPIENT, AT + 11), id: "later" },
        { ...send(COURIER_PERSON_RECIPIENT, AT + 10), id: "reply" },
      ],
    };
    const marks = courierThreadMarks(rows([turn], new Map()), context);
    expect(marks.unreadCount).toBe(1);
    expect(marks.unreadFrom).toBe("message-1");
    expect(
      marks.botBubbleTime.get(courierSegmentKey(turn.id, "reply"))?.at,
    ).toBe(AT + 11);
  });

  it("opens no run and marks no unseen line-only turn", () => {
    const turn = {
      ...makeMessageAt(1, "assistant", AT),
      completedAt: AT + 1,
      segments: [send("peer-agent", AT + 1)],
    };
    const projected = rows([turn], new Map([["peer-agent", "peer"]]));
    const marks = courierThreadMarks(projected, context);
    expect(marks.cardRunTime.has(turn.id)).toBe(false);
    expect(marks.authorStart.has(turn.id)).toBe(false);
    expect(marks.unreadFrom).toBeNull();
  });

  it("keeps the bubble part key and unread marks stable with a leading line", () => {
    const teammate = {
      ...makeMessageAt(0, "user", AT),
      senderUserId: "teammate",
    };
    const turn = {
      ...makeMessageAt(1, "assistant", AT),
      completedAt: AT + 10,
      segments: [
        send("peer-agent", AT + 1),
        { ...send(COURIER_PERSON_RECIPIENT, AT + 2), id: "bubble" },
      ],
    };
    const withoutLine = rows([teammate, turn], new Map());
    const withLine = rows([teammate, turn], new Map([["peer-agent", "peer"]]));
    expect(withLine.map((row) => row.key)).toEqual(["message-0", "message-1"]);
    expect(withoutLine.map((row) => row.key)).toEqual(
      withLine.map((row) => row.key),
    );
    const marks = courierThreadMarks(withLine, context);
    expect(marks.unreadFrom).toBe("message-1");
    expect(marks.authorStart.has("message-1")).toBe(true);
    const control = courierThreadMarks(withoutLine, context);
    expect(control.unreadFrom).toBe("message-1");
    expect(control.authorStart.has("message-1")).toBe(true);
    const line = withLine[1];
    if (line.kind === "hydrated" && line.model.role === "assistant") {
      expect(courierExchangeOf(line.model.segments[0])).not.toBeNull();
      expect(
        marks.botBubbleTime.has(courierSegmentKey(line.model.id, "bubble")),
      ).toBe(true);
    }
  });

  it("labels the post-midnight bubble from its own time with or without a line", () => {
    const beforeMidnight = new Date(2026, 11, 16, 23, 59).getTime();
    const afterMidnight = new Date(2026, 11, 17, 0, 1).getTime();
    const previous = {
      ...makeMessageAt(0, "assistant", beforeMidnight),
      completedAt: beforeMidnight,
      segments: [
        {
          ...send(COURIER_PERSON_RECIPIENT, beforeMidnight),
          id: "previous-bubble",
        },
      ],
    };
    const turn = {
      ...makeMessageAt(1, "assistant", beforeMidnight),
      completedAt: afterMidnight,
      segments: [
        send("peer-agent", afterMidnight),
        { ...send(COURIER_PERSON_RECIPIENT, afterMidnight), id: "bubble" },
      ],
    };
    const withLine = rows([previous, turn], new Map([["peer-agent", "peer"]]));
    const withoutLine = rows([previous, turn], new Map());
    const today = new Date(2026, 11, 17, 10).getTime();
    const marks = courierThreadMarks(withLine, {
      ...context,
      now: today,
      unseen: null,
    });
    const control = courierThreadMarks(withoutLine, {
      ...context,
      now: today,
      unseen: null,
    });
    expect(marks.dayBefore.get("message-1")).toBe("Today");
    expect(control.dayBefore.get("message-1")).toBe("Today");
    const markedTurn = withLine[1];
    expect(
      markedTurn.kind === "hydrated" && markedTurn.model.role === "assistant"
        ? courierExchangeOf(markedTurn.model.segments[0])
        : null,
    ).not.toBeNull();
    expect(
      marks.botBubbleTime.get(courierSegmentKey(turn.id, "bubble"))?.at,
    ).toBe(afterMidnight);

    const beforeBubbleMidnight = new Date(2026, 11, 16, 23, 59).getTime();
    const crossingTurn = {
      ...makeMessageAt(2, "assistant", beforeBubbleMidnight),
      completedAt: afterMidnight,
      segments: [
        send("peer-agent", beforeBubbleMidnight),
        {
          ...send(COURIER_PERSON_RECIPIENT, afterMidnight),
          id: "crossing-bubble",
        },
      ],
    };
    const crossingRows = rows(
      [crossingTurn],
      new Map([["peer-agent", "peer"]]),
    );
    const crossingMarks = courierThreadMarks(crossingRows, {
      ...context,
      now: today,
      unseen: null,
    });
    expect(crossingMarks.dayBefore.get(crossingTurn.id)).toBe("Today");
    expect(
      crossingMarks.botBubbleTime.get(
        courierSegmentKey(crossingTurn.id, "crossing-bubble"),
      )?.at,
    ).toBe(afterMidnight);
  });

  it("ends the run on the received row that holds the merged line", () => {
    const sentThenReceived = {
      ...makeMessageAt(1, "assistant", AT),
      completedAt: AT + 10,
      segments: [
        { ...send(COURIER_PERSON_RECIPIENT, AT + 1), id: "before-line" },
        { ...send("peer-agent", AT + 2), id: "last-line" },
      ],
    };
    const received = {
      ...makeMessageAt(2, "user", AT + 3),
      agentSenderInfo: {
        agentId: "peer-agent",
        senderTitle: "Peer bot",
        expectReply: false,
        responseId: null,
      },
    };
    const nextTurn = {
      ...makeMessageAt(3, "assistant", AT + 4),
      completedAt: AT + 5,
      segments: [
        { ...send(COURIER_PERSON_RECIPIENT, AT + 5), id: "next-bubble" },
      ],
    };
    const messages = [sentThenReceived, received, nextTurn];
    const projected = projectCourierTranscript({
      messages,
      judgingApprovalIds: new Set(),
      exchangePeers: new Map([["peer-agent", "peer-chat"]]),
    });
    const joinedRows = transcriptListRows({
      window: null,
      rendered: joinCourierLinesAcrossRows(projected, () => true),
      splitLongTurns: true,
      oldHistory: null,
    });
    const sentTurn = joinedRows[0];
    const receivedLine = joinedRows[1];
    if (sentTurn.kind !== "hydrated" || sentTurn.model.role !== "assistant") {
      throw new Error("the sending turn is missing");
    }
    if (
      receivedLine.kind !== "hydrated" ||
      receivedLine.model.role !== "user"
    ) {
      throw new Error("received line row is missing");
    }
    expect(courierExchangeOf(receivedLine.model)).toMatchObject({
      direction: "both",
      messages: 2,
    });
    const marks = courierThreadMarks(joinedRows, context);
    const nextRow = joinedRows.at(-1);
    if (nextRow === undefined) throw new Error("the next turn is missing");
    expect(marks.afterRunEnd.has(receivedLine.key)).toBe(true);
    expect(marks.authorStart.has(nextRow.key)).toBe(true);
  });

  it("keeps run marks off the second bubble part when a received line joins", () => {
    const firstTurn = {
      ...makeMessageAt(1, "assistant", AT),
      completedAt: AT + 10,
      segments: [
        { ...send(COURIER_PERSON_RECIPIENT, AT + 1), id: "bubble-one" },
        { ...send(COURIER_PERSON_RECIPIENT, AT + 2), id: "bubble-two" },
        { ...send("peer-agent", AT + 3), id: "send-peer" },
      ],
    };
    const received = {
      ...makeMessageAt(2, "user", AT + 4),
      agentSenderInfo: {
        agentId: "peer-agent",
        senderTitle: "Peer bot",
        expectReply: false,
        responseId: null,
      },
    };
    const nextTurn = {
      ...makeMessageAt(3, "assistant", AT + 5),
      completedAt: AT + 6,
      segments: [
        { ...send(COURIER_PERSON_RECIPIENT, AT + 6), id: "next-bubble" },
      ],
    };
    const messages = [firstTurn, received, nextTurn];
    const projected = projectCourierTranscript({
      messages,
      judgingApprovalIds: new Set(),
      exchangePeers: new Map([["peer-agent", "peer-chat"]]),
    });
    const joined = joinCourierLinesAcrossRows(projected, () => true);
    const unjoined = joinCourierLinesAcrossRows(projected, () => false);
    const listRows = (rendered: ReadonlyArray<ChatMessage>) =>
      transcriptListRows({
        window: null,
        rendered,
        splitLongTurns: true,
        oldHistory: null,
      });
    const joinedRows = listRows(joined);
    const unjoinedRows = listRows(unjoined);
    const joinedMarks = courierThreadMarks(joinedRows, context);
    const unjoinedMarks = courierThreadMarks(unjoinedRows, context);
    const unjoinedKeys = new Set(unjoinedRows.map(({ key }) => key));
    const sharedKeys = joinedRows
      .map(({ key }) => key)
      .filter((key) => unjoinedKeys.has(key));

    for (const key of sharedKeys) {
      expect(joinedMarks.afterRunEnd.has(key)).toBe(
        unjoinedMarks.afterRunEnd.has(key),
      );
      expect(joinedMarks.authorStart.has(key)).toBe(
        unjoinedMarks.authorStart.has(key),
      );
      expect(joinedMarks.cardRunTime.get(key)).toBe(
        unjoinedMarks.cardRunTime.get(key),
      );
    }
    const secondBubblePart = joinedRows.find(
      (row) =>
        row.kind === "hydrated" &&
        row.model.segments.some(({ id }) => id === "bubble-two"),
    );
    if (secondBubblePart === undefined)
      throw new Error("second bubble part is missing");
    expect(joinedMarks.afterRunEnd.has(secondBubblePart.key)).toBe(false);
  });
});
