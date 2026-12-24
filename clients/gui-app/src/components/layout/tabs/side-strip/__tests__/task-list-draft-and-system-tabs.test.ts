import { describe, expect, it } from "vitest";
import type { HeaderTab } from "@/stores/tabs/types";
import type { HeaderStripItem } from "@/stores/tabs/use-header-tabs";
import type { StripRow } from "../../tab-strip-rows";
import { groupTaskList, taskListEnvironments } from "../task-list-grouping";
import { taskListTabRows } from "../task-list-tab-rows";

const VIEWER = "user-test";

function tab(
  kind: "epic" | "draft" | "history" | "settings" | "sample-workspace",
  id: string,
): HeaderTab {
  const common = {
    route: `/${id}`,
    name: `Name ${id}`,
    icon: null,
    canDuplicate: true,
    canOpenInNewWindow: true,
  };
  switch (kind) {
    case "epic":
      return {
        ...common,
        kind,
        id: `tab-${id}`,
        epicId: id,
        hostId: null,
        canClose: true,
      };
    case "draft":
    case "sample-workspace":
      return { ...common, kind, id };
    case "history":
      return { ...common, kind, id: "history", lastPath: null };
    case "settings":
      return { ...common, kind, id: "settings", lastPath: null };
  }
}

const TABS = [
  tab("epic", "task-one"),
  tab("draft", "the-draft"),
  tab("epic", "task-two"),
  tab("settings", "settings"),
  tab("history", "history"),
  tab("sample-workspace", "sample"),
];

const ITEMS: readonly HeaderStripItem[] = TABS.map((member) => ({
  kind: "tab",
  id: `item-${member.id}`,
  tab: member,
}));

const STRIP_ROWS: readonly StripRow[] = ITEMS.map((item, index) => ({
  itemId: item.id,
  stripIndex: index,
  memberOffset: index,
}));

function rowsWith(activeItemId: string | null) {
  const environments = taskListEnvironments([], []);
  const rows = taskListTabRows({
    stripRows: STRIP_ROWS,
    items: ITEMS,
    facts: new Map(),
    localHostById: new Map(),
    introDrafts: [],
    newTaskTeamId: null,
    environments,
    viewerId: VIEWER,
    activeItemId,
    assistantTaskId: null,
  });
  const model = groupTaskList({
    rows,
    environments,
    viewerId: VIEWER,
    groupBy: "kind",
  });
  return { rows, model };
}

describe("the Tasks list beside Settings, History and the one draft tab", () => {
  it("lists the tasks and the draft, never Settings or History, and counts exactly those", () => {
    const { rows, model } = rowsWith("item-task-one");

    expect(rows.map(({ id }) => id)).toEqual([
      "task-one",
      "the-draft",
      "task-two",
    ]);
    expect(rows.map(({ draft }) => draft)).toEqual([false, true, false]);
    expect(
      model.sections.reduce((total, section) => total + section.rows.length, 0),
    ).toBe(3);
  });

  it("lists the layout session only while it is in front", () => {
    expect(rowsWith("item-sample").rows.map(({ id }) => id)).toEqual([
      "task-one",
      "the-draft",
      "task-two",
      "sample",
    ]);
    expect(rowsWith("item-settings").rows.map(({ id }) => id)).toEqual([
      "task-one",
      "the-draft",
      "task-two",
    ]);
  });

  it("places a History beside a task pair as that task's row", () => {
    const history = tab("history", "history");
    const task = tab("epic", "task-one");
    const split: HeaderStripItem = {
      kind: "split",
      id: "item-split",
      focusedSide: "right",
      left: { kind: "tab", tab: history },
      right: { kind: "tab", tab: task },
    };
    const environments = taskListEnvironments([], []);
    const rows = taskListTabRows({
      stripRows: [
        {
          itemId: "item-split",
          stripIndex: 0,
          memberOffset: 0,
        },
      ],
      items: [split],
      facts: new Map(),
      localHostById: new Map(),
      introDrafts: [],
      newTaskTeamId: null,
      environments,
      viewerId: VIEWER,
      activeItemId: null,
      assistantTaskId: null,
    });

    expect(rows.map(({ id, split: isSplit }) => [id, isSplit])).toEqual([
      ["task-one", true],
    ]);
    expect(rows[0]?.tab).toBe(task);
  });

  it("places a draft beside a task pair as that task's row, not as a draft", () => {
    const task = tab("epic", "task-one");
    const split: HeaderStripItem = {
      kind: "split",
      id: "item-split",
      focusedSide: "left",
      left: { kind: "tab", tab: tab("draft", "the-draft") },
      right: { kind: "tab", tab: task },
    };
    const rows = taskListTabRows({
      stripRows: [
        {
          itemId: "item-split",
          stripIndex: 0,
          memberOffset: 0,
        },
      ],
      items: [split],
      facts: new Map(),
      localHostById: new Map(),
      introDrafts: [],
      newTaskTeamId: null,
      environments: taskListEnvironments([], []),
      viewerId: VIEWER,
      activeItemId: null,
      assistantTaskId: null,
    });

    expect(rows.map(({ id, draft }) => [id, draft])).toEqual([
      ["task-one", false],
    ]);
    expect(rows[0]?.tab).toBe(task);
  });

  it.each([
    { companion: "a task", other: tab("epic", "task-one"), rowId: "task-one" },
    {
      companion: "Settings",
      other: tab("settings", "settings"),
      rowId: "settings",
    },
  ])(
    "places Tracy beside $companion as one split row for the other tab",
    ({ other, rowId }) => {
      const split: HeaderStripItem = {
        kind: "split",
        id: "item-split",
        focusedSide: "left",
        left: { kind: "tab", tab: tab("epic", "tracy") },
        right: { kind: "tab", tab: other },
      };
      const rows = taskListTabRows({
        stripRows: [{ itemId: "item-split", stripIndex: 0, memberOffset: 0 }],
        items: [split],
        facts: new Map(),
        localHostById: new Map(),
        introDrafts: [],
        newTaskTeamId: null,
        environments: taskListEnvironments([], []),
        viewerId: VIEWER,
        activeItemId: null,
        assistantTaskId: "tracy",
      });

      expect(rows.map(({ id, split: isSplit }) => [id, isSplit])).toEqual([
        [rowId, true],
      ]);
      expect(rows[0]?.tab).toBe(other);
    },
  );
});
