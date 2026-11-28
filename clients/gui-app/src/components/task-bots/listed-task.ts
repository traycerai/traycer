import { useMemo } from "react";
import {
  groupInputFromTask,
  hiddenTaskId,
  type TaskListBadgeColor,
  type TaskListGroupInput,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import { useCloudEpicTasksQuery } from "@/hooks/epics/use-cloud-epic-tasks-query";
import { LIST_CLOUD_TASKS_REQUEST } from "@/lib/cloud-epic-tasks-query";
import { nextFactoryBadgeColor } from "./intro-draft-list";

/**
 * The person's tasks as the task list reads them, archived and deleted ones
 * left out. The list is cloud-backed, so every computer answers it the same.
 */
function useListedTaskRows(): readonly TaskListGroupInput[] {
  const query = useCloudEpicTasksQuery(LIST_CLOUD_TASKS_REQUEST, {
    enabled: true,
  });
  return useMemo(() => {
    const rows: TaskListGroupInput[] = [];
    for (const task of query.tasks) {
      if (hiddenTaskId(task) !== null) continue;
      const row = groupInputFromTask(task);
      if (row !== null) rows.push(row);
    }
    return rows;
  }, [query.tasks]);
}

/** `taskId`'s row in the person's task list; `null` until the list names it. */
export function useListedTask(taskId: string): TaskListGroupInput | null {
  const rows = useListedTaskRows();
  return rows.find((row) => row.id === taskId) ?? null;
}

/** The colour a task takes when it is made a factory now. */
export function useNextFactoryBadgeColor(): TaskListBadgeColor {
  const rows = useListedTaskRows();
  return nextFactoryBadgeColor(
    rows.filter((row) => row.kind === "factory").map((row) => row.badgeColor),
  );
}

/** The bot a factory's people talk to; `null` for a task that is not a factory. */
export function useFactoryContactChatId(taskId: string): string | null {
  const row = useListedTask(taskId);
  return row !== null && row.kind === "factory" ? row.contactChatId : null;
}
