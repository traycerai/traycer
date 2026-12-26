import { describe, expect, it } from "vitest";
import {
  isUnreadLineSeen,
  markUnreadLineSeen,
} from "@/components/chat/seen-unread-reply";
import {
  DAY_ONE,
  asListed,
  drawRun,
  issueRow,
  marksSince,
  ownerRow,
  reply,
  turn,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import { event } from "@/components/courier/__tests__/courier-webhook-folds-support";
import type { CourierUnreadLine } from "@/components/courier/courier-thread-provider";
import type {
  BotSend,
  TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";

function rowsOf(...keys: readonly string[]): readonly TranscriptListRow[] {
  return keys.map((key, ordinal) => ({
    kind: "placeholder",
    key,
    ordinal,
    entry: null,
    provenance: "index",
  }));
}

/** A provisional line at `reply`, drawn at the row `rowKey` names. */
function lineAt(
  showing: CourierUnreadLine["showing"],
  rowKey: string,
  reply: BotSend,
): CourierUnreadLine {
  return {
    showing,
    rowKey,
    count: 1,
    more: true,
    pending: false,
    hasDayHeading: false,
    target: null,
    loadedReply: reply,
  };
}

const first: BotSend = { blockId: "a:tool", at: 10, rowKey: "a" };
const second: BotSend = { blockId: "b:tool", at: 20, rowKey: "b" };
const detailed = rowsOf("work-1", "work-2", "issue", "a", "b");

describe("isUnreadLineSeen", () => {
  it.each([
    { name: "in one order", at: 20 },
    { name: "at one time", at: 10 },
    { name: "after the clock was set back", at: 5 },
  ])("tells an earlier reply from a later one sent $name", ({ at }) => {
    const showing = { after: 0, openedAt: 30 };
    const later = { ...second, at };
    markUnreadLineSeen(lineAt(showing, "b", later), detailed);
    expect(isUnreadLineSeen(lineAt(showing, "a", first), detailed)).toBe(false);

    markUnreadLineSeen(lineAt(showing, "a", first), detailed);
    expect(isUnreadLineSeen(lineAt(showing, "b", later), detailed)).toBe(true);
  });

  it("does not take a reply seen under a closed fold for one at the fold's place", () => {
    const showing = { after: 0, openedAt: 30 };
    markUnreadLineSeen(lineAt(showing, "issue", second), detailed);

    expect(isUnreadLineSeen(lineAt(showing, "a", first), detailed)).toBe(false);
    expect(isUnreadLineSeen(lineAt(showing, "b", second), detailed)).toBe(true);
  });

  it.each([
    { name: "a closed fold hides the seen reply's row", hidden: first },
    { name: "both are of one row", hidden: { ...first, rowKey: "b" } },
  ])("does not take a reply for a later one when $name", ({ hidden }) => {
    const showing = { after: 0, openedAt: 30 };
    markUnreadLineSeen(lineAt(showing, "issue", hidden), detailed);

    expect(
      isUnreadLineSeen(lineAt(showing, "b", second), rowsOf("issue", "b")),
    ).toBe(false);
  });

  it("takes every reply a closed fold covers as seen with its line", () => {
    const { rows } = drawRun(
      [
        issueRow("first", DAY_ONE, "CHECKOUT-1"),
        issueRow("second", DAY_ONE + 1, "CHECKOUT-1"),
        turn("t1", DAY_ONE + 10, [
          reply("to-second", DAY_ONE + 20, "second"),
          reply("to-first", DAY_ONE + 30, "first"),
        ]),
        ownerRow("later", DAY_ONE + 100),
      ],
      {
        events: [
          event("turn.started", "t1", null, DAY_ONE + 10),
          event("turn.completed", "t1", null, DAY_ONE + 40),
        ],
        activeTurn: null,
      },
      [],
      asListed,
    );
    const { unreadFrom, unreadReply } = marksSince(rows, DAY_ONE);
    if (unreadFrom === null || unreadReply === null)
      throw new Error("Expected a line at the closed fold");
    const line = lineAt({ after: 0, openedAt: 30 }, unreadFrom, unreadReply);
    markUnreadLineSeen(line, rows);

    const named = (firstBlockId: string): CourierUnreadLine => ({
      ...line,
      target: {
        count: 2,
        firstRowId: "assistant:t1",
        firstBlockId,
        ordinal: 2,
      },
    });
    // The fold lists its replies by issue, the host by when they were sent.
    expect(unreadReply.blockId).toBe("to-first");
    expect(isUnreadLineSeen(named("to-second"), rows)).toBe(true);
    expect(isUnreadLineSeen(named("another"), rows)).toBe(false);
  });
});
