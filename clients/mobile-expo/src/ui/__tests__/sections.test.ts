import type { TaskListEnvironmentOption } from "@/components/layout/tabs/side-strip/task-list-grouping";
import { describe, expect, it } from "vitest";
import {
  drawerList,
  moveSection,
  trade,
  type DrawerItem,
  type DrawerTask,
} from "../shell/sections";

const environments: readonly TaskListEnvironmentOption[] = [
  {
    id: "personal",
    directoryId: "env-personal",
    ownerId: "viewer",
    bucket: "personal",
    label: "Personal",
    hostId: null,
  },
  {
    id: "env-team",
    directoryId: "env-team",
    ownerId: "team",
    bucket: "team",
    label: "Studio",
    hostId: null,
  },
];

function task(
  id: string,
  recentAt: number,
  pinned: boolean,
  ownerEnvironmentId: "env-personal" | "env-team",
): DrawerTask {
  return {
    pinned,
    row: {
      id,
      taskType: "epic",
      title: id,
      recentAt,
      kind: "task",
      badgeColor: null,
      ownerEnvironmentId,
      accessType: undefined,
      permissionUserId: undefined,
      organizationId: undefined,
      creatorId: null,
      homeLocal: false,
      localHostId: null,
      draft: false,
    },
  };
}

const tasks = [
  task("old", 1, false, "env-personal"),
  task("pin-second", 2, true, "env-personal"),
  task("team-old", 3, false, "env-team"),
  task("pin-unordered-old", 4, true, "env-personal"),
  task("new", 8, false, "env-personal"),
  task("pin-first", 5, true, "env-personal"),
  task("pin-unordered-new", 6, true, "env-personal"),
  task("team-new", 7, false, "env-team"),
];

function list(sectionOrder: readonly string[], folded: readonly string[]) {
  return drawerList({
    tasks,
    environments,
    environmentsLoaded: true,
    viewerId: "viewer",
    sectionOrder,
    folded,
    pinOrder: ["pin-first", "pin-second"],
  });
}
function lines(items: readonly DrawerItem[]) {
  return items.map((item) =>
    item.type === "heading"
      ? `# ${item.heading.title} (${item.count})${item.folded ? " folded" : ""}`
      : `${item.key}${item.pinned ? " pinned" : ""}`,
  );
}

describe("drawerList", () => {
  it("lists pinned tasks in pin order, then the newest, under each environment", () => {
    expect(lines(list([], []).items)).toEqual([
      "# Personal (6)",
      "pin-first pinned",
      "pin-second pinned",
      "pin-unordered-new pinned",
      "pin-unordered-old pinned",
      "new",
      "old",
      "# Studio (2)",
      "team-new",
      "team-old",
    ]);
  });

  it("lets only pins with a saved place trade it, within their section", () => {
    const moves = list([], []).items.flatMap((item) =>
      item.type === "task" && (item.above ?? item.below) !== null
        ? [[item.key, item.above, item.below]]
        : [],
    );
    expect(moves).toEqual([
      ["pin-first", null, "pin-second"],
      ["pin-second", "pin-first", null],
    ]);
    expect(trade(["a", "far", "b"], "a", "b")).toEqual(["b", "far", "a"]);
  });

  it("keeps a folded section's heading and count without its rows", () => {
    const { items, keys } = list([], ["personal"]);
    expect(lines(items)).toEqual([
      "# Personal (6) folded",
      "# Studio (2)",
      "team-new",
      "team-old",
    ]);
    expect(keys).toEqual(["personal", "env-team"]);
  });

  it("follows the saved section order", () => {
    const { items, keys } = list(["env-team", "personal"], ["personal"]);
    expect(lines(items)).toEqual([
      "# Studio (2)",
      "team-new",
      "team-old",
      "# Personal (6) folded",
    ]);
    expect(keys).toEqual(["env-team", "personal"]);
  });
});

describe("moveSection", () => {
  const keys = ["a", "b", "c"];

  it("moves a section by one place", () => {
    expect(moveSection(keys, "b", -1)).toEqual(["b", "a", "c"]);
    expect(moveSection(keys, "b", 1)).toEqual(["a", "c", "b"]);
  });

  it("does nothing at either end", () => {
    expect(moveSection(keys, "a", -1)).toEqual(keys);
    expect(moveSection(keys, "c", 1)).toEqual(keys);
  });
});
