import { describe, expect, it } from "vitest";
import {
  courierThreadMarks,
  type CourierMarksContext,
} from "@/components/courier/courier-thread-marks";
import {
  DAY_ONE,
  asListed,
  draw,
  drawRun,
  issueRow,
  marksSince,
  outsideRow,
  posted,
  priya,
  reply,
  turn,
} from "./courier-outside-folds-support";
import { alert, event, requestRow } from "./courier-webhook-folds-support";

const PERSONAL_CHAT: CourierMarksContext = {
  now: DAY_ONE,
  unseen: null,
  greetedAt: null,
  teamChat: false,
  authors: null,
  viewerUserId: null,
  ownerUserId: null,
};

describe("courierThreadMarks around an activity line", () => {
  it("ends a run at the line, and starts another after its open conversation", () => {
    const messages = [
      turn("before", DAY_ONE, [reply("before-text", DAY_ONE, null)]),
      outsideRow(priya("arrival", DAY_ONE + 1)),
      turn("answer", DAY_ONE + 2, [
        posted("post", DAY_ONE + 2, "arrival"),
        reply("important", DAY_ONE + 3, "arrival"),
      ]),
    ];
    const closed = draw(messages, [], asListed);
    const post = closed.targets.get("post");
    if (!post) throw new Error("Expected an activity line");
    for (const drawn of [
      closed,
      draw(messages, [post.line, post.conversation], asListed),
    ]) {
      const marks = marksSince(drawn.rows, DAY_ONE - 1);
      expect(marks.afterRunEnd.has(post.line)).toBe(true);
      expect(marks.unreadCount).toBe(2);
      const after = drawn.rows.find(
        (row) =>
          row.kind === "hydrated" &&
          row.model.segments.some((segment) => segment.id === "important"),
      );
      if (!after) throw new Error("Expected the important send");
      expect(marks.authorStart.has(after.key)).toBe(true);
    }
  });

  it("counts adjacent revealed notes separately and retains the cold gap", () => {
    const messages = [
      outsideRow(priya("arrival", DAY_ONE)),
      turn("answer", DAY_ONE + 1, [
        { ...reply("note1", DAY_ONE + 2, "arrival"), reading: "skippable" },
        { ...reply("note2", DAY_ONE + 3, "arrival"), reading: "skippable" },
      ]),
    ];
    const run = {
      events: [
        event("turn.started", "answer", "arrival", DAY_ONE + 1),
        event("turn.completed", "answer", null, DAY_ONE + 4),
      ],
      activeTurn: null,
    };
    const folded = drawRun(messages, run, [], asListed);
    const target = folded.targets.get("note1");
    if (!target) throw new Error("Missing the first note");
    const open = drawRun(
      messages,
      run,
      [target.line, target.conversation],
      asListed,
    );
    const marks = marksSince(
      [
        {
          kind: "placeholder",
          ordinal: 0,
          entry: null,
          key: "gap",
          provenance: "index",
        },
        ...open.rows,
      ],
      DAY_ONE,
    );
    expect(marks).toMatchObject({
      unreadCount: 2,
      unreadMore: true,
      unreadFrom: target.key,
    });
  });

  it.each([
    {
      name: "message",
      arrival: outsideRow(priya("arrival", DAY_ONE)),
      group: true,
    },
    {
      name: "issue",
      arrival: issueRow("arrival", DAY_ONE, "CHECKOUT-1"),
      group: false,
    },
    {
      name: "webhook",
      arrival: requestRow(alert("arrival", DAY_ONE, "Disk full")),
      group: false,
    },
    {
      name: "reaction",
      arrival: outsideRow({
        ...priya("arrival", DAY_ONE),
        note: { kind: "reaction", emoji: "👍", removed: false },
      }),
      group: false,
    },
  ])(
    "keeps the group status of a $name across disclosure",
    ({ arrival, group }) => {
      const closed = draw([arrival], [], asListed);
      const target = closed.targets.get("arrival");
      if (!target) throw new Error("Missing the activity target");
      const open = draw(
        [arrival],
        [target.line, target.conversation],
        asListed,
      );
      for (const { rows } of [closed, open]) {
        expect(courierThreadMarks(rows, PERSONAL_CHAT).group).toBe(group);
      }
    },
  );
});
