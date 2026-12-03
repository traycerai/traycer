import { useMemo } from "react";
import type {
  TaskListBadgeColor,
  TaskListGroupInput,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import { useOpenTaskFacts } from "@/components/layout/tabs/side-strip/task-list-tab-rows";
import { nextFactoryBadgeColor } from "./intro-draft-list";

const NO_TASK_IDS: readonly string[] = [];
/**
 * No tab serves the task here: its home is read from the list's own host,
 * which is the host a conversion is sent to.
 */
const NO_SERVING_HOSTS: ReadonlyMap<string, string> = new Map();

/** A task as the task list reads it. */
export interface ListedTask {
  /** `null` until a read names the task. */
  readonly row: TaskListGroupInput | null;
  /** Its read by id is still on its way. */
  readonly reading: boolean;
}

/** `taskId` as the task list reads it. */
export function useListedTask(taskId: string): ListedTask {
  const taskIds = useMemo(() => [taskId], [taskId]);
  const facts = useOpenTaskFacts(taskIds, NO_SERVING_HOSTS);
  return {
    row: facts.byId.get(taskId) ?? null,
    reading: facts.readingIds.has(taskId),
  };
}

/** The colour a task takes when it is made a factory now. */
export function useNextFactoryBadgeColor(): TaskListBadgeColor {
  const { byId } = useOpenTaskFacts(NO_TASK_IDS, NO_SERVING_HOSTS);
  return nextFactoryBadgeColor(
    [...byId.values()]
      .filter((row) => row.kind === "factory")
      .map((row) => row.badgeColor),
  );
}
