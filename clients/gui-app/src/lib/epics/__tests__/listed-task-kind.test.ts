import { describe, expect, it } from "vitest";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import type { ListTaskLight } from "@traycer/protocol/host/epic/unary-schemas";
import {
  buildHistoryItemsFromTasks,
  EMPTY_LOCAL_HOMED_TASK_IDS,
} from "@/components/home/data/home-page.data";
import { groupInputFromTask } from "@/components/layout/tabs/side-strip/task-list-grouping";
import {
  ACCOUNT,
  taskLight,
} from "@/lib/view-replica/__tests__/replica-fixtures";

describe("the assistant's task in lists of tasks", () => {
  it("is left out by its kind or, with none, by its id, and other tasks keep their kinds", () => {
    const tasks: ReadonlyArray<ListTaskLight> = [
      { ...taskLight("named", null), kind: "assistant" },
      taskLight(assistantTaskIdFor(ACCOUNT), null),
      { ...taskLight("ordinary", null), kind: "task" },
      { ...taskLight("factory", null), kind: "factory" },
    ];
    const listedTasks = tasks.map((task) => ({
      ...task,
      listedByPeerId: "host-1",
    }));
    const listed = [
      ["ordinary", "task"],
      ["factory", "factory"],
    ];

    expect(
      buildHistoryItemsFromTasks(
        listedTasks,
        0,
        ACCOUNT,
        EMPTY_LOCAL_HOMED_TASK_IDS,
      ).map((item) => [item.epicId, item.kind]),
    ).toEqual(listed);
    expect(
      tasks.flatMap((task) => {
        const row = groupInputFromTask(task);
        return row === null ? [] : [[row.id, row.kind]];
      }),
    ).toEqual(listed);
  });
});
