import { useMemo } from "react";
import { displayTitle } from "@/lib/display-title";
import { useShallow } from "zustand/react/shallow";
import type { CourierChatScope } from "@/components/courier/courier-chat-scope";
import { useHostNegotiatedMethodVersions } from "@/hooks/host/use-host-negotiated-method-version";
import { useEpicStore } from "@/hooks/use-epic-store";
import { classifiableChat, isSettledBot } from "@/lib/bots-in-tasks";
import { createsThreads } from "@/lib/bots-in-tasks/start-thread";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { taskChatCensus } from "@/lib/bots-in-tasks/task-chat-census";

const BOT_NAME_FALLBACK = "Bot";

interface BotFacts {
  readonly botChatId: string;
  readonly botName: string;
  readonly botTitle: string | null;
  readonly botHostId: string | null;
  /**
   * The chat is itself a bot, and one whose reading rests on no parent the
   * task has not shown yet: a thread, and an unsettled bot, start no thread.
   */
  readonly settledBot: boolean;
}

/**
 * The scope of `chatId`'s conversation: its bot, and whether a bubble there
 * can start a thread. `null` while the chat is not in the task's rows.
 * `messageInput` is whether this chat's message box takes a person's message,
 * as the tile answers it.
 */
export function useCourierChatScopeValue(
  taskId: string,
  chatId: string,
  sessionHostId: string | null,
  messageInput: boolean,
): CourierChatScope | null {
  const facts = useEpicStore(
    useShallow((s) => botFactsOf(s, chatId, sessionHostId)),
  );
  const hostIds = useMemo(
    () => (facts === null || facts.botHostId === null ? [] : [facts.botHostId]),
    [facts],
  );
  const versions = useHostNegotiatedMethodVersions(hostIds, "epic.createChat");
  return useMemo(() => {
    if (facts === null) return null;
    return {
      taskId,
      chatId,
      hostId: sessionHostId,
      botChatId: facts.botChatId,
      botName: facts.botName,
      botTitle: facts.botTitle,
      // Only a bot's own conversation starts a thread (a thread's chat is no
      // settled bot), and only while a person may write to the bot: its
      // message box's answer, where its computer's own word wins. Its
      // computer refuses one anyway.
      canCreateThread:
        facts.settledBot &&
        messageInput &&
        facts.botHostId !== null &&
        createsThreads(versions.get(facts.botHostId) ?? null),
    };
  }, [chatId, facts, messageInput, sessionHostId, taskId, versions]);
}

/**
 * The display name of the bot owning `chatId` (or the parent bot for a
 * thread), or `null` while `chatId` is not loaded in `s`.
 */
export function courierBotNameOf(
  s: OpenEpicState,
  chatId: string,
): string | null {
  const chats = s.chats.byId;
  if (!Object.hasOwn(chats, chatId)) return null;
  const chat = chats[chatId];
  const botChatId = chat.threadOf ?? chatId;
  const bot = Object.hasOwn(chats, botChatId) ? chats[botChatId] : null;
  const botTitle = bot === null || bot.title.length === 0 ? null : bot.title;
  return botTitle ?? BOT_NAME_FALLBACK;
}

function botFactsOf(
  s: OpenEpicState,
  chatId: string,
  sessionHostId: string | null,
): BotFacts | null {
  const chats = s.chats.byId;
  if (!Object.hasOwn(chats, chatId)) return null;
  const chat = chats[chatId];
  const botChatId = chat.threadOf ?? chatId;
  // A thread whose bot the task has not loaded is not its own bot: its title
  // names the thread, so the bot goes unnamed until its chat arrives.
  const bot = Object.hasOwn(chats, botChatId) ? chats[botChatId] : null;
  const botTitle = bot === null || bot.title.length === 0 ? null : bot.title;
  return {
    botChatId,
    botName: bot === null ? BOT_NAME_FALLBACK : displayTitle(bot.title, "bot"),
    botTitle,
    botHostId: (bot ?? chat).hostId ?? sessionHostId,
    settledBot:
      chat.threadOf === undefined &&
      isSettledBot(classifiableChat(chat), taskChatCensus(s)),
  };
}
