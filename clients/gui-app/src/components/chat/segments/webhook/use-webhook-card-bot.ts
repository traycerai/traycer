import { useMemo } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { chatRow } from "@/components/task-bots/chat-rows";

/**
 * The bot whose webhooks a chat's cards are for. A thread draws the cards of
 * the bot it belongs to.
 */
export function useWebhookCardBot(
  chat: ConnectorBotKey | null,
): ConnectorBotKey | null {
  const botChatId = useMaybeEpicStore(
    ({ chats }) =>
      chat === null
        ? null
        : (chatRow(chats.byId, chat.botChatId)?.threadOf ?? chat.botChatId),
    chat?.botChatId ?? null,
  );
  const ownerUserId = useMaybeEpicStore(
    ({ chats }) =>
      botChatId === null
        ? null
        : (chatRow(chats.byId, botChatId)?.userId ?? null),
    null,
  );
  return useMemo(
    () =>
      chat === null || botChatId === null || botChatId === chat.botChatId
        ? chat
        : {
            taskId: chat.taskId,
            botOwnerKey: ownerUserId ?? chat.botOwnerKey,
            botChatId,
          },
    [chat, botChatId, ownerUserId],
  );
}
