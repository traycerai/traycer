import type {
  CloudChatSummaryV13,
  CloudChatSummaryV14,
} from "@traycer/protocol/host/epic/cloud-chat-kind";
import { isUnlabelledCloudChat } from "@/lib/bots-in-tasks/unlabelled-cloud-chat";
import {
  inBotsOrderingByStart,
  type BotsOrdering,
} from "@/lib/bots-in-tasks/bots-ordering";
import {
  cloudChatLastActiveAt,
  cloudChatRowKey,
} from "@/lib/chats/unified-chat-list";
import { displayTitle } from "@/lib/display-title";
import { cloudChatRoles } from "./cloud-chat-roles";
import {
  threadDisplayRows,
  type ThreadDisplayRow,
} from "./thread-display-rows";

/**
 * A teammate's bot in the task, as the task's cloud chat list shows it, with
 * the threads branched from it.
 */
export interface TeammateTaskBot {
  /** The row's identity triple (`cloudChatRowKey`): a `chatId` alone is not unique. */
  readonly key: string;
  readonly chat: CloudChatSummaryV14;
  /**
   * Its own computer has not labelled it yet: it is listed by its position,
   * and the threads that computer would make of its chats are not known.
   */
  readonly unlabelled: boolean;
  /** By when each was started, newest first. */
  readonly threads: ReadonlyArray<CloudChatSummaryV14>;
}

/**
 * A chat by the computer that holds it, which mints its chat ids. It names a
 * chat created on a team's computer before its record says who owns it.
 */
export function chatOnHostKey(hostId: string, chatId: string): string {
  return `host:${hostId}:${chatId}`;
}

/**
 * Whether the viewer's own list shows the chat. A team's computer that serves
 * the task records every member's chats. A team's chat is in that list only
 * once it is recorded, which can be long after the cloud has it.
 */
function inOwnList(
  chat: CloudChatSummaryV14,
  recorded: ReadonlySet<string>,
): boolean {
  const { chatId, ownerUserId } = chat.identity;
  return (
    recorded.has(cloudChatRowKey(chat.identity)) ||
    recorded.has(chatOnHostKey(chat.ownerHostId, chatId)) ||
    (chat.isOwnedByViewer && !ownerUserId.startsWith("env_"))
  );
}

/**
 * Whether a cloud row is a teammate's chat, on their computer or on a team's:
 * listed to the viewer, not in the own list and not archived, so each chat is
 * in one of the two lists.
 */
function isTeammateChat(
  chat: CloudChatSummaryV14,
  recorded: ReadonlySet<string>,
): boolean {
  return !chat.isArchived && !inOwnList(chat, recorded);
}

function inOrderAdded(
  left: CloudChatSummaryV14,
  right: CloudChatSummaryV14,
): number {
  if (left.createdAt !== right.createdAt) {
    return left.createdAt - right.createdAt;
  }
  return compareIds(left.identity.chatId, right.identity.chatId);
}

function newestStartedFirst(
  left: CloudChatSummaryV14,
  right: CloudChatSummaryV14,
): number {
  const diff = right.createdAt - left.createdAt;
  return diff !== 0
    ? diff
    : compareIds(left.identity.chatId, right.identity.chatId);
}

function compareIds(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

/**
 * Whether a teammate's row states that nothing was ever sent in the chat and
 * that it was not started from a message. A row that leaves either unsaid is
 * not known unwritten.
 */
function knownUnwritten(chat: CloudChatSummaryV14): boolean {
  return chat.firstMessageAt === null && chat.anchorMessageId === null;
}

/**
 * The teammates' bots among a task's cloud chat rows, in the order they were
 * added, each with its threads.
 *
 * A row is a bot by its role (`cloudChatRoles`): a stated `bot`, or a row its
 * own computer has not labelled yet that sits at the top of the task, which
 * is listed marked as such. A `thread` is listed under the bot its
 * `threadOf` names under the same owner. On a team's computer that includes
 * the viewer's own threads: the records list a thread only under a bot of the
 * viewer's. An agent, a thread whose bot is not listed and a thread known
 * never written in (`knownUnwritten`) stay in the side list only.
 */
export function teammateTaskBots(
  rows: ReadonlyArray<CloudChatSummaryV14>,
  /** The task's records, by {@link cloudChatRowKey} and {@link chatOnHostKey}. */
  recorded: ReadonlySet<string>,
): ReadonlyArray<TeammateTaskBot> {
  const roles = cloudChatRoles({
    rows,
    heldParentKind: () => null,
    ownChatIds: [],
  });
  const threadsByBot = cloudThreadsByBot(
    rows.filter((chat) => !chat.isArchived),
  );
  return rows
    .filter((chat) => isTeammateChat(chat, recorded))
    .filter((chat) => roles.get(cloudChatRowKey(chat.identity)) === "bot")
    .sort(inOrderAdded)
    .map((chat) => {
      const key = cloudChatRowKey(chat.identity);
      return {
        key,
        chat,
        unlabelled: isUnlabelledCloudChat(chat),
        threads: (threadsByBot.get(key) ?? []).sort(newestStartedFirst),
      };
    });
}

/**
 * The teammates' threads of the viewer's own bots, by the bot's chat id,
 * newest started first. Only a team's computer has them: there a bot and its
 * threads are filed under one owner whoever started them.
 */
export function teammateThreadsOfOwnBots(
  rows: ReadonlyArray<CloudChatSummaryV14>,
  recorded: ReadonlySet<string>,
): ReadonlyMap<string, ReadonlyArray<CloudChatSummaryV14>> {
  const threadsByBot = cloudThreadsByBot(
    rows.filter((chat) => isTeammateChat(chat, recorded)),
  );
  const byBotId = new Map<string, ReadonlyArray<CloudChatSummaryV14>>();
  for (const chat of rows) {
    if (!inOwnList(chat, recorded)) continue;
    const threads = threadsByBot.get(cloudChatRowKey(chat.identity));
    if (threads !== undefined)
      byBotId.set(chat.identity.chatId, threads.sort(newestStartedFirst));
  }
  return byBotId;
}

/**
 * The bot a chat of the list speaks for: the chat itself, or the bot its
 * thread or worker belongs to, all under one owner. Null while the list lacks
 * one of them.
 */
export function cloudBotOf(
  rows: ReadonlyArray<CloudChatSummaryV14>,
  identity: CloudChatSummaryV14["identity"],
): CloudChatSummaryV14 | null {
  const byKey = new Map(
    rows.map((chat) => [cloudChatRowKey(chat.identity), chat]),
  );
  const roles = cloudChatRoles({
    rows,
    heldParentKind: () => null,
    ownChatIds: [],
  });
  const seen = new Set<string>();
  let chatId: string | null = identity.chatId;
  while (chatId !== null) {
    const key = cloudChatRowKey({ ...identity, chatId });
    const chat = byKey.get(key);
    if (chat === undefined || seen.has(key)) return null;
    if (roles.get(key) === "bot") return chat;
    seen.add(key);
    chatId = chat.threadOf ?? chat.parentChatId;
  }
  return null;
}

/** The written threads among `rows`, by the row key of the bot each names. */
function cloudThreadsByBot(
  rows: ReadonlyArray<CloudChatSummaryV14>,
): ReadonlyMap<string, CloudChatSummaryV14[]> {
  const threadsByBot = new Map<string, CloudChatSummaryV14[]>();
  for (const chat of rows) {
    if (chat.chatKind !== "thread" || chat.threadOf === undefined) continue;
    if (knownUnwritten(chat)) continue;
    const botKey = cloudChatRowKey({
      taskId: chat.identity.taskId,
      ownerUserId: chat.identity.ownerUserId,
      chatId: chat.threadOf,
    });
    const list = threadsByBot.get(botKey);
    if (list === undefined) threadsByBot.set(botKey, [chat]);
    else list.push(chat);
  }
  return threadsByBot;
}

/**
 * The id of the thread a cloud row's thread was started from, as an own
 * chat's `originThreadId` carries it: the stored parent of a stated thread
 * that names its bot, when that parent is not the bot. `null` for a thread
 * started from its bot and for every other chat.
 */
export function cloudThreadOriginOf(chat: CloudChatSummaryV13): string | null {
  const bot = chat.threadOf ?? "";
  return chat.chatKind === "thread" && bot !== "" && chat.parentChatId !== bot
    ? chat.parentChatId
    : null;
}

/**
 * A teammate's threads of one of their bots (`TeammateTaskBot.threads`) in
 * the order the Bots list draws them (`threadDisplayRows`): each under the
 * thread it was started from (`cloudThreadOriginOf`) while that one is among
 * `threads` too, else under the bot. `threads` are one owner's, so a source
 * is only ever found among that owner's threads of the same bot. A sort
 * (`ordering`) orders each run of siblings by the title and time its row
 * shows.
 */
export function teammateThreadRows(
  threads: ReadonlyArray<CloudChatSummaryV14>,
  ordering: BotsOrdering,
): ReadonlyArray<ThreadDisplayRow<CloudChatSummaryV14>> {
  return threadDisplayRows(
    threads.map((row) => ({
      chat: {
        id: row.identity.chatId,
        hostId: row.ownerHostId,
        userId: row.identity.ownerUserId,
        createdAt: row.createdAt,
        originThreadId: cloudThreadOriginOf(row),
      },
      row,
    })),
    ordering === null
      ? null
      : (siblings) =>
          inBotsOrderingByStart(
            siblings,
            ({ row }) => ({
              id: row.identity.chatId,
              title: displayTitle(row.title ?? "", "thread"),
              createdAt: row.createdAt,
              updatedAt: cloudChatLastActiveAt(row),
            }),
            ordering,
          ),
  ).map(({ thread, ...line }) => ({ ...line, thread: thread.row }));
}
