import { describe, expect, it } from "vitest";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import { groupCurrentTasks } from "@/lib/home/current-tasks";

function item(id: string, updatedAtMs: number, isPinned: boolean): HistoryItem {
  return {
    listedByPeerId: "host-1",
    id,
    epicId: id,
    taskType: "epic",
    title: id,
    initialUserPrompt: "",
    createdAtMs: updatedAtMs,
    updatedAtMs,
    updatedLabel: "now",
    updatedBucket: "today",
    linkedRepos: [],
    linkedWorkspaces: [],
    chatHostIds: null,
    pullRequestNumbers: [],
    worktreeBranches: [],
    worktreePaths: [],
    ownership: "mine",
    permissionRole: "owner",
    isPinned,
  };
}

describe("groupCurrentTasks", () => {
  it("groups exclusively by in-progress, pinned, then open and keeps pinnedItems in their given order", () => {
    const workingOld = item("working-old", 1, true);
    const workingNew = item("working-new", 4, false);
    const pinnedFirst = item("pinned-old", 2, true);
    const pinnedSecond = item("pinned-new", 300, true);
    const openA = item("open-a", 5, false);
    const openB = item("open-b", 6, false);

    const groups = groupCurrentTasks(
      [workingOld, workingNew, pinnedFirst, pinnedSecond, openA, openB],
      new Set(["working-old", "working-new"]),
      ["open-b", "working-old", "pinned-new", "open-a"],
      [workingOld, pinnedFirst, pinnedSecond],
    );

    expect(groups.inProgress.map(({ id }) => id)).toEqual([
      "working-new",
      "working-old",
    ]);
    expect(groups.pinned.map(({ id }) => id)).toEqual([
      "pinned-old",
      "pinned-new",
    ]);
    expect(groups.open.map(({ id }) => id)).toEqual(["open-b", "open-a"]);
  });

  it("orders in-progress by activity while keeping pinned order and open order untouched", () => {
    const pinnedOldActivity = {
      ...item("pinned-first", 200, true),
      recentAtMs: 2,
      recentLabel: "activity older",
    };
    const pinnedNewActivity = {
      ...item("pinned-second", 2, true),
      recentAtMs: 200,
      recentLabel: "activity newer",
    };
    const groups = groupCurrentTasks(
      [
        {
          ...item("working-activity-new", 1, false),
          recentAtMs: 20,
          recentLabel: "activity newer",
        },
        {
          ...item("working-edit-new", 20, false),
          recentAtMs: 1,
          recentLabel: "activity older",
        },
        pinnedOldActivity,
        pinnedNewActivity,
        {
          ...item("open-a", 3, false),
          recentAtMs: 300,
          recentLabel: "activity newer",
        },
        {
          ...item("open-b", 300, false),
          recentAtMs: 3,
          recentLabel: "activity older",
        },
      ],
      new Set(["working-activity-new", "working-edit-new"]),
      ["open-b", "open-a"],
      [pinnedOldActivity, pinnedNewActivity],
    );

    expect(groups.inProgress.map(({ id }) => id)).toEqual([
      "working-activity-new",
      "working-edit-new",
    ]);
    expect(groups.pinned.map(({ id }) => id)).toEqual([
      "pinned-first",
      "pinned-second",
    ]);
    expect(groups.open.map(({ id }) => id)).toEqual(["open-b", "open-a"]);
  });
});
