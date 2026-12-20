import type {
  CloudChatSummaryV13,
  CloudChatSummaryV14,
} from "@traycer/protocol/host/epic/cloud-chat-kind";
import { isUnlabelledCloudChat } from "@/lib/bots-in-tasks/unlabelled-cloud-chat";
import { cloudChatRowKey } from "@/lib/chats/unified-chat-list";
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
 * Whether a cloud row is a teammate's chat on a person's own computer: listed
 * to the viewer, not theirs, not filed under a team computer's environment,
 * and not archived.
 *
 * A team computer's chats (`env_` owners) stay out: the side list does not
 * mark them as a member's, so the panel has no words to mark them with.
 */
function isTeammateChat(chat: CloudChatSummaryV14): boolean {
  return (
    !chat.isOwnedByViewer &&
    !chat.identity.ownerUserId.startsWith("env_") &&
    !chat.isArchived
  );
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
 * `threadOf` names under the same owner. An agent, a thread whose bot is not
 * listed and a thread known never written in (`knownUnwritten`) stay in the
 * side list only.
 */
export function teammateTaskBots(
  rows: ReadonlyArray<CloudChatSummaryV14>,
  task: {
    /** The task's artifacts, deleted ones included; `null` until known. */
    readonly artifactIds: ReadonlyArray<string> | null;
  },
): ReadonlyArray<TeammateTaskBot> {
  const roles = cloudChatRoles({ rows, ...task, ownChatIds: [] });
  const listed = rows.filter(isTeammateChat);
  const threadsByBot = new Map<string, CloudChatSummaryV14[]>();
  for (const chat of listed) {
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
  return listed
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
 * is only ever found among that owner's threads of the same bot.
 */
export function teammateThreadRows(
  threads: ReadonlyArray<CloudChatSummaryV14>,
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
  ).map(({ thread, ...line }) => ({ ...line, thread: thread.row }));
}
