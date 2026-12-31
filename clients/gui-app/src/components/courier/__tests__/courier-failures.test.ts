import { segmentKey, setSegmentSource } from "@/stores/chats/segment-block-ids";
import { describe, expect, it } from "vitest";
import {
  bubbleRow,
  proseRow,
} from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import { drawnChatBlock } from "@/components/chat/drawn-chat-block";
import {
  courierFailuresOf,
  failureAtEnd,
  failureRunWords,
  joinFailuresAcrossRows,
} from "@/components/courier/courier-failures";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  FAILED_AT,
  brokenTurn,
  errorId,
  failedRowAt,
  rateLimit,
  rateLimitedRows,
  settledRow,
} from "./courier-failure-fixtures";

const whole = () => true;

/** The ids of the errors each row's failures stand for, one list per row. */
function grouped(
  rows: ReadonlyArray<ChatMessage>,
): ReadonlyArray<ReadonlyArray<string>> {
  return rows.map((row) =>
    row.segments.flatMap((segment) =>
      segment.kind === "error"
        ? (courierFailuresOf(segment)?.map(({ error }) => error.id) ?? [
            segment.id,
          ])
        : [segment.id],
    ),
  );
}

function words(rows: ReadonlyArray<ChatMessage>) {
  const [error] = joinFailuresAcrossRows(rows, whole)[0].segments;
  if (error.kind !== "error") throw new Error("the run draws no error");
  return failureRunWords(courierFailuresOf(error) ?? []);
}

describe("joinFailuresAcrossRows", () => {
  it("draws eight failed turns as one, on the first one's row", () => {
    const rows = rateLimitedRows(1, [0, 14, 31, 47, 63, 80, 96, 113]).map(
      (row, index) => (index === 4 ? settledRow(row, 5) : row),
    );
    const joined = joinFailuresAcrossRows(rows, whole);

    expect(joined.map(({ id }) => id)).toEqual(["message-1"]);
    expect(grouped(joined)).toEqual([[1, 2, 3, 4, 5, 6, 7, 8].map(errorId)]);
    const [error] = joined[0].segments;
    const failures =
      error.kind === "error" ? (courierFailuresOf(error) ?? []) : [];
    expect(failures.map(({ settled }) => settled?.id ?? null)).toEqual([
      null,
      null,
      null,
      null,
      "notice-5",
      null,
      null,
      null,
    ]);
    // The newest one is what the card's buttons recover.
    expect(failures.at(-1)?.turnId).toBe("turn-8");
  });

  it("stays the same row while the same turns make the run", () => {
    const rows = rateLimitedRows(1, [0, 14]);
    const first = joinFailuresAcrossRows(rows, whole);
    expect(joinFailuresAcrossRows([...rows], whole)[0]).toBe(first[0]);

    const more = joinFailuresAcrossRows(
      [...rows, ...rateLimitedRows(3, [31])],
      whole,
    );

    expect(more.map(({ id }) => id)).toEqual(["message-1"]);
    expect(grouped(more)).toEqual([[1, 2, 3].map(errorId)]);
  });

  it("keeps what a turn said before its failure and after another's", () => {
    const [first, second, third] = rateLimitedRows(1, [0, 14, 31]);
    const [said] = proseRow(9, "Let me look.", FAILED_AT, false).segments;
    const rows = [
      { ...first, segments: [said, ...first.segments] },
      { ...second, segments: [...second.segments, said] },
      third,
    ];

    const joined = joinFailuresAcrossRows(rows, whole);

    expect(grouped(joined)).toEqual([
      ["prose-9", errorId(1), errorId(2)],
      ["prose-9"],
      [errorId(3)],
    ]);
  });

  const two = rateLimitedRows(1, [0, 14]);
  /** A send that failed before any turn took it, as its event is projected. */
  const failedSend = {
    ...failedRowAt(9, 20, brokenTurn(9)),
    turnId: undefined,
    manualRungAnchorId: undefined,
  };
  it.each([
    {
      name: "a message between them",
      rows: [two[0], bubbleRow(9, "Still here", FAILED_AT + 1, false), two[1]],
      adjacent: whole,
    },
    {
      name: "midnight",
      rows: rateLimitedRows(1, [0, 10 * 3_600]),
      adjacent: whole,
    },
    { name: "rows not loaded", rows: two, adjacent: () => false },
    {
      name: "a send that failed",
      rows: [two[0], failedSend],
      adjacent: whole,
    },
    {
      name: "a turn that still runs",
      rows: [two[0], { ...two[1], runState: "running" as const }],
      adjacent: whole,
    },
  ])("does not join across $name", ({ rows, adjacent }) => {
    expect(joinFailuresAcrossRows(rows, adjacent)).toBe(rows);
  });

  it("takes a bare failure id to its own folded row across repeated ids", () => {
    const rows = rateLimitedRows(1, [0, 1, 2, 3]).map((row, i) => {
      const error = {
        ...rateLimit(i % 2),
        hostTimestamp: row.completedAt ?? null,
      };
      setSegmentSource(error, "record-" + row.id);
      return {
        ...row,
        segments: [error],
        manualRungAnchorId: segmentKey(error),
      };
    });
    const joined = joinFailuresAcrossRows(
      rows,
      (_, later) => later !== rows[2],
    );
    expect(joined).toHaveLength(2);
    for (const i of [1, 3]) {
      const [error] = rows[i].segments;
      const messageId = rows[i].id;
      const owner = rows[i - 1];
      expect(drawnChatBlock(joined, { messageId, blockId: error.id })).toEqual({
        messageId: owner.id,
        blockId: owner.manualRungAnchorId,
      });
      const blockId = segmentKey(error);
      expect(drawnChatBlock(joined, { messageId, blockId })).toEqual({
        messageId: owner.id,
        blockId,
      });
    }
  });

  it.each([
    { name: "row", named: { messageId: "message-3", blockId: null } },
    { name: "error", named: { messageId: "message-3", blockId: errorId(3) } },
    {
      name: "routing notice",
      named: { messageId: "message-2", blockId: "notice-2" },
    },
  ])("takes a jump to a later failure's $name to the group", ({ named }) => {
    const rows = rateLimitedRows(1, [0, 14, 31]).map((row, index) =>
      index === 1 ? settledRow(row, 2) : row,
    );

    expect(drawnChatBlock(joinFailuresAcrossRows(rows, whole), named)).toEqual({
      messageId: "message-1",
      blockId: errorId(1),
    });
  });
});

describe("failureRunWords", () => {
  it("counts one reason", () => {
    expect(words(rateLimitedRows(1, [0, 14, 31]))).toEqual({
      title: "Rate limit reached 3 times",
      reasons: [],
      broke: false,
    });
  });

  it("names each of several reasons, what broke first", () => {
    expect(
      words([
        ...rateLimitedRows(1, [0, 14, 31]),
        failedRowAt(4, 47, brokenTurn(4)),
      ]),
    ).toEqual({
      title: "4 replies failed",
      reasons: [
        { text: "The bot couldn't reply", broke: true },
        { text: "Rate limit reached 3 times", broke: false },
      ],
      broke: true,
    });
  });
});

describe("failureAtEnd", () => {
  it("is the error the conversation ends on, and none once it goes on", () => {
    const rows = joinFailuresAcrossRows(rateLimitedRows(1, [0, 14]), whole);

    expect(failureAtEnd(rows)).toBe(errorId(1));
    expect(
      failureAtEnd([...rows, bubbleRow(9, "Back", FAILED_AT + 60_000, false)]),
    ).toBeNull();
    expect(failureAtEnd([failedRowAt(1, 0, rateLimit(1))])).toBe(errorId(1));
  });
});
