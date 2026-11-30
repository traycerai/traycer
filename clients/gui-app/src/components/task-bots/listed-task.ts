import { useMemo } from "react";
import type {
  TaskListBadgeColor,
  TaskListGroupInput,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import { useOpenTaskFacts } from "@/components/layout/tabs/side-strip/task-list-tab-rows";
import { nextFactoryBadgeColor } from "./intro-draft-list";

const NO_TASK_IDS: readonly string[] = [];

/**
 * `taskId`'s row as the task list reads it; `null` until a read names the
 * task.
 */
export function useListedTask(taskId: string): TaskListGroupInput | null {
  const taskIds = useMemo(() => [taskId], [taskId]);
  return useOpenTaskFacts(taskIds).byId.get(taskId) ?? null;
}

/** The colour a task takes when it is made a factory now. */
export function useNextFactoryBadgeColor(): TaskListBadgeColor {
  const { byId } = useOpenTaskFacts(NO_TASK_IDS);
  return nextFactoryBadgeColor(
    [...byId.values()]
      .filter((row) => row.kind === "factory")
      .map((row) => row.badgeColor),
  );
}
