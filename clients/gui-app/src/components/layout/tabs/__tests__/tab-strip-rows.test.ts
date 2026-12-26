import { describe, expect, it } from "vitest";
import {
  stripItemPinPropsEqual,
  stripRowsDropLine,
  stripRowsOf,
  taskPinReadOf,
  type StripItemPinProps,
} from "@/components/layout/tabs/tab-strip-rows";
import { tabItemId, type StripItem } from "@/stores/tabs/layout";
import type { HeaderTab, TabRef } from "@/stores/tabs/types";
import type { TaskPinnedState } from "@/hooks/epic/use-epic-task-pinned-states-query";

const A: TabRef = { kind: "epic", id: "a" };
const B: TabRef = { kind: "epic", id: "b" };
const C: TabRef = { kind: "epic", id: "c" };
const D: TabRef = { kind: "draft", id: "d" };

function tab(ref: TabRef): StripItem {
  return { kind: "tab", id: tabItemId(ref), ref };
}

const SPLIT_BC: StripItem = {
  kind: "split",
  id: "split:bc",
  left: { kind: "tab", ref: B },
  right: { kind: "tab", ref: C },
  focusedSide: "left",
  routeBackingSide: "left",
  leftRatio: 0.5,
};

const SPLIT_D_EMPTY: StripItem = {
  kind: "split",
  id: "split:d",
  left: { kind: "tab", ref: D },
  right: { kind: "empty" },
  focusedSide: "left",
  routeBackingSide: "left",
  leftRatio: 0.5,
};

function ids(items: ReadonlyArray<StripItem>): ReadonlyArray<string> {
  return items.map((item) => item.id);
}

describe("stripRowsOf", () => {
  it("counts tab members before each item, a split counting its tab halves", () => {
    const items = [tab(A), SPLIT_BC, SPLIT_D_EMPTY, tab(D)];
    const rows = stripRowsOf(ids(items), items, new Set());
    expect(rows.map((row) => row.memberOffset)).toEqual([0, 1, 3, 4]);
    expect(rows.map((row) => row.stripIndex)).toEqual([0, 1, 2, 3]);
    expect(rows.map((row) => row.itemId)).toEqual(ids(items));
  });
});

describe("stripRowsDropLine", () => {
  it("counts the items left out for a dropped tile, not for a strip tab's reorder", () => {
    const items = [tab(D), tab(A), tab(B), tab(C)];
    const rows = stripRowsOf(ids(items), items, new Set([tabItemId(D)]));

    expect(stripRowsDropLine(rows, 3, null)).toEqual({
      index: 2,
      side: "before",
    });
    expect(stripRowsDropLine(rows, 1, tabItemId(C))).toEqual({
      index: 1,
      side: "before",
    });
  });
});

const epicTab: HeaderTab = {
  kind: "epic",
  id: "a",
  epicId: "epic-a",
  hostId: null,
  route: "/epics/epic-a/a",
  name: "Alpha",
  icon: null,
  canClose: true,
  canDuplicate: true,
  canOpenInNewWindow: true,
};
const pinned: TaskPinnedState = {
  pinned: true,
  home: undefined,
  hostId: null,
  pinnedKnown: true,
};
describe("taskPinReadOf", () => {
  const draftTab: HeaderTab = {
    kind: "draft",
    id: "d",
    route: "/drafts/d",
    name: "Draft",
    icon: null,
    canDuplicate: true,
    canOpenInNewWindow: true,
  };
  const states: ReadonlyMap<string, TaskPinnedState> = new Map([
    ["epic-a", pinned],
  ]);

  it("reads an epic tab's pin state and pending flag by epic id", () => {
    expect(taskPinReadOf(epicTab, states, new Set(["epic-a"]))).toEqual({
      taskPinnedState: pinned,
      isTaskPinPending: true,
    });
    expect(taskPinReadOf(epicTab, new Map(), new Set())).toEqual({
      taskPinnedState: null,
      isTaskPinPending: false,
    });
  });

  it("gives a non-epic tab no pin state", () => {
    expect(taskPinReadOf(draftTab, states, new Set(["d"]))).toEqual({
      taskPinnedState: null,
      isTaskPinPending: false,
    });
  });
});

describe("stripItemPinPropsEqual", () => {
  const other: HeaderTab = { ...epicTab, id: "b", epicId: "epic-b" };
  /** A split drawing both epics, as its `memo` boundary sees it. */
  const splitEqual = stripItemPinPropsEqual<StripItemPinProps>(() => [
    epicTab,
    other,
  ]);

  function pins(
    states: ReadonlyArray<readonly [string, TaskPinnedState]>,
    pending: ReadonlyArray<string>,
  ): StripItemPinProps {
    return {
      taskPinnedStates: new Map(states),
      pendingSetPinnedEpicIds: new Set(pending),
    };
  }

  const before = pins(
    [
      ["epic-a", pinned],
      ["epic-b", pinned],
    ],
    [],
  );

  it("ignores a rebuilt batch and a task the item does not draw", () => {
    const after = pins(
      [
        ["epic-a", { ...pinned }],
        ["epic-b", { ...pinned }],
        ["epic-c", pinned],
      ],
      ["epic-c"],
    );
    expect(splitEqual(before, after)).toBe(true);
  });

  it.each([
    {
      change: "reading",
      after: pins(
        [
          ["epic-a", pinned],
          ["epic-b", { ...pinned, pinned: false }],
        ],
        [],
      ),
    },
    {
      change: "pending write",
      after: pins(
        [
          ["epic-a", pinned],
          ["epic-b", pinned],
        ],
        ["epic-b"],
      ),
    },
  ])("sees the second member's $change change", ({ after }) => {
    expect(splitEqual(before, after)).toBe(false);
  });
});
