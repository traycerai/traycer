import { useCallback, useContext, useMemo, useSyncExternalStore } from "react";
import { displayTitle } from "@/lib/display-title";
import { useShallow } from "zustand/react/shallow";
import { ChatSessionHandleContext } from "@/components/courier/chat-history-fact";
import type { CourierChatScope } from "@/components/courier/courier-chat-scope";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useHostNegotiatedMethodVersions } from "@/hooks/host/use-host-negotiated-method-version";
import { useMaybeEpicStoreWhen } from "@/hooks/use-epic-store";
import { classifiableChat, isSettledBot } from "@/lib/bots-in-tasks";
import {
  createsThreads,
  sendsThreadDrafts,
} from "@/lib/bots-in-tasks/start-thread";
import { effectiveChatAccessVerdict } from "@/stores/chats/chat-session-store";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { taskChatCensus } from "@/lib/bots-in-tasks/task-chat-census";

const BOT_NAME_FALLBACK = "Bot";

interface BotFacts {
  readonly botChatId: string;
  readonly botName: string;
  readonly botTitle: string | null;
  readonly botHostId: string | null;
  /**
   * The chat is itself a bot, and one whose reading rests on no parent the
   * task has not shown yet: an unsettled bot starts no thread.
   */
  readonly settledBot: boolean;
  /**
   * The chat is a thread that can start another thread of its bot: the
   * viewer's own live bot, with the thread, on the tab's computer
   * (`sideConversationOf`). Whether the thread's own session takes the
   * person's writes is read from the tile (`useWritableSession`).
   */
  readonly threadOfOwnBot: boolean;
}

/**
 * The scope of `chatId`'s conversation: its bot, and whether a bubble there
 * can start a thread. `null` while the chat is not in the task's rows.
 * `messageInput` is whether this chat's message box takes a person's message,
 * as the tile answers it.
 */
export function useCourierChatScopeValue(
  taskId: string,
  chatId: string | null,
  sessionHostId: string | null,
  messageInput: boolean,
): CourierChatScope | null {
  const facts = useMaybeEpicStoreWhen(
    useShallow((s) =>
      chatId !== null ? botFactsOf(s, chatId, sessionHostId) : null,
    ),
    null,
    chatId !== null,
  );
  const hostIds = useMemo(
    () => (facts === null || facts.botHostId === null ? [] : [facts.botHostId]),
    [facts],
  );
  const versions = useHostNegotiatedMethodVersions(hostIds, "epic.createChat");
  const writableSession = useWritableSession(chatId);
  const assistantTask = useIsAssistantTask(chatId === null ? null : taskId);
  return useMemo(() => {
    if (facts === null || chatId === null) return null;
    const version =
      facts.botHostId === null ? null : (versions.get(facts.botHostId) ?? null);
    return {
      taskId,
      chatId,
      hostId: sessionHostId,
      botChatId: facts.botChatId,
      botName: facts.botName,
      botTitle: facts.botTitle,
      // Only while a person may write here: its message box's answer, where
      // its computer's own word wins. A bot's own conversation starts a
      // thread from a bubble; its computer refuses one anyway. A thread of the
      // viewer's own bot starts another thread of that bot only in its own
      // live session the person may write in (a published copy's box, and a
      // box some refusals leave open, are not), on a computer that takes the
      // draft's first Send. The assistant task starts none.
      canCreateThread:
        !assistantTask &&
        messageInput &&
        facts.botHostId !== null &&
        (facts.settledBot
          ? createsThreads(version)
          : facts.threadOfOwnBot &&
            writableSession &&
            sendsThreadDrafts(version)),
    };
  }, [
    assistantTask,
    chatId,
    facts,
    messageInput,
    sessionHostId,
    taskId,
    versions,
    writableSession,
  ]);
}

/**
 * Whether the tile's own live session of `chatId` (`ChatSessionHandleContext`)
 * says its host takes the person's writes: an `allowed` verdict. A published
 * copy (`inapplicable`), a refusal that leaves the message box open
 * (`task-denied`, `not-owner`) and a verdict not settled yet do not.
 */
function useWritableSession(chatId: string | null): boolean {
  const handle = useContext(ChatSessionHandleContext);
  const bound = handle !== null && handle.chatId === chatId ? handle : null;
  const subscribe = useCallback(
    (onChange: () => void) =>
      bound === null ? () => undefined : bound.store.subscribe(onChange),
    [bound],
  );
  return useSyncExternalStore(
    subscribe,
    () =>
      bound !== null &&
      effectiveChatAccessVerdict(bound.store.getState()).kind === "allowed",
  );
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

/** The bot `chatId` is or is a thread of, and its name; `null` while `chatId` is not loaded in `s`. */
export function botOfChat(
  s: OpenEpicState,
  chatId: string,
): Pick<BotFacts, "botChatId" | "botName"> | null {
  const chats = s.chats.byId;
  if (!Object.hasOwn(chats, chatId)) return null;
  const botChatId = chats[chatId].threadOf ?? chatId;
  // A thread whose bot the task has not loaded is not its own bot: its title
  // names the thread, so the bot goes unnamed until its chat arrives.
  const bot = Object.hasOwn(chats, botChatId) ? chats[botChatId] : null;
  return {
    botChatId,
    botName: bot === null ? BOT_NAME_FALLBACK : displayTitle(bot.title, "bot"),
  };
}

function botFactsOf(
  s: OpenEpicState,
  chatId: string,
  sessionHostId: string | null,
): BotFacts | null {
  const named = botOfChat(s, chatId);
  if (named === null) return null;
  const chats = s.chats.byId;
  const chat = chats[chatId];
  const bot = Object.hasOwn(chats, named.botChatId)
    ? chats[named.botChatId]
    : null;
  const botTitle = bot === null || bot.title.length === 0 ? null : bot.title;
  return {
    ...named,
    botTitle,
    botHostId: (bot ?? chat).hostId ?? sessionHostId,
    settledBot:
      chat.threadOf === undefined &&
      isSettledBot(classifiableChat(chat), taskChatCensus(s)),
    threadOfOwnBot: threadOfOwnBot(chat, bot, sessionHostId),
  };
}

/** {@link BotFacts.threadOfOwnBot}, as `sideConversationOf` routes it. */
function threadOfOwnBot(
  chat: ChatProjection,
  bot: ChatProjection | null,
  sessionHostId: string | null,
): boolean {
  return (
    chat.chatKind === "thread" &&
    bot !== null &&
    bot.chatKind === "bot" &&
    bot.ownedByViewer &&
    bot.userId === chat.userId &&
    bot.archivedAt === null &&
    sessionHostId !== null &&
    bot.hostId === sessionHostId &&
    chat.hostId === sessionHostId
  );
}
