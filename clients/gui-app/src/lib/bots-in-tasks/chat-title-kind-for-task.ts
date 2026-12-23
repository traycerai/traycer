import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { type ChatTitleKind } from "./chat-title-kind";
import { chatTitleKindIn } from "./task-chat-census";

/**
 * {@link chatTitleKindIn} for a task by id, read from its open session the
 * way the task panel reads it; `chat` when the task is not open here.
 */
export function chatTitleKindForTask(
  taskId: string,
  chatId: string,
): ChatTitleKind {
  const handle = getOpenEpicRegistry().peek(taskId);
  if (handle === null) return "chat";
  return chatTitleKindIn(handle.store.getState(), chatId);
}
