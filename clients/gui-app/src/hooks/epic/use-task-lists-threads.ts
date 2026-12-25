import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";

/**
 * Whether the task's lists have a place for threads. The assistant task starts
 * none, so it has one only while it still holds a thread.
 */
export function useTaskListsThreads(epicId: string): boolean {
  const ordinaryTask = !useIsAssistantTask(epicId);
  return useMaybeEpicStore(
    (state) =>
      ordinaryTask ||
      Object.values(state.chats.byId).some(
        (chat) => chat.chatKind === "thread",
      ),
    ordinaryTask,
  );
}
