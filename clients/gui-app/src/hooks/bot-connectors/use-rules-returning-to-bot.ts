import { useQuery } from "@tanstack/react-query";
import { owningBotId } from "@/components/chat/composer/picker/task-bot-mention-entries";
import { connectorBotKeyOf } from "@/hooks/bot-connectors/connector-bot-key";
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { useBotInUseQuery } from "@/hooks/bot-connectors/use-bot-in-use";
import { isBotKey } from "@/hooks/bot-triggers/bot-trigger-model";
import {
  botBindingsQueryOptions,
  UNKEYED_BOT,
} from "@/hooks/bot-triggers/use-bot-connector-bindings";
import { useEpicStore } from "@/hooks/use-epic-store";
import { taskChatCensus } from "@/lib/bots-in-tasks/task-chat-census";
import { displayTitle } from "@/lib/display-title";
import { rulesReturnSentence } from "@/lib/task-bots/bot-rules-copy";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/**
 * What a delete of `deletedIds`, threads and workers under one bot, says
 * about the rules they receive for it: those go back to the bot. `null` while
 * they receive none, or that is not known.
 */
export function useRulesReturningToBot(
  chatId: string,
  deletedIds: readonly string[],
  enabled: boolean,
): string | null {
  const { epicId } = useOpenEpicHandle();
  const viewer = useBotConnectorViewer();
  const bot = useEpicStore((state): ChatProjection | null => {
    const botId = owningBotId(state.chats.byId, chatId, taskChatCensus(state));
    if (botId === null || !Object.hasOwn(state.chats.byId, botId)) return null;
    return state.chats.byId[botId];
  });
  const botKey = bot === null ? null : connectorBotKeyOf(epicId, bot);
  const asks =
    enabled &&
    bot !== null &&
    !deletedIds.includes(bot.id) &&
    botKey !== null &&
    isBotKey(botKey);
  const bindings = useQuery({
    ...botBindingsQueryOptions(viewer, botKey ?? UNKEYED_BOT, asks),
    // The bot may have handed a rule over since another view read the list.
    staleTime: 0,
  });
  const returning = asks
    ? (bindings.data?.bindings ?? []).filter(
        ({ receiverChatId }) =>
          typeof receiverChatId === "string" &&
          deletedIds.includes(receiverChatId),
      )
    : [];
  // The rules' names, in each service's own words.
  const inUse = useBotInUseQuery(botKey, returning.length > 0);
  if (bot === null || returning.length === 0) return null;
  const ids = new Set(returning.map((binding) => binding.id));
  const rules = (inUse.data ?? []).filter(
    ({ bindingId }) => bindingId !== null && ids.has(bindingId),
  );
  return rules.length === 0
    ? null
    : rulesReturnSentence(
        rules,
        deletedIds.length === 1 ? "Its" : "Their",
        displayTitle(bot.title, "bot"),
      );
}
