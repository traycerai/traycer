import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import type { CourierChatScope } from "@/components/courier/courier-chat-scope";
import { useHostNegotiatedMethodVersions } from "@/hooks/host/use-host-negotiated-method-version";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  censusOf,
  classifiableChat,
  isSettledBot,
  taskArtifactIds,
} from "@/lib/bots-in-tasks";
import { createsThreads } from "@/lib/bots-in-tasks/start-thread";
import { useChatPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

const BOT_NAME_FALLBACK = "Bot";

interface BotFacts {
  readonly botChatId: string;
  readonly botName: string;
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
  // A thread is started only under a bot a person may write to. In the bot's
  // own conversation that is its message box's answer, where its computer's
  // own word wins; in a thread's, the bot's powers as the task reads them.
  // Its computer refuses one anyway.
  const botPowersOpen =
    useChatPowers(facts?.botChatId ?? chatId, facts?.botHostId ?? null) ===
    "full";
  return useMemo(() => {
    if (facts === null) return null;
    const botOpen = facts.botChatId === chatId ? messageInput : botPowersOpen;
    return {
      taskId,
      chatId,
      hostId: sessionHostId,
      botChatId: facts.botChatId,
      botName: facts.botName,
      canCreateThread:
        facts.settledBot &&
        botOpen &&
        facts.botHostId !== null &&
        createsThreads(versions.get(facts.botHostId) ?? null),
    };
  }, [
    botPowersOpen,
    chatId,
    facts,
    messageInput,
    sessionHostId,
    taskId,
    versions,
  ]);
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
  const bot = Object.hasOwn(chats, botChatId) ? chats[botChatId] : chat;
  return {
    botChatId,
    botName: bot.title.length === 0 ? BOT_NAME_FALLBACK : bot.title,
    botHostId: bot.hostId ?? sessionHostId,
    settledBot:
      chat.threadOf === undefined &&
      isSettledBot(
        classifiableChat(chat),
        censusOf({
          chatIds: s.chats.allIds,
          artifactIds: taskArtifactIds(s),
        }),
      ),
  };
}
