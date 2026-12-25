import { useCallback, useMemo } from "react";
import { useCourierChatScope } from "@/components/courier/courier-chat-scope";
import {
  NO_EXCHANGE_PEERS,
  type CourierExchangePeers,
} from "@/components/courier/courier-bot-exchanges";
import { chatRow, threadParentId } from "@/components/task-bots/chat-rows";
import { threadListedUnderBot } from "@/components/task-bots/chat-authority";
import {
  chatTitleKindIn,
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
  const selector = useCallback(
    (state: OpenEpicState) =>
      ownChat === null || ownBot === null
        ? ""
        : exchangePeersKey(state, ownChat, ownBot),
    [ownBot, ownChat],
  );
  // A string, equal while the answer is, so a task update that moves no bot
  // or thread hands the projection the same map.
  const key = useMaybeEpicStore(selector, "");
  return useMemo(() => exchangePeersFromKey(key), [key]);
}

const ENTRY = "\u0001";
const PAIR = "\u0000";

/** What the peers are read from: the task's chats and its chat record list. */
export type PeersState = TaskChatCensusState &
  Pick<OpenEpicState, "chatRecordRefs">;

interface PeersKeyMemo {
  readonly census: TaskChatCensus;
  readonly chatRecordRefs: PeersState["chatRecordRefs"];
  readonly ownChat: string;
  readonly ownBot: string;
  readonly key: string;
}

/**
 * The last key per task chats slice: a store notification that changes no
 * chat, census or record refs answers from it without walking the chats.
 */
const keyByChats = new WeakMap<TaskChatCensusState["chats"], PeersKeyMemo>();

function exchangePeersKey(
  state: PeersState,
  ownChat: string,
  ownBot: string,
): string {
  const census = taskChatCensus(state);
  const memo = keyByChats.get(state.chats);
  if (
    memo !== undefined &&
    memo.ownChat === ownChat &&
    memo.ownBot === ownBot &&
    memo.census === census &&
    memo.chatRecordRefs === state.chatRecordRefs
  ) {
    return memo.key;
  }
  const ambiguous = ambiguousChatIds(state);
  const entries: string[] = [];
  for (const chatId of state.chats.allIds) {
    if (chatId === ownChat) continue;
    const peer = exchangePeerOf(state, chatId, ownBot);
    // An id another owner's chat also has could be either chat, and so
    // could a thread of such a bot: neither is named.
    if (peer === null || ambiguous.has(chatId) || ambiguous.has(peer)) {
      continue;
    }
    entries.push(`${chatId}${PAIR}${peer}`);
  }
  const key = entries.join(ENTRY);
  keyByChats.set(state.chats, {
    census,
    chatRecordRefs: state.chatRecordRefs,
    ownChat,
    ownBot,
    key,
  });
  return key;
}

/**
 * The ids the task's chat record list holds under more than one owner, or
 * under an owner other than the task's own record's: a fork keeps its
 * source's id, so such an id names two chats.
 */
function ambiguousChatIds(state: PeersState): ReadonlySet<string> {
  const owners = new Map<string, Set<string>>();
  for (const ref of Object.values(state.chatRecordRefs.byKey)) {
    const held = owners.get(ref.chatId) ?? new Set<string>();
    held.add(ref.ownerUserId);
    owners.set(ref.chatId, held);
  }
  const ambiguous = new Set<string>();
  for (const [chatId, held] of owners) {
    const local = chatRow(state.chats.byId, chatId)?.userId ?? null;
    if (held.size > 1 || (local !== null && !held.has(local))) {
      ambiguous.add(chatId);
    }
  }
  return ambiguous;
}

function exchangePeersFromKey(key: string): CourierExchangePeers {
  if (key.length === 0) return NO_EXCHANGE_PEERS;
  const peers = new Map<string, string>();
  for (const entry of key.split(ENTRY)) {
    const at = entry.indexOf(PAIR);
    peers.set(entry.slice(0, at), entry.slice(at + PAIR.length));
  }
  return peers;
}

/**
 * The chat a line names for a message to `chatId`: the chat itself within
 * `ownBot`, the bot it belongs to within another bot, `null` for a chat no
 * bot holds.
 */
function exchangePeerOf(
  state: TaskChatCensusState,
  chatId: string,
  ownBot: string,
): string | null {
  const bot = botOfChat(state, chatId);
  if (bot === null || chatTitleKindIn(state, bot) !== "bot") return null;
  return bot === ownBot ? chatId : bot;
}

/** A bot's own chat id, a thread's bot's, and `null` for any other chat. */
function botOfChat(state: TaskChatCensusState, chatId: string): string | null {
  switch (chatTitleKindIn(state, chatId)) {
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
  if (chatTitleKindIn(state, chat) !== "bot") return [chat];
  if (botOfChat(state, other) === chat) return [chat];
  const ambiguous = ambiguousChatIds(state);
  // A bot whose id another owner's chat also has could be either, so no
  // thread stands for it.
  if (ambiguous.has(chat)) return [chat];
  const threads = state.chats.allIds.filter(
    (chatId) =>
      !ambiguous.has(chatId) &&
      chatTitleKindIn(state, chatId) === "thread" &&
      listedThreadParent(state, chatId) === chat,
  );
  return [chat, ...threads];
}
