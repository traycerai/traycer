import { useMemo } from "react";
import { useCourierChatScope } from "@/components/courier/courier-chat-scope";
import {
  NO_EXCHANGE_PEERS,
  type CourierExchangePeers,
} from "@/components/courier/courier-bot-exchanges";
import { chatRow, threadParentId } from "@/components/task-bots/chat-rows";
import { threadListedUnderBot } from "@/components/task-bots/chat-authority";
import {
  chatTitleKind,
  type ChatTitleKind,
} from "@/lib/bots-in-tasks/chat-title-kind";
import {
  taskChatCensus,
  type TaskChatCensusState,
} from "@/lib/bots-in-tasks/task-chat-census";
import type { TaskChatCensus } from "@/lib/bots-in-tasks";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

/**
 * {@link CourierExchangePeers} of the conversation below a bot's chat or a
 * thread, from the task's own chat records as the task panel lists them:
 * every bot and thread of the task but the conversation itself, a thread
 * only under the bot the panel lists it under. A worker, a chat the task's
 * records do not hold (a teammate's bot among them), and an id another
 * owner's chat also has are none. Empty elsewhere.
 */
export function useCourierExchangePeers(): CourierExchangePeers {
  const scope = useCourierChatScope();
  return useExchangePeersOf(scope?.chatId ?? null, scope?.botChatId ?? null);
}

/** The same for a chat drawn elsewhere, or not in its conversation now. */
export function useChatExchangePeers(chatId: string): CourierExchangePeers {
  const ownBot = useMaybeEpicStore((state) => {
    const chat = chatRow(state.chats.byId, chatId);
    return chat === null ? null : (chat.threadOf ?? chatId);
  }, null);
  return useExchangePeersOf(chatId, ownBot);
}

function useExchangePeersOf(
  ownChat: string | null,
  ownBot: string | null,
): CourierExchangePeers {
  const selector = useMemo(
    () => exchangePeersSelector(ownChat, ownBot),
    [ownBot, ownChat],
  );
  return useMaybeEpicStore(selector, NO_EXCHANGE_PEERS);
}

/** What the peers are read from: the task's chats and its chat record list. */
export type PeersState = TaskChatCensusState &
  Pick<OpenEpicState, "chatRecordRefs">;

/**
 * A selector of one conversation's peers that answers the same map while its
 * entries are equal, so a task update that moves no bot or thread hands the
 * projection the same map.
 */
export function exchangePeersSelector(
  ownChat: string | null,
  ownBot: string | null,
): (state: PeersState) => CourierExchangePeers {
  if (ownChat === null || ownBot === null) return () => NO_EXCHANGE_PEERS;
  let last: {
    readonly botByChat: TaskPeers["botByChat"];
    readonly peers: CourierExchangePeers;
  } | null = null;
  return (state) => {
    const { ambiguous, botByChat } = taskPeers(state);
    if (last !== null && last.botByChat === botByChat) return last.peers;
    const next = new Map<string, string>();
    for (const [chatId, bot] of botByChat) {
      if (chatId === ownChat) continue;
      // Within its own bot a line names the chat, elsewhere the bot it is of,
      // unless that bot's id could be another owner's chat.
      if (bot === ownBot) next.set(chatId, chatId);
      else if (!ambiguous.has(bot)) next.set(chatId, bot);
    }
    const held = last?.peers ?? NO_EXCHANGE_PEERS;
    const peers = sameEntries(held, next) ? held : next;
    last = { botByChat, peers };
    return peers;
  };
}

/** The part of the peers that is the same for every conversation of a task. */
interface TaskPeers {
  readonly census: TaskChatCensus;
  readonly recordRefs: PeersState["chatRecordRefs"]["byKey"];
  readonly ambiguous: ReadonlySet<string>;
  /**
   * The bot of each bot and listed thread, without the ids another owner's chat
   * also has: such an id could be either chat.
   */
  readonly botByChat: ReadonlyMap<string, string>;
}

/**
 * Held per task chats slice and read by every mounted conversation: a store
 * notification that changes no chat, census or record answers from it, and a
 * record update that leaves the same ids ambiguous keeps its bots.
 */
const taskPeersByChats = new WeakMap<TaskChatCensusState["chats"], TaskPeers>();

function taskPeers(state: PeersState): TaskPeers {
  const census = taskChatCensus(state);
  const recordRefs = state.chatRecordRefs.byKey;
  const held = taskPeersByChats.get(state.chats);
  if (held?.census === census && held.recordRefs === recordRefs) return held;
  const ids = ambiguousChatIds(state);
  const ambiguous =
    held !== undefined && sameIds(held.ambiguous, ids) ? held.ambiguous : ids;
  const next: TaskPeers = {
    census,
    recordRefs,
    ambiguous,
    botByChat:
      held?.census === census && held.ambiguous === ambiguous
        ? held.botByChat
        : botsByChat(state, census, ambiguous),
  };
  taskPeersByChats.set(state.chats, next);
  return next;
}

function botsByChat(
  state: PeersState,
  census: TaskChatCensus,
  ambiguous: ReadonlySet<string>,
): ReadonlyMap<string, string> {
  const bots = new Map<string, string>();
  for (const chatId of state.chats.allIds) {
    if (ambiguous.has(chatId)) continue;
    const bot = botOfChat(state, census, chatId);
    if (bot !== null && titleKind(state, census, bot) === "bot")
      bots.set(chatId, bot);
  }
  return bots;
}

/**
 * The ids the task's chat record list holds under more than one owner, or
 * under an owner other than the task's own record's: a fork keeps its
 * source's id, so such an id names two chats.
 */
function ambiguousChatIds(state: PeersState): ReadonlySet<string> {
  const { byKey } = state.chatRecordRefs;
  const firstOwner = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const key in byKey) {
    const { chatId, ownerUserId } = byKey[key];
    const owner = firstOwner.get(chatId);
    if (owner === undefined) firstOwner.set(chatId, ownerUserId);
    else if (owner !== ownerUserId) ambiguous.add(chatId);
  }
  for (const [chatId, owner] of firstOwner) {
    const local = chatRow(state.chats.byId, chatId)?.userId ?? null;
    if (local !== null && local !== owner) ambiguous.add(chatId);
  }
  return ambiguous;
}

function sameIds(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

function sameEntries(
  a: ReadonlyMap<string, string>,
  b: ReadonlyMap<string, string>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [key, value] of a) if (b.get(key) !== value) return false;
  return true;
}

function titleKind(
  state: TaskChatCensusState,
  census: TaskChatCensus,
  chatId: string,
): ChatTitleKind {
  const chat = chatRow(state.chats.byId, chatId);
  return chat === null ? "chat" : chatTitleKind(chat, census);
}

/** A bot's own chat id, a thread's bot's, and `null` for any other chat. */
function botOfChat(
  state: TaskChatCensusState,
  census: TaskChatCensus,
  chatId: string,
): string | null {
  switch (titleKind(state, census, chatId)) {
    case "bot":
      return chatId;
    case "thread":
      return listedThreadParent(state, chatId);
    default:
      return null;
  }
}

/** The bot the task panel lists a thread under, `null` for none. */
function listedThreadParent(
  state: TaskChatCensusState,
  chatId: string,
): string | null {
  const thread = chatRow(state.chats.byId, chatId);
  const botId = threadParentId(thread);
  const bot = botId === null ? null : chatRow(state.chats.byId, botId);
  return thread !== null &&
    bot !== null &&
    threadListedUnderBot(
      { threadOf: botId, hostId: thread.hostId, userId: thread.userId },
      bot,
    )
    ? bot.id
    : null;
}

/**
 * The chats that stand for `chat` in its conversation with `other`, by the
 * same rules a line names them: a bot with the threads the task panel lists
 * under it, when `other` is not one of its own chats; any other chat alone.
 * A thread whose id another owner's chat also has stands for nothing, and a
 * bot with such an id stands alone, with none of its threads. So a bot and
 * one of its own threads have an exact conversation, and two bots have one
 * that holds their threads too, whichever of them it was opened from.
 */
export function conversationSideOf(
  state: PeersState,
  chat: string,
  other: string,
): ReadonlyArray<string> {
  const { census, ambiguous, botByChat } = taskPeers(state);
  if (titleKind(state, census, chat) !== "bot") return [chat];
  if (ambiguous.has(chat) || botOfChat(state, census, other) === chat)
    return [chat];
  const threads = [...botByChat].flatMap(([chatId, bot]) =>
    bot === chat && chatId !== chat ? [chatId] : [],
  );
  return [chat, ...threads];
}
