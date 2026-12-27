import { describe, expect, it } from "vitest";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import { UnreadReplyWalk } from "@traycer/protocol/persistence/chat-transcript/unread-replies";
import {
  DAY_ONE,
  DAY_TWO,
  asListed,
  drawRun,
  type Drawn,
  issueRow,
  marksSince,
  outsideRow,
  ownerRow,
  posted,
  priya,
  reply,
  turn,
  unreadSince,
  words,
  type ContentBlock,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import { foldOutsideActivity } from "@/components/courier/courier-outside-folds";
import { skeletonEntry } from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { unreadMarks } from "@/components/courier/unread-reply";
import { event } from "@/components/courier/__tests__/courier-webhook-folds-support";

const at = DAY_ONE + 20;
const recovered: ContentBlock = {
  type: "text",
  blockId: "send",
  status: "completed",
  timestamp: at,
  text: "Recovered",
  providerNotice: null,
  externalReply: { sendId: "recovery", status: "posted" },
};

describe("unread replies in the loaded conversation and chat.unreadReplies", () => {
  it.each([
    {
      name: "a reply to the person",
      outside: null,
      block: reply("send", at, null),
      count: 1,
    },
    {
      name: "a Slack post",
      outside: null,
      block: posted("send", at, null),
      count: 0,
    },
    { name: "a recovered reply", outside: null, block: recovered, count: 1 },
    {
      name: "a reply to the person about an outside message",
      outside: issueRow("ask", DAY_ONE, "CHECKOUT-1"),
      block: reply("send", at, "ask"),
      count: 1,
    },
    {
      name: "a reply under the second occurrence of the same issue",
      outside: issueRow("ask", DAY_ONE, "CHECKOUT-1"),
      earlier: [
        issueRow("earlier", DAY_ONE - 20, "CHECKOUT-1"),
        turn("t0", DAY_ONE - 10, [reply("seen", DAY_ONE - 10, "earlier")]),
      ],
      block: reply("send", at, "ask"),
      count: 1,
    },
    {
      name: "a post answering an outside message",
      outside: outsideRow(priya("ask", DAY_ONE)),
      block: posted("send", at, "ask"),
      count: 0,
    },
    {
      name: "words never posted",
      outside: outsideRow(priya("ask", DAY_ONE)),
      block: words("send", at, "ask"),
      count: 0,
    },
  ])("agrees about $name", ({ outside, earlier, block, count }) => {
    const messages = [
      ...(outside === null ? [] : [outside]),
      turn("t1", DAY_ONE + 10, [block]),
      ownerRow("later", DAY_ONE + 100),
    ];
    const events = [
      event("turn.started", "t1", null, DAY_ONE + 10),
      event("turn.completed", "t1", null, DAY_ONE + 30),
    ];
    const rows = projectTranscriptRows({
      messages,
      events,
      activeTurnId: null,
      chatId: "chat",
    });
    const walk = new UnreadReplyWalk({ after: DAY_ONE, upTo: DAY_TWO });
    walk.add({ messages, events, rows, reduced: false });
    const result = walk.finish();
    expect(result).toEqual({
      count,
      firstRowId: count === 1 ? "assistant:t1" : null,
      firstBlockId: count === 1 ? "send" : null,
    });
    if (result === null) throw new Error("Expected a complete turn");
    const drawn = drawRun(
      earlier ? [...earlier, ...messages] : messages,
      { events, activeTurn: null },
      [],
      asListed,
    );
    expect(unreadSince(drawn.rows, DAY_ONE)).toEqual({
      count: result.count,
      from: result.firstRowId,
    });
    expect(marksSince(drawn.rows, DAY_ONE).unreadReply?.blockId ?? null).toBe(
      result.firstBlockId,
    );
    expect(unreadMarks(result, drawn.rows, drawn.closedOver)).toEqual({
      unreadCount: result.count,
      unreadFrom: result.firstRowId,
      unreadMore: false,
    });
  });

  it("keeps the counted reply on the heading while its expanded conversation is still loading", () => {
    const firstRowId = "assistant:pending";
    const entry: RowSkeletonEntry = {
      ...skeletonEntry(firstRowId),
      outside: { kind: "work", outsideOnly: true, target: "ask" },
    };
    const project = (opened: ReadonlySet<string>) =>
      foldOutsideActivity({
        skeleton: [entry],
        rows: [
          {
            kind: "placeholder",
            key: firstRowId,
            entry,
            ordinal: 0,
            provenance: "index",
          },
        ],
        turnEvents: new Map(),
        opened,
      });
    const closed = project(new Set());
    const target = closed.targets.get(firstRowId);
    if (!target) throw new Error("Expected an indexed conversation");
    const expanded = project(new Set([target.line, target.conversation]));
    const answer = { count: 1, firstRowId, firstBlockId: "waiting" };
    expect(
      unreadMarks(answer, expanded.rows, expanded.closedOver).unreadFrom,
    ).toBe(target.line);
  });

  it("keeps New on the first personal reply when a later folded send reuses its block id", () => {
    const messages = [
      ownerRow("mine", at),
      turn("direct", at + 1, [reply("dup", at + 1, null)]),
      outsideRow(priya("ask", at + 2)),
      turn("external", at + 3, [
        { ...reply("dup", at + 3, "ask"), reading: "skippable" },
      ]),
    ];
    const events = [
      event("turn.started", "direct", "mine", at),
      event("turn.completed", "direct", null, at + 1),
      event("turn.started", "external", "ask", at + 2),
      event("turn.completed", "external", null, at + 4),
    ];
    const { rows, closedOver } = drawRun(
      messages,
      { events, activeTurn: null },
      [],
      asListed,
    );
    const answer = {
      count: 2,
      firstRowId: "assistant:direct",
      firstBlockId: "dup",
    };
    expect(unreadMarks(answer, rows, closedOver).unreadFrom).toBe(
      "assistant:direct",
    );
    expect(
      unreadMarks(
        { ...answer, count: 1, firstRowId: "assistant:external" },
        rows,
        closedOver,
      ).unreadFrom,
    ).toBe(rows[2].key);
  });

  it("places New at the second hidden note across an important reply, then at the revealed piece", () => {
    const messages = [
      issueRow("ask", DAY_ONE, "CHECKOUT-1"),
      turn("t1", DAY_ONE + 1, [
        { ...reply("first", DAY_ONE + 2, "ask"), reading: "skippable" },
        reply("important", DAY_ONE + 3, "ask"),
        { ...reply("second", DAY_ONE + 4, "ask"), reading: "skippable" },
      ]),
    ];
    const run = {
      events: [
        event("turn.started", "t1", "ask", DAY_ONE + 1),
        event("turn.completed", "t1", null, DAY_ONE + 10),
      ],
      activeTurn: null,
    };
    const closed = drawRun(messages, run, [], asListed);
    const second = closed.targets.get("second");
    if (!second) throw new Error("Expected a second hidden note");
    expect(second.line).not.toBe(closed.targets.get("first")?.line);
    const answer = {
      count: 1,
      firstRowId: "assistant:t1",
      firstBlockId: "second",
    };
    const check = (drawn: Drawn, expected: string): void => {
      expect(unreadMarks(answer, drawn.rows, drawn.closedOver).unreadFrom).toBe(
        expected,
      );
      expect(unreadSince(drawn.rows, DAY_ONE + 3)).toEqual({
        count: 1,
        from: expected,
      });
    };
    check(closed, second.line);
    check(drawRun(messages, run, [second.line], asListed), second.line);
    check(
      drawRun(messages, run, [second.line, second.conversation], asListed),
      second.key,
    );
  });
});
