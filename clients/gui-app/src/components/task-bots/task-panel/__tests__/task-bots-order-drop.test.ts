import { describe, expect, it } from "vitest";
import {
  botOrderDropAt,
  type BotOrderListBlock,
  type MeasuredListRow,
} from "../task-bots-order-drop";

const blocks: ReadonlyArray<BotOrderListBlock> = [
  { rankKey: "bot-a", rowKeys: ["a", "thread-a"] },
  { rankKey: "bot-b", rowKeys: ["b", "thread-b"] },
];
const rowKeys = ["opening", "a", "thread-a", "b", "thread-b", "archived"];
const mounted: ReadonlyArray<MeasuredListRow> = [
  { key: "opening", top: 0, bottom: 20 },
  { key: "a", top: 20, bottom: 40 },
  { key: "thread-a", top: 40, bottom: 60 },
  { key: "b", top: 60, bottom: 80 },
  { key: "thread-b", top: 80, bottom: 100 },
  { key: "archived", top: 100, bottom: 120 },
];

function dropAt(
  y: number,
  overrides:
    | Partial<{
        blocks: ReadonlyArray<BotOrderListBlock>;
        rowKeys: ReadonlyArray<string>;
        mounted: ReadonlyArray<MeasuredListRow>;
        viewTop: number;
        viewBottom: number;
      }>
    | undefined,
) {
  return botOrderDropAt({
    blocks,
    rowKeys,
    mounted,
    viewTop: 0,
    viewBottom: 120,
    y,
    ...overrides,
  });
}

describe("botOrderDropAt", () => {
  it("drops on the upper half of a bot row before it, drawing on its top", () => {
    expect(dropAt(24, undefined)).toEqual({
      before: "bot-a",
      lineRowKey: "a",
      lineEdge: "top",
    });
  });

  it.each([44, 68])(
    "drops on a lower half or thread row before the next bot (%s)",
    (y) => {
      expect(dropAt(y, undefined)).toEqual({
        before: "bot-b",
        lineRowKey: "b",
        lineEdge: "top",
      });
    },
  );

  it("drops after the last bot on its final row's bottom", () => {
    expect(dropAt(90, undefined)).toEqual({
      before: null,
      lineRowKey: "thread-b",
      lineEdge: "bottom",
    });
  });

  it("maps a mounted thread row to its bot when that bot row is unmounted", () => {
    const scrolled = mounted.filter((row) => row.key !== "a");
    expect(dropAt(50, { mounted: scrolled })).toEqual({
      before: "bot-b",
      lineRowKey: "b",
      lineEdge: "top",
    });
  });

  it("maps a row above the bots before the first", () => {
    expect(dropAt(10, undefined)).toEqual({
      before: "bot-a",
      lineRowKey: "a",
      lineEdge: "top",
    });
  });

  it.each([110, 130])(
    "maps rows and space below the bots to the end (%s)",
    (y) => {
      expect(dropAt(y, { viewBottom: 150 })).toEqual({
        before: null,
        lineRowKey: "thread-b",
        lineEdge: "bottom",
      });
    },
  );

  it.each([-1, 120])("rejects a pointer outside the viewport (%s)", (y) => {
    expect(dropAt(y, undefined)).toBeNull();
  });

  it("rejects a line edge outside the viewport", () => {
    expect(dropAt(24, { viewTop: 21 })).toBeNull();
  });

  it("returns null when there are no blocks", () => {
    expect(dropAt(20, { blocks: [] })).toBeNull();
  });

  it("treats archived rows under a bot as part of that bot's block", () => {
    const archivedRows = [
      "bot-a",
      "thread-a",
      "archived-threads:bot-a",
      "archived-thread:old-thread-a",
      "bot-b",
      "thread-b",
    ];
    const archivedMounted: ReadonlyArray<MeasuredListRow> = [
      { key: "archived-threads:bot-a", top: 60, bottom: 80 },
      { key: "archived-thread:old-thread-a", top: 80, bottom: 100 },
      { key: "bot-b", top: 100, bottom: 120 },
    ];
    const archivedBlocks: ReadonlyArray<BotOrderListBlock> = [
      {
        rankKey: "bot-a",
        rowKeys: [
          "bot-a",
          "thread-a",
          "archived-threads:bot-a",
          "archived-thread:old-thread-a",
        ],
      },
      { rankKey: "bot-b", rowKeys: ["bot-b", "thread-b"] },
    ];
    for (const y of [65, 85]) {
      expect(
        botOrderDropAt({
          blocks: archivedBlocks,
          rowKeys: archivedRows,
          mounted: archivedMounted,
          viewTop: 0,
          viewBottom: 120,
          y,
        }),
      ).toEqual({ before: "bot-b", lineRowKey: "bot-b", lineEdge: "top" });
    }
  });
});
