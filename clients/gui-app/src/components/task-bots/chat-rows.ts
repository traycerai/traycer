import { useEpicStore } from "@/hooks/use-epic-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

export function chatRow(
  chats: Readonly<Record<string, ChatProjection>>,
  chatId: string,
): ChatProjection | null {
  if (!Object.hasOwn(chats, chatId)) return null;
  return chats[chatId];
}

/** The bot a thread belongs to, or null for a chat that is not a thread. */
export function threadParentId(chat: ChatProjection | null): string | null {
  const threadOf = chat?.threadOf;
  if (threadOf === undefined || threadOf.length === 0) return null;
  return threadOf;
}

/**
 * The bot a chat belongs to: a thread's parent, otherwise the chat itself.
 * Null while the chat's row is not loaded.
 */
export function useOwningBotChatId(chatId: string): string | null {
  return useEpicStore((state) => {
    const chat = chatRow(state.chats.byId, chatId);
    if (chat === null) return null;
    return threadParentId(chat) ?? chat.id;
  });
}
