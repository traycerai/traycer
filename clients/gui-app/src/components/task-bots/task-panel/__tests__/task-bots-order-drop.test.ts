import { describe, expect, it } from "vitest";
import {
  createBotLiftProjector,
  type BotOrderListBlock,
} from "../task-bots-order-drop";

const projectBotLift = createBotLiftProjector();

function list(rows: readonly BotOrderListBlock[], heights: readonly number[]) {
  const boxes = new Map<string, { top: number; bottom: number }>();
  let height = 0;
  ["opening", ...rows.flatMap((block) => block.rowKeys), "archived"].forEach(
    (key, index) => {
      boxes.set(key, { top: height, bottom: height + heights[index] });
      height += heights[index];
    },
  );
  return {
    blocks: rows,
    layout: { height, row: (key: string) => boxes.get(key) },
    viewTop: 0,
    viewBottom: height + 100,
    grab: 10,
    entries: [],
    sorted: false,
    previous: null,
  };
}

const a = { rankKey: "me:a", rowKeys: ["a"], createdAt: 1 };
const b = { rankKey: "me:b", rowKeys: ["b"], createdAt: 2 };
const c = { rankKey: "me:c", rowKeys: ["c"], createdAt: 3 };
const equal = list([a, b, c], [20, 20, 20, 20, 20]);
const family = { ...b, rowKeys: ["b", "thread", "worker", "worker-more"] };
const unequal = list([a, family, c], [20, 20, 20, 30, 40, 10, 30, 20]);

describe("projectBotLift", () => {
  it("crosses only beyond the middle and can pass several neighbours either way", () => {
    const drag = { ...equal, rowKey: "a" };
    expect(projectBotLift({ ...drag, y: 40 })?.entries).toBeNull();
    expect(projectBotLift({ ...drag, y: 41 })?.entries).toEqual([
      "me:b",
      "me:a",
      "me:c",
    ]);
    const tail = projectBotLift({ ...drag, y: 150 });
    expect(tail?.drop.offsets).toEqual(
      new Map([
        ["a", 40],
        ["b", -20],
        ["c", -20],
      ]),
    );
    expect(tail?.translate).toBe(20);
    const back = projectBotLift({
      ...drag,
      y: 4,
      previous: tail?.drop ?? null,
    });
    expect(back?.drop.offsets.size).toBe(0);
    expect(back?.translate).toBe(-20);
  });

  it("counts the whole next block and slides all its rows together", () => {
    const drag = { ...unequal, rowKey: "a", grab: 3 };
    expect(projectBotLift({ ...drag, y: 73 })?.entries).toBeNull();
    const next = projectBotLift({ ...drag, y: 74 });
    expect(next?.drop.offsets).toEqual(
      new Map([
        ["a", 100],
        ["b", -20],
        ["thread", -20],
        ["worker", -20],
        ["worker-more", -20],
      ]),
    );
    expect(next?.translate).toBe(-49);
  });

  it("uses the head to pass a neighbour and its new middle to pass back", () => {
    const drag = { ...unequal, rowKey: "b" };
    expect(projectBotLift({ ...drag, y: 145 })?.entries).toBeNull();
    const last = projectBotLift({ ...drag, y: 146 });
    expect(last?.drop.offsets.get("worker")).toBe(30);
    const returning = { ...drag, previous: last?.drop ?? null };
    expect(projectBotLift({ ...returning, y: 65 })?.drop.offsets.get("c")).toBe(
      -100,
    );
    expect(projectBotLift({ ...returning, y: 64 })?.entries).toBeNull();
    expect(projectBotLift({ ...returning, y: 39 })?.entries).toEqual([
      "me:b",
      "me:a",
      "me:c",
    ]);
  });

  it("reaches the end with a block taller than the view but needs one visible edge", () => {
    const drag = {
      ...unequal,
      rowKey: "b",
      viewTop: 110,
      viewBottom: 170,
      y: 169,
    };
    const last = projectBotLift(drag);
    expect(last?.entries).toEqual(["me:a", "me:c", "me:b"]);
    expect(last?.drop.canSave).toBe(true);
    expect(last?.translate).toBe(80);
    const hidden = projectBotLift({
      ...drag,
      y: 130,
      viewBottom: 160,
      previous: last?.drop ?? null,
    });
    expect(hidden?.drop.canSave).toBe(false);
    expect(
      projectBotLift({
        ...drag,
        viewTop: 70,
        viewBottom: 140,
        y: 99,
        previous: last?.drop ?? null,
      })?.drop.canSave,
    ).toBe(true);
  });

  it("clamps at the opening row and refuses a release on the heading", () => {
    const drag = { ...equal, rowKey: "c", viewTop: -40 };
    const heading = projectBotLift({ ...drag, y: -1 });
    expect(heading?.translate).toBe(-20);
    expect(heading?.drop.canSave).toBe(false);
    expect(projectBotLift({ ...drag, y: 0 })?.drop.canSave).toBe(true);
    expect(projectBotLift({ ...drag, y: -41 })).toBeNull();
  });

  it.each([
    ["first", 40],
    ["second", 20],
  ] as const)(
    "keeps the slot on %s when a saved order brings shared ranks together",
    (rowKey, shift) => {
      const shared = { rankKey: "t:same", createdAt: 1, rowKeys: ["first"] };
      const layout = list(
        [shared, b, { ...shared, createdAt: 3, rowKeys: ["second"] }, c],
        [20, 20, 20, 20, 20, 20],
      );
      const drag = { ...layout, rowKey };
      const home = projectBotLift({ ...drag, y: rowKey === "first" ? 30 : 70 });
      expect(home?.drop.offsets.size).toBe(0);
      const end = projectBotLift({ ...drag, y: 119 });
      expect(end?.entries).toEqual(["me:b", "me:c", "t:same"]);
      expect(end?.drop.rowKey).toBe(rowKey);
      expect(end?.translate).toBe(shift);
      expect(end?.drop.offsets).toEqual(
        new Map([
          ["first", 40],
          ["second", 20],
          ["b", -20],
          ["c", -40],
        ]),
      );
    },
  );
});

it("sweeps C over each shared rank once in the displayed order", () => {
  const first = { rankKey: "t:x", createdAt: 1, rowKeys: ["x1"] };
  const second = { ...first, createdAt: 3, rowKeys: ["x2"] };
  const drag = {
    ...list([first, b, second, c], [20, 20, 20, 20, 20, 20]),
    rowKey: "c",
  };
  let previous: import("@/components/epic-canvas/dnd/dnd").TaskBotLift | null =
    null;
  const sweep = (top: number) => {
    const next = projectBotLift({ ...drag, previous, y: top + 30 });
    if (!next) throw new Error("C left the list");
    previous = next.drop;
    return next.entries;
  };
  expect([59, 49, 29, 19, 9, 19, 29, 49, 59].map(sweep)).toEqual([
    null,
    ["t:x", "me:c", "me:b"],
    ["t:x", "me:c", "me:b"],
    ["me:c", "t:x", "me:b"],
    ["me:c", "t:x", "me:b"],
    ["me:c", "t:x", "me:b"],
    ["t:x", "me:c", "me:b"],
    ["t:x", "me:c", "me:b"],
    null,
  ]);
});
