import type { QueryClient } from "@tanstack/react-query";
import { invalidateTaskLists } from "@/hooks/chats/use-chat-continue-here";
import { invalidateTaskListsAfterTaskChange } from "@/hooks/epic/use-epic-set-task-kind-mutation";

/** Every read a moved chat's old owner or computer shows. */
const MOVED_TASK_READS = [
  "epic.listCloudChats",
  "epic.listTaskHosts",
  "epic.listCollaborators",
  "epic.listChatRecords",
];

export function rereadMovedTask(
  queryClient: QueryClient,
  epicId: string,
  userId: string,
): void {
  invalidateTaskListsAfterTaskChange(
    queryClient,
    userId.length === 0 ? null : userId,
    epicId,
  );
  void invalidateTaskLists(queryClient, epicId, MOVED_TASK_READS);
}
