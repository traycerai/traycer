import { useMemo } from "react";
import {
  groupInputFromTask,
  hiddenTaskId,
  type TaskListBadgeColor,
  type TaskListGroupInput,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import { useEpicGetTaskContexts } from "@/hooks/epic/use-epic-get-task-contexts-query";
import { useCloudEpicTasksQuery } from "@/hooks/epics/use-cloud-epic-tasks-query";
import { LIST_CLOUD_TASKS_REQUEST } from "@/lib/cloud-epic-tasks-query";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { nextFactoryBadgeColor } from "./intro-draft-list";

const NO_TASK_IDS: readonly string[] = [];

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

/**
 * `taskId`'s row in the person's task list, or read for that task alone when
 * no page of the list loaded so far names it (an older task opened directly);
 * `null` until either answers.
 */
export function useListedTask(taskId: string): TaskListGroupInput | null {
  const rows = useListedTaskRows();
  const listed = rows.find((row) => row.id === taskId) ?? null;
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const unlisted = listed === null;
  const contextIds = useMemo(
    () => (unlisted ? [taskId] : NO_TASK_IDS),
    [taskId, unlisted],
  );
  const contexts = useEpicGetTaskContexts(contextIds, userId, {
    enabled: cloudAuthorized,
  });
  if (listed !== null) return listed;
  const task = contexts.tasksById.get(taskId);
  if (task === undefined || hiddenTaskId(task) !== null) return null;
  return groupInputFromTask(task);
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
