import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { chatTitleKind, type ChatTitleKind } from "./chat-title-kind";
import { chatTitleKindIn, taskChatCensus } from "./task-chat-census";

/**
 * The kind a chat of the open task is named by, as the task panel reads it.
 * Tolerant: `chat` outside a task session or for a chat the task does not
 * hold, which keeps the word every other chat surface uses.
 */
export function useChatTitleKind(chatId: string | null): ChatTitleKind {
  return useMaybeEpicStore<ChatTitleKind>(
    (state) => (chatId === null ? "chat" : chatTitleKindIn(state, chatId)),
    "chat",
  );
}

/** A qualified row can differ from the task's by-id projection. */
export function useChatTitleKindForProjection(
  row: ChatProjection | null,
): ChatTitleKind {
  return useMaybeEpicStore<ChatTitleKind>(
    (state) =>
      row === null ? "chat" : chatTitleKind(row, taskChatCensus(state)),
    "chat",
  );
}
