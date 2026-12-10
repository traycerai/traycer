import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { type ChatTitleKind } from "./chat-title-kind";
import { chatTitleKindIn } from "./task-chat-census";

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
