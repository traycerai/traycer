import { describe, expect, it } from "vitest";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { courierExchangeOf } from "@/components/courier/courier-bot-exchanges";
import {
  courierRowsAdjacent,
  joinCourierLinesAcrossRows,
  projectCourierTranscript,
} from "@/components/courier/courier-transcript-projection";
import type { ChatMessage, ToolSegment } from "@/stores/composer/chat-store";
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
function row(...segments: ToolSegment[]): ChatMessage {
  return { ...makeMessage(1, "assistant"), segments, completedAt: 2 };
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
  it("keeps only clean peer sends and drops workers, errors and running sends", () => {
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
            id: "error",
            receiver: "agent-a",
            status: "errored",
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

  it("joins peer lines across hidden worker rows on the first turn, but leaves later bubbles in place", () => {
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
      courierRowsAdjacent([first, worker, second], null),
    );
    expect(joined).toHaveLength(2);
    const firstLine = joined[0];
    const laterBubble = joined[1];
    expect(firstLine.role).toBe("assistant");
    expect(laterBubble.role).toBe("assistant");
    if (firstLine.role === "assistant" && laterBubble.role === "assistant") {
      expect(firstLine.id).toBe(first.id);
      expect(firstLine.segments.map((segment) => segment.id)).toEqual([
        "first-bubble",
        "first-peer",
      ]);
      expect(courierExchangeOf(firstLine.segments[1])?.peers).toEqual([
        "chat-a",
        "chat-b",
      ]);
      expect(laterBubble.id).toBe(second.id);
      expect(laterBubble.segments.map((segment) => segment.id)).toEqual([
        "second-bubble",
      ]);
    }
  });

  it("joins a later turn of only lines into the first turn's line", () => {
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
      courierRowsAdjacent(messages, null),
    );
    expect(only).toHaveLength(1);
    const onlyLine = only[0];
    if (onlyLine.role === "assistant") {
      expect(onlyLine.id).toBe(first.id);
      expect(courierExchangeOf(onlyLine.segments[1])?.peers).toEqual([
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
      courierRowsAdjacent(messages, null),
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

  it("does not join across an unloaded skeleton row, but joins once it is loaded", () => {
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
      courierRowsAdjacent(messages, window),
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
      courierRowsAdjacent(loadedMessages, window),
    );
    expect(joined).toHaveLength(2);
    const joinedLine = joined[0];
    expect(joinedLine.role).toBe("assistant");
    if (joinedLine.role === "assistant") {
      expect(courierExchangeOf(joinedLine.segments[0])?.peers).toEqual([
        "chat-a",
        "chat-b",
      ]);
    }
  });
});
