import { useMemo } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { chatRow, threadParentId } from "@/components/task-bots/chat-rows";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useListedCloudChat } from "@/lib/bots-in-tasks/unlabelled-cloud-chat";
import type {
  ChatsSlice,
  ChatProjection,
} from "@/stores/epics/open-epic/types";

/**
 * The task's record of a chat of the bot's owner. A fork keeps its source's
 * id, so a record of another owner is another chat.
 */
export function ownersChatRow(
  chats: ChatsSlice,
  ownerUserId: string,
  chatId: string,
): ChatProjection | null {
  const chat = chatRow(chats.byId, chatId);
  return chat === null || (chat.userId !== null && chat.userId !== ownerUserId)
    ? null
    : chat;
}

/**
 * The bot whose webhooks a chat's cards are for. A thread draws the cards of
 * the bot it belongs to, which has the thread's owner. The task's own records
 * hold no teammate's thread, so the cloud's list says whose that one is.
 */
export function useWebhookCardBot(
  chat: ConnectorBotKey | null,
): ConnectorBotKey | null {
  // Undefined while the task has no record of the chat.
  const recorded = useMaybeEpicStore(({ chats }) => {
    if (chat === null) return null;
    const row = ownersChatRow(chats, chat.botOwnerKey, chat.botChatId);
    return row === null ? undefined : threadParentId(row);
  }, undefined);
  const listed = useListedCloudChat({
    epicId: chat?.taskId ?? "",
    ownerUserId:
      chat === null || recorded !== undefined ? null : chat.botOwnerKey,
    chatId: chat?.botChatId ?? "",
  });
  const threadOf = recorded ?? listed?.threadOf ?? null;
  return useMemo(
    () =>
      chat === null || threadOf === null
        ? chat
        : { ...chat, botChatId: threadOf },
    [chat, threadOf],
  );
}

/** The computer the bot is on, or null while the app does not know it. */
export function useWebhookBotHostId(bot: ConnectorBotKey): string | null {
  const recorded = useMaybeEpicStore(
    ({ chats }) =>
      ownersChatRow(chats, bot.botOwnerKey, bot.botChatId)?.hostId ?? null,
    null,
  );
  const listed = useListedCloudChat({
    epicId: bot.taskId,
    ownerUserId: recorded === null ? bot.botOwnerKey : null,
    chatId: bot.botChatId,
  });
  return recorded ?? listed?.ownerHostId ?? null;
}
