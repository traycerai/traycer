import { describe, expect, it } from "vitest";
import {
  inBotOrder,
  movedBotOrder,
  ownBotsInOrder,
  teammateBotRankKey,
} from "@/lib/bots-in-tasks/bot-order";

interface Bot {
  readonly id: string;
  readonly key: string;
  readonly createdAt: number;
}

const bots: ReadonlyArray<Bot> = [
  { id: "own-late", key: "me:own-late", createdAt: 4 },
  { id: "team-first", key: teammateBotRankKey("shared"), createdAt: 1 },
  { id: "own-early", key: "me:own-early", createdAt: 0 },
  { id: "team-second", key: teammateBotRankKey("shared"), createdAt: 3 },
];

function ordered(entries: ReadonlyArray<string> | null): ReadonlyArray<Bot> {
  return inBotOrder(
    bots,
    (bot) => ({ rankKey: bot.key, createdAt: bot.createdAt }),
    entries,
  );
}

describe("inBotOrder", () => {
  it("returns the original list when no order is served", () => {
    expect(ordered(null)).toBe(bots);
  });

  it("uses creation order for a served empty order, with rank keys breaking ties", () => {
    const tied: ReadonlyArray<Bot> = [
      { id: "team", key: "t:a", createdAt: 1 },
      { id: "own", key: "me:b", createdAt: 1 },
    ];
    expect(
      inBotOrder(
        tied,
        (bot) => ({ rankKey: bot.key, createdAt: bot.createdAt }),
        [],
      ),
    ).toEqual([tied[1], tied[0]]);
  });

  it("interleaves own and teammate bots by creation time for an empty served order", () => {
    expect(ordered([]).map((bot) => bot.id)).toEqual([
      "own-early",
      "team-first",
      "team-second",
      "own-late",
    ]);
  });

  it("places named bots first and leaves the rest in creation order", () => {
    expect(
      ordered(["me:own-late", "me:own-early"]).map((bot) => bot.id),
    ).toEqual(["own-late", "own-early", "team-first", "team-second"]);
  });

  it("skips entries without a live bot", () => {
    expect(ordered(["me:gone", "t:shared"]).map((bot) => bot.id)).toEqual([
      "team-first",
      "team-second",
      "own-early",
      "own-late",
    ]);
  });

  it("keeps bots sharing a teammate key together in creation order", () => {
    expect(ordered(["t:shared"]).map((bot) => bot.id)).toEqual([
      "team-first",
      "team-second",
      "own-early",
      "own-late",
    ]);
  });
});

describe("ownBotsInOrder", () => {
  it("keeps unplaced bots in the input order", () => {
    const own = ["first", "second", "third"];
    expect(ownBotsInOrder(own, (bot) => bot, ["me:second"])).toEqual([
      "second",
      "first",
      "third",
    ]);
  });
});

describe("movedBotOrder", () => {
  it("keeps hidden entries in place when moving drawn bots", () => {
    expect(
      movedBotOrder({
        entries: ["A", "hidden", "B", "C"],
        shown: ["A", "B", "C"],
        moved: "C",
        before: "B",
      }),
    ).toEqual(["A", "hidden", "C", "B"]);
  });

  it("appends drawn but unsaved keys in drawn order", () => {
    expect(
      movedBotOrder({
        entries: ["saved"],
        shown: ["saved", "new-a", "new-b"],
        moved: "new-a",
        before: null,
      }),
    ).toEqual(["saved", "new-b", "new-a"]);
  });

  it("moves to the end", () => {
    expect(
      movedBotOrder({
        entries: ["A", "B", "C"],
        shown: ["A", "B", "C"],
        moved: "A",
        before: null,
      }),
    ).toEqual(["B", "C", "A"]);
  });

  it.each([
    { moved: "B", before: "B" },
    { moved: "B", before: "C" },
  ])(
    "returns null for a visually unchanged move: $moved before $before",
    ({ moved, before }) => {
      expect(
        movedBotOrder({
          entries: ["A", "B", "C"],
          shown: ["A", "B", "C"],
          moved,
          before,
        }),
      ).toBeNull();
    },
  );

  it.each([
    { moved: "missing", before: "A" },
    { moved: "A", before: "missing" },
  ])("rejects keys that are not drawn", ({ moved, before }) => {
    expect(
      movedBotOrder({ entries: ["A", "B"], shown: ["A", "B"], moved, before }),
    ).toBeNull();
  });

  it("never drops saved or drawn keys", () => {
    const entries = ["A", "hidden", "B"];
    const shown = ["A", "B", "new"];
    const result = movedBotOrder({ entries, shown, moved: "new", before: "A" });
    expect(result).not.toBeNull();
    expect(result?.toSorted()).toEqual(
      [...new Set([...entries, ...shown])].toSorted(),
    );
  });
});
