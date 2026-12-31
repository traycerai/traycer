import { useMemo } from "react";
import { useCloudEpicTasksQuery } from "@/hooks/epics/use-cloud-epic-tasks-query";
import {
  chatSearchTaskIndex,
  type ChatSearchTask,
} from "@/lib/chat-search/chat-search-results";

/**
 * Tasks for chat search results to name, indexed once per task-list change
 * rather than looked up per row. Reads the same cached task list the Start
 * page renders, so a task the window has never opened still has a name.
 *
 * The list is what that query has loaded - its first page plus any "Show more"
 * tails - so a task beyond it has no entry and its results render no name.
 */
export function useChatSearchTasks(): ReadonlyMap<string, ChatSearchTask> {
  const { tasks } = useCloudEpicTasksQuery(undefined, { enabled: true });
  return useMemo(() => chatSearchTaskIndex(tasks), [tasks]);
}
