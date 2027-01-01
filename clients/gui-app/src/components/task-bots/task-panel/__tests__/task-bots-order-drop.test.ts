import { describe, expect, it } from "vitest";
import type { TaskBotLift } from "@/components/epic-canvas/dnd/dnd";
import { inBotOrder } from "@/lib/bots-in-tasks/bot-order";
import {
  createBotLiftProjector,
  type BotOrderListBlock,
  type BotOrderLayout,
} from "../task-bots-order-drop";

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
    const projectBotLift = createBotLiftProjector();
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
    const projectBotLift = createBotLiftProjector();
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
    const projectBotLift = createBotLiftProjector();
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
    const projectBotLift = createBotLiftProjector();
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

  it("keeps the opening and archived rows outside the landing places", () => {
    const projectBotLift = createBotLiftProjector();
    const drag = { ...list([a, b], [60, 20, 40, 80]), rowKey: "a" };
    const end = projectBotLift({ ...drag, y: 180 });
    expect(end?.drop.offsets).toEqual(
      new Map([
        ["b", -20],
        ["a", 40],
      ]),
    );
    expect(end?.translate).toBe(70);
    expect(end?.drop.canSave).toBe(true);
  });

  it("clamps at the opening row and refuses a release on the heading", () => {
    const projectBotLift = createBotLiftProjector();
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
      const projectBotLift = createBotLiftProjector();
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

const x1 = { rankKey: "t:x", createdAt: 1, rowKeys: ["x1"] };
const x2 = { ...x1, createdAt: 3, rowKeys: ["x2"] };
const separated = list([x1, b, x2, c], [20, 20, 20, 20, 20, 20]);

function sweep(rowKey: string, positions: number[]) {
  const project = createBotLiftProjector();
  let previous: TaskBotLift | null = null;
  return positions.map((y) => {
    const next = project({ ...separated, rowKey, previous, y });
    if (!next) throw new Error("The lifted bot left the list");
    previous = next.drop;
    return next.entries;
  });
}

it("sweeps C over each shared rank once in the displayed order", () => {
  const first = ["me:c", "t:x", "me:b"];
  const middle = ["t:x", "me:c", "me:b"];
  expect(sweep("c", [89, 79, 59, 49, 39, 49, 59, 79, 89])).toEqual([
    null,
    first,
    first,
    first,
    first,
    middle,
    middle,
    middle,
    null,
  ]);
});

it("keeps the second occurrence at home until it crosses a displayed neighbour", () => {
  expect(sweep("x2", [70, 69, 70])).toEqual([null, null, null]);
});

it("passes a no-op neighbour to reach the tail and stays there on release", () => {
  const end = ["t:x", "me:c", "me:b"];
  expect(sweep("b", [50, 70, 90, 90])).toEqual([null, null, end, end]);
});

it("does not cross a bot appended below a stationary lifted family", () => {
  const project = createBotLiftProjector();
  const parent = { ...a, rowKeys: ["a", "thread"] };
  const hold = { rowKey: "a", y: 110 };
  const start = project({
    ...list([b, parent], [20, 40, 40, 80, 20]),
    ...hold,
  });
  if (!start) throw new Error("Missing lift");
  const next = project({
    ...list([b, parent, c], [20, 40, 40, 80, 40, 20]),
    ...hold,
    previous: start.drop,
  });
  expect(next?.entries).toBeNull();
});

it("keeps the slot before a shared rank when its first row disappears", () => {
  const project = createBotLiftProjector();
  const parent = { ...a, rowKeys: ["a", "thread"] };
  const hold = {
    ...list([x1, x2, parent], [0, 20, 20, 40, 80, 0]),
    rowKey: "a",
  };
  const crossed = project({ ...hold, y: 20 });
  const back = project({ ...hold, y: 60, previous: crossed?.drop ?? null });
  expect(back?.entries).toEqual(["me:a", "t:x"]);
  const next = project({
    ...list([x2, parent], [0, 20, 40, 80, 0]),
    rowKey: "a",
    y: 60,
    previous: back?.drop ?? null,
  });
  expect(next?.entries).toEqual(["me:a", "t:x"]);
  expect(next?.drop.offsets.get("x2")).toBe(120);
});

it("keeps sorting when the only bot crossed disappears", () => {
  const project = createBotLiftProjector();
  const hold = { rowKey: "a", y: 56, sorted: true };
  const start = project({ ...list([a, b], [20, 20, 20, 20]), ...hold });
  expect(start?.entries).toEqual(["me:b", "me:a"]);
  const next = project({
    ...list([a], [20, 20, 20]),
    ...hold,
    previous: start?.drop ?? null,
  });
  expect(next?.entries).toBeNull();
  expect(next?.drop.canSave).toBe(false);
});

it("keeps the drawn slot and released order together on a seeded walk", () => {
  let seed = 561;
  function pick(count: number) {
    seed = (seed * 48271) % 2147483647;
    return seed % count;
  }
  for (let run = 0; run < 20; run++) walk(pick);
});

function walk(pick: (count: number) => number) {
  const project = createBotLiftProjector();
  const rows = [x1, b, x2, c, a].map((row, i) => ({ ...row, createdAt: i }));
  const heights = rows.map(() => 20 + pick(80));
  const active = pick(4);
  const rowKey = rows[active].rowKeys[0];
  const grab = pick(heights[active]);
  let previous: TaskBotLift | null = null;
  let crossed = false;
  let top = 10 + heights.slice(0, active).reduce((sum, h) => sum + h, 0);
  for (const count of [4, 5, 4]) {
    const blocks = rows.slice(0, count);
    const layout = list(blocks, [10, ...heights.slice(0, count), 10]);
    const home = layout.layout.row(rowKey);
    if (!home) throw new Error("Missing home");
    let slot = home.top;

    for (let step = 0; step < 12; step++) {
      const nextTop = Math.max(
        0,
        Math.min(
          layout.layout.height - heights[active],
          top + (step === 0 ? 0 : pick(141) - 70),
        ),
      );
      const input = { ...layout, rowKey, previous, grab, y: nextTop + grab };
      const next = project(input);
      if (!next) throw new Error("Missing lift");
      const drawn = home.top + (next.drop.offsets.get(rowKey) ?? 0);
      if (step > 0)
        expect((drawn - slot) * (nextTop - top)).toBeGreaterThanOrEqual(0);
      const above = heights[active - 1];
      const below = heights[active + 1];
      crossed ||=
        (active > 0 && nextTop < home.top - above / 2) ||
        (active + 1 < count && nextTop > home.top + below / 2);
      if (!crossed) expect(next.entries).toBeNull();
      const release = project({ ...input, previous: next.drop });
      expect(release?.entries).toEqual(next.entries);
      expectDrawnOrder(
        blocks,
        layout.layout,
        release?.entries ?? null,
        next.drop,
      );
      slot = drawn;
      top = nextTop;
      previous = next.drop;
    }
  }
}

function expectDrawnOrder(
  blocks: readonly BotOrderListBlock[],
  layout: BotOrderLayout,
  entries: readonly string[] | null,
  drop: TaskBotLift,
) {
  let cursor = 10;
  for (const block of inBotOrder(blocks, (row) => row, entries)) {
    const key = block.rowKeys[0];
    const box = layout.row(key);
    if (!box) throw new Error("Missing row");
    expect(box.top + (drop.offsets.get(key) ?? 0)).toBe(cursor);
    cursor += box.bottom - box.top;
  }
}
