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
  type TaskChatCensusState,
} from "@/lib/bots-in-tasks/task-chat-census";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

/**
 * {@link CourierExchangePeers} of the conversation below a bot's chat or a
 * thread, from the task's own chat records as the task panel lists them:
 * every bot and thread of the task but the conversation itself, a thread
 * only under the bot the panel lists it under. A worker, and a chat the
 * task's records do not hold (a teammate's bot among them), is none. Empty
 * elsewhere.
 */
export function useCourierExchangePeers(): CourierExchangePeers {
  const scope = useCourierChatScope();
  const ownChat = scope?.chatId ?? null;
  const ownBot = scope?.botChatId ?? null;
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

interface PeersKeyMemo {
  readonly state: TaskChatCensusState;
  readonly ownChat: string;
  readonly ownBot: string;
  readonly key: string;
}

/**
 * The last key per task chats slice: a store notification that changes no
 * chat, artifact or migration answers from it without walking the chats.
 */
const keyByChats = new WeakMap<TaskChatCensusState["chats"], PeersKeyMemo>();

function exchangePeersKey(
  state: TaskChatCensusState,
  ownChat: string,
  ownBot: string,
): string {
  const memo = keyByChats.get(state.chats);
  if (
    memo !== undefined &&
    memo.ownChat === ownChat &&
    memo.ownBot === ownBot &&
    memo.state.artifacts === state.artifacts &&
    memo.state.deletedArtifacts === state.deletedArtifacts &&
    memo.state.chatMigration === state.chatMigration
  ) {
    return memo.key;
  }
  const entries: string[] = [];
  for (const chatId of state.chats.allIds) {
    if (chatId === ownChat) continue;
    const peer = exchangePeerOf(state, chatId, ownBot);
    if (peer !== null) entries.push(`${chatId}${PAIR}${peer}`);
  }
  const key = entries.join(ENTRY);
  keyByChats.set(state.chats, { state, ownChat, ownBot, key });
  return key;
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
