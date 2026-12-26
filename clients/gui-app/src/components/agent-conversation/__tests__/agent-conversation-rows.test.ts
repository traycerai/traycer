import { describe, expect, it } from "vitest";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import { agentConversation } from "@/components/agent-conversation/agent-conversation-rows";

function event(
  id: number,
  senderAgentId: string,
  receiverAgentId: string,
  overrides: Partial<CommGraphEvent>,
): CommGraphEvent {
  return {
    hostId: "host",
    id,
    kind: "a2a_message",
    timestamp: id,
    senderAgentId,
    receiverAgentId,
    responseId: null,
    inReplyTo: null,
    expectReply: false,
    messageText: `message ${id}`,
    noticeReason: null,
    originKind: "gui_message",
    originChatId: receiverAgentId,
    originRefId: `receipt-${id}`,
    peerEpicId: null,
    ...overrides,
  };
}

describe("agentConversation", () => {
  it("keeps both directions between the selected chats and threads in order", () => {
    const events = [
      event(1, "launch", "changelog", {}),
      event(2, "changelog-thread", "launch", {}),
      event(3, "worker", "launch", {}),
      event(4, "launch", "unrelated", {}),
      event(5, "launch", "feed-thread", {}),
      event(6, "changelog", "launch", {}),
      event(7, "launch", "changelog", { kind: "a2a_notice" }),
    ];

    const result = agentConversation(
      events,
      {
        a: new Set(["launch", "launch-thread"]),
        b: new Set(["changelog", "changelog-thread", "feed-thread"]),
      },
      null,
    );

    const messages = result.rows.map((row) => {
      const segment = row.segments[0];
      if (segment.kind !== "tool") return null;
      return segment.agentMessageSend?.message ?? null;
    });
    expect(messages).toEqual([
      "message 1",
      "message 2",
      "message 5",
      "message 6",
    ]);
    expect([...result.authors.values()]).toEqual([
      "launch",
      "changelog-thread",
      "launch",
      "changelog",
    ]);
    expect(result.rowByMessageId.get("receipt-2")).toBe(result.rows[1].id);
  });

  it("reads by the time each message was sent, whatever order the log holds them in", () => {
    const result = agentConversation(
      [
        event(1, "launch", "changelog", { timestamp: 30 }),
        event(2, "changelog", "launch", { timestamp: 10 }),
        event(3, "launch", "changelog", { timestamp: 20 }),
      ],
      { a: new Set(["launch"]), b: new Set(["changelog"]) },
      null,
    );

    expect([...result.rowByMessageId.keys()]).toEqual([
      "receipt-2",
      "receipt-3",
      "receipt-1",
    ]);
    expect([...result.authors.values()]).toEqual([
      "changelog",
      "launch",
      "launch",
    ]);
  });

  it("indexes the delivered row by the log's origin reference id", () => {
    const result = agentConversation(
      [event(1, "launch", "changelog", { originRefId: "received-message" })],
      { a: new Set(["launch"]), b: new Set(["changelog"]) },
      null,
    );

    expect(result.rowByMessageId.get("received-message")).toBe(
      result.rows[0].id,
    );
  });

  it("reuses the full result for unrelated traffic and retains rows around a late insert", () => {
    const sides = {
      a: new Set(["launch", "launch-thread"]),
      b: new Set(["changelog", "changelog-thread"]),
    };
    const older = event(2, "launch", "changelog", {});
    const newer = event(3, "changelog-thread", "launch", {});
    const previous = agentConversation([older, newer], sides, null);
    const unrelated = event(4, "worker", "launch", {});
    expect(agentConversation([older, newer, unrelated], sides, previous)).toBe(
      previous,
    );

    const late = event(1, "launch-thread", "changelog", {});
    const withLateHistory = agentConversation(
      [late, older, newer, unrelated],
      sides,
      previous,
    );
    expect(withLateHistory.rows).toHaveLength(3);
    expect(withLateHistory.rows[1]).toBe(previous.rows[0]);
    expect(withLateHistory.rows[2]).toBe(previous.rows[1]);
  });

  it("keeps a bot and its own thread exact while thread pairs are symmetric", () => {
    const bot = event(1, "launch-thread", "changelog", {});
    const listedOther = event(2, "launch-other-thread", "changelog", {});
    const pair = agentConversation(
      [bot, listedOther],
      {
        a: new Set(["launch", "launch-thread"]),
        b: new Set(["changelog"]),
      },
      null,
    );
    expect(pair.rows).toHaveLength(1);

    const ownThreadPair = agentConversation(
      [
        event(3, "launch", "launch-thread", {}),
        event(4, "launch-thread", "launch", {}),
      ],
      { a: new Set(["launch"]), b: new Set(["launch-thread"]) },
      null,
    );
    expect(ownThreadPair.rows).toHaveLength(2);
  });
});
