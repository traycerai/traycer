import { describe, expect, it } from "vitest";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { courierExchangeOf } from "@/components/courier/courier-bot-exchanges";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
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
  group: true,
  authors: null,
  viewerUserId: null,
  ownerUserId: null,
};

describe("courierThreadMarks exchange lines", () => {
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
});
