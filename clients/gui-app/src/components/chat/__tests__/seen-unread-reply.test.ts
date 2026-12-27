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

  it("acknowledges only the revealed note, never a line or closed conversation", () => {
    const run = {
      events: [
        event("turn.started", "t1", "first", DAY_ONE + 10),
        event("turn.completed", "t1", null, DAY_ONE + 40),
      ],
      activeTurn: null,
    };
    const messages = [
      issueRow("first", DAY_ONE, "CHECKOUT-1"),
      turn("t1", DAY_ONE + 10, [
        { ...reply("note", DAY_ONE + 20, "first"), reading: "skippable" },
      ]),
    ];
    const closed = drawRun(messages, run, [], asListed);
    const target = closed.targets.get("note");
    if (!target) throw new Error("Expected a folded note");
    const showing = { after: DAY_ONE, openedAt: DAY_ONE + 40 };
    const { unreadReply } = marksSince(closed.rows, DAY_ONE);
    if (!unreadReply) throw new Error("Expected an unread reply");
    const line = lineAt(showing, target.line, unreadReply);
    for (const drawn of [
      closed,
      drawRun(messages, run, [target.line], asListed),
    ]) {
      markUnreadLineSeen(line, drawn.rows);
      expect(isUnreadLineSeen(line, drawn.rows)).toBe(false);
    }
    const { rows } = drawRun(
      messages,
      run,
      [target.line, target.conversation],
      asListed,
    );
    const revealed = { ...line, rowKey: target.key };
    markUnreadLineSeen(revealed, rows);
    expect(isUnreadLineSeen(line, rows)).toBe(true);
    expect(
      isUnreadLineSeen(
        {
          ...line,
          target: {
            count: 2,
            firstRowId: "assistant:t1",
            firstBlockId: "other",
            ordinal: 1,
          },
        },
        rows,
      ),
    ).toBe(false);
  });
});
