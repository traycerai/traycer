import { useCallback } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { owningBotId } from "@/components/chat/composer/picker/task-bot-mention-entries";
import { chatRow } from "@/components/task-bots/chat-rows";
import { connectorBotKeyOf } from "@/hooks/bot-connectors/connector-bot-key";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { taskChatCensus } from "@/lib/bots-in-tasks/task-chat-census";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

/**
 * The key of the bot a chat belongs to: its own for a bot, its bot's for a
 * thread or a worker. What a person sets for a bot covers all of them. Null
 * for a chat in no bot, or while its rows are not all loaded.
 */
export function useOwningBotKey(
  chat: { readonly epicId: string; readonly chatId: string } | null,
): ConnectorBotKey | null {
  const chatId = chat?.chatId ?? null;
  const bot = useMaybeEpicStore(
    useCallback(
      (state: OpenEpicState) => {
        if (chatId === null) return null;
        const rows = state.chats.byId;
        const botId = owningBotId(rows, chatId, taskChatCensus(state));
        return botId === null ? null : chatRow(rows, botId);
      },
      [chatId],
    ),
    null,
  );
  return chat === null || bot === null
    ? null
    : connectorBotKeyOf(chat.epicId, bot);
}
