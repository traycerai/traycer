import { taskChatRole } from "@/components/task-bots/chat-rows";
import { isNewTaskBotPending } from "@/lib/bots-in-tasks/new-task-bot";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { chatRowUntold } from "@/lib/chats/chat-row-untold";
import type { TranscriptIndex } from "@/stores/chats/transcript-window";
import { readCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";

/**
 * The index a chat's first stream asks for: that of the view the chat is about
 * to be drawn in, so the rows on screen are the ones that arrive first. Only a
 * bot's chat and its threads have a Focused view. A chat whose row the task has
 * not been told yet may be one of them, so it does not open in Detailed.
 *
 * Read once as the session opens. The tile decides the view as it draws
 * (`useCourierChatSkin`), and a view this did not name gets its own window.
 */
export function transcriptIndexToOpen(chat: {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
}): TranscriptIndex {
  const { epicId, chatId, hostId } = chat;
  const task = getOpenEpicRegistry().peek(epicId)?.store.getState();
  const row =
    task !== undefined && Object.hasOwn(task.chats.byId, chatId)
      ? task.chats.byId[chatId]
      : null;
  const role =
    task === undefined || row === null ? null : taskChatRole(task, chatId);
  const isBots =
    role === "bot" ||
    role === "thread" ||
    (row === null && isNewTaskBotPending(hostId, epicId, chatId));
  const mayBeBots = task === undefined || chatRowUntold(task, chatId);
  if (!isBots && !mayBeBots) return "detailed";
  return readCourierDetailedView(chatId, row?.oldHistory?.state ?? null)
    ? "detailed"
    : "focused";
}
