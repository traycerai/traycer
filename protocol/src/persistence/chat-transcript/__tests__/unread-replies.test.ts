import { UNKNOWN_UNREAD_REPLIES } from "../../../host/agent/gui/subscribe-windowed";
import { describe, it, expect } from "vitest";
import { hostRpcRegistry } from "../../../host/registry";
import { projectTranscriptRows } from "../row-projection";
import { UnreadReplyWalk, type UnreadReplyTurn } from "../unread-replies";
import {
  assistantTurnWith,
  chat,
  eventOf,
  sendToPerson,
  steer,
  subagent,
  text,
  toolCall,
  type Block,
} from "./support/focused-records";

const interval = { after: 100, upTo: 160 };
const empty = { count: 0, firstRowId: null, firstBlockId: null };
function turn(
  key: string,
  start: number,
  end: number | null,
  blocks: readonly Block[],
): UnreadReplyTurn {
  const messages = [
    assistantTurnWith(blocks, key, {
      startedAt: start,
      timestamp: end ?? start,
    }),
  ];
  const events = [
    eventOf("turn.started", {
      turnId: key,
      eventId: "start-" + key,
      timestamp: start,
    }),
  ];
  if (end !== null)
    events.push(
      eventOf("turn.completed", {
        turnId: key,
        eventId: "end-" + key,
        timestamp: end,
      }),
    );
  return {
    messages,
    events,
    rows: projectTranscriptRows(chat(messages, events)),
    reduced: false,
  };
}
function send(blockId: string, startedAt: number) {
  return sendToPerson({ blockId, startedAt, timestamp: startedAt + 1 });
}

describe("chat.unreadReplies", () => {
  it("negotiates independently and separates unknown from an empty interval", () => {
    const method = hostRpcRegistry["chat.unreadReplies"];
    expect(method.degrade).toEqual({ kind: "unsupported" });
    const contract = method[1].versions[0].contract;
    expect(contract.schemaVersion).toEqual({ major: 1, minor: 0 });
    expect(
      contract.requestSchema.safeParse({
        epicId: "epic",
        chatId: "chat",
        ...interval,
      }).success,
    ).toBe(true);
    expect(contract.responseSchema.parse(UNKNOWN_UNREAD_REPLIES)).toEqual({
      ...empty,
      count: null,
    });
    expect(contract.responseSchema.parse(empty)).toEqual(empty);
    expect(
      contract.responseSchema.safeParse({ ...empty, count: 1 }).success,
    ).toBe(false);
    expect(hostRpcRegistry["chat.locateRow"][1].latestMinor).toBe(1);
  });
  it("counts several sends once across a page seam and points into the right slice", () => {
    const input = turn("t", 20, 200, [
      send("seen", 100),
      steer({}),
      send("first", 101),
      send("last", 160),
      send("late", 161),
    ]);
    const walk = new UnreadReplyWalk(interval);
    expect(walk.add(input)).toBe("continue");
    expect(walk.add(input)).toBe("continue");
    expect(walk.finish()).toEqual({
      count: 2,
      firstRowId: "assistant:t:part:1",
      firstBlockId: "first",
    });
  });
  it("uses the original block timestamp for an unstamped start and accepts external recovery text", () => {
    const walk = new UnreadReplyWalk(interval);
    walk.add(
      turn("t", 10, 170, [
        toolCall({}),
        text({ timestamp: 120 }),
        sendToPerson({ status: "errored", timestamp: 115 }),
        sendToPerson({ blockId: "reply", startedAt: null, timestamp: 120 }),
        text({
          timestamp: 130,
          externalReply: { sendId: "recovered", status: "posted" },
        }),
      ]),
    );
    expect(walk.finish()).toEqual({
      count: 2,
      firstRowId: "assistant:t",
      firstBlockId: "reply",
    });
  });
  it("counts a lifted send under the owning card even across a steer", () => {
    const input = turn("t", 10, 155, [
      subagent({ blockId: "card" }),
      steer({}),
      sendToPerson({ blockId: "child", parentBlockId: "card", timestamp: 110 }),
    ]);
    const walk = new UnreadReplyWalk(interval);
    walk.add(input);
    expect(walk.finish()).toEqual({
      count: 1,
      firstRowId: "assistant:t:part:0",
      firstBlockId: "child",
    });
  });
  it("places the same send with the private blocks missing from a reduced copy", () => {
    const full = turn("t", 10, 150, [
      text({ blockId: "private" }),
      send("reply", 140),
    ]);
    const reduced = turn("t", 10, 150, [send("reply", 140)]);
    const walk = new UnreadReplyWalk(interval);
    walk.add({ ...full, messages: reduced.messages, reduced: true });
    expect(walk.finish()).toEqual({
      count: 1,
      firstRowId: "assistant:t",
      firstBlockId: "reply",
    });
  });
  it("continues past a missing end, then stops at an actual end on the boundary", () => {
    const walk = new UnreadReplyWalk(interval);
    expect(walk.add(turn("c", 140, null, [send("latest", 150)]))).toBe(
      "continue",
    );
    expect(walk.add(turn("b", 105, null, [send("first", 115)]))).toBe(
      "continue",
    );
    expect(walk.add(turn("a", 10, 100, [send("old", 30)]))).toBe("done");
    expect(walk.finish()).toEqual({
      count: 2,
      firstRowId: "assistant:b",
      firstBlockId: "first",
    });
  });
  it.each([
    { interrupted: 125, restarted: 70, completed: 80, expected: "unknown" },
    { interrupted: 65, restarted: 70, completed: 130, expected: "continue" },
    { interrupted: 65, restarted: 70, completed: null, expected: "continue" },
  ])(
    "keeps evidence of rollback across a restart but drops the old cutoff ($interrupted, $completed)",
    ({ interrupted, restarted, completed, expected }) => {
      const input = turn("t", 50, null, [send("seen", 60)]);
      const events = [
        ...input.events,
        eventOf("turn.interrupted", {
          eventId: "pause",
          turnId: "t",
          timestamp: interrupted,
        }),
        eventOf("turn.started", {
          eventId: "resume",
          turnId: "t",
          timestamp: restarted,
        }),
      ];
      if (completed !== null)
        events.push(
          eventOf("turn.completed", {
            eventId: "end",
            turnId: "t",
            timestamp: completed,
          }),
        );
      const walk = new UnreadReplyWalk(interval);
      expect(walk.add({ ...input, events })).toBe(expected);
      expect(walk.finish()).toEqual(expected === "unknown" ? null : empty);
    },
  );

  it("refuses visible clock skew instead of returning a partial count", () => {
    const walk = new UnreadReplyWalk(interval);
    walk.add(turn("b", 110, 155, [send("late", 150)]));
    expect(walk.add(turn("a", 10, 125, [send("earlier", 120)]))).toBe(
      "unknown",
    );
    expect(walk.finish()).toBeNull();
  });
  it("documents the undercount when the clock rolled back before the oldest page read", () => {
    const earlier = turn("a", 10, 125, [send("hidden", 120)]);
    const page = [
      turn("c", 140, 155, [send("latest", 150)]),
      turn("b", 50, 80, [send("old", 60)]),
    ];
    const walk = new UnreadReplyWalk(interval);
    for (const input of page) if (walk.add(input) === "done") break;
    expect(walk.finish()?.count).toBe(1);
    // A is entirely outside the page. Its send also falls in the interval.
    const hidden = new UnreadReplyWalk(interval);
    hidden.add(earlier);
    expect(hidden.finish()?.count).toBe(1);
  });
});
