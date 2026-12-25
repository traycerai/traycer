import { useMemo } from "react";
import type { OutsideBot } from "@/components/chat/outside-bot";
import { chatRow } from "@/components/task-bots/chat-rows";
import { connectorBotKeyOf } from "@/hooks/bot-connectors/connector-bot-key";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { chatMascot } from "@/lib/task-bots/mascot-mark";
import type { ServiceRowBot } from "./service-row-view";

/**
 * A chat's bot, for its row in a chat service. Null while the task has not
 * loaded it, and for one with no owner or computer on record: no server knows
 * such a bot.
 */
export function useServiceRowBot(bot: OutsideBot | null): ServiceRowBot | null {
  const chat = useMaybeEpicStore(
    (state) => (bot === null ? null : chatRow(state.chats.byId, bot.botChatId)),
    null,
  );
  return useMemo(() => {
    if (bot === null || chat === null || chat.hostId === null) return null;
    const key = connectorBotKeyOf(bot.taskId, chat);
    if (key === null) return null;
    const appearance = chat.appearance ?? null;
    return {
      key,
      name: bot.name,
      hostId: chat.hostId,
      saved: { appearance, look: chatMascot(chat.id, appearance) },
    };
  }, [bot, chat]);
}
