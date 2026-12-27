import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import {
  classifiableChat,
  settledTaskChatRole,
  type TaskChatCensus,
  type TaskChatSource,
} from "@/lib/bots-in-tasks/classify-task-chat";
import {
  TILE_KIND_PUBLISHED_CHAT,
  TILE_KIND_SNAPSHOT_DIFF,
} from "@/stores/epics/canvas/tile-kinds";

/**
 * Whether two chats that each state a host and an owner have different owners.
 * A legacy row may omit either, and then nothing is known to differ.
 */
export function knownChatOwnerMismatch(
  left: { readonly hostId: string | null; readonly userId: string | null },
  right: { readonly hostId: string | null; readonly userId: string | null },
): boolean {
  return (
    left.hostId !== null &&
    left.userId !== null &&
    right.hostId !== null &&
    right.userId !== null &&
    left.userId !== right.userId
  );
}

interface ThreadOfBot {
  readonly threadOf: string | null | undefined;
  readonly hostId: string | null;
  readonly userId: string | null;
}

interface ThreadParent {
  readonly id: string;
  readonly hostId: string | null;
  readonly userId: string | null;
}

/**
 * Whether the task panel lists `thread` under `bot`: the thread names the bot,
 * and their known owners agree. Their computers may differ, since a bot and
 * its threads each move on their own. A legacy row that states no host or
 * owner still counts. The Bots list and every reveal of a thread row ask this
 * one rule, so a reveal is offered exactly where the list has the row.
 */
export function threadListedUnderBot(
  thread: ThreadOfBot,
  bot: ThreadParent,
): boolean {
  return thread.threadOf === bot.id && !knownChatOwnerMismatch(thread, bot);
}

/**
 * Whether `thread` stands under `parent`, a worker: its bot was made one, and
 * the thread stays under it. The task panel lists such a thread as a row of
 * its own, also before anyone has written in it, since nothing else leads to
 * it, and whether or not the worker is archived.
 */
export function threadStandsUnderWorker(
  thread: ThreadOfBot,
  parent: ThreadParent & TaskChatSource,
  census: TaskChatCensus,
): boolean {
  return (
    threadListedUnderBot(thread, parent) &&
    settledTaskChatRole(classifiableChat(parent), census) === "agent"
  );
}

/**
 * A chat as a tile shows it or a row lists it: its id, and the host and owner
 * that hold it, each `null` where not known. A fork keeps its source's id, so
 * two people's chats can share an id; only the host and owner tell them apart.
 */
export interface ChatIdentity {
  readonly id: string;
  readonly hostId: string | null;
  readonly userId: string | null;
}

/**
 * Whether two identities can be the same chat: the same id, and neither a
 * known host nor a known owner that differs.
 */
export function sameChatIdentity(
  left: ChatIdentity,
  right: ChatIdentity,
): boolean {
  return (
    left.id === right.id &&
    (left.hostId === null ||
      right.hostId === null ||
      left.hostId === right.hostId) &&
    (left.userId === null ||
      right.userId === null ||
      left.userId === right.userId)
  );
}

/**
 * A chat of the open task as its panel row stands for it. A row that names no
 * host is the session's, as its conversation keys it.
 */
export function taskChatIdentity(
  chat: {
    readonly id: string;
    readonly hostId: string | null;
    readonly userId: string | null;
  },
  sessionHostId: string | null,
): ChatIdentity {
  return {
    id: chat.id,
    hostId: chat.hostId ?? sessionHostId,
    userId: chat.userId,
  };
}

/**
 * The chat a tile shows, with the host and owner it names, whose row a reveal
 * lands on and whose row it lights; null for any other tile.
 */
export function tileChatIdentity(tab: EpicCanvasTileRef): ChatIdentity | null {
  switch (tab.type) {
    case "chat":
      return {
        id: tab.id,
        hostId: tab.hostId,
        userId: tab.ownerUserId ?? null,
      };
    case TILE_KIND_PUBLISHED_CHAT:
      return {
        id: tab.chatId,
        hostId: tab.ownerHostId,
        userId: tab.ownerUserId,
      };
    case TILE_KIND_SNAPSHOT_DIFF:
      return {
        id: tab.diff.chatId,
        hostId: tab.chatHostId ?? tab.hostId,
        userId: null,
      };
    default:
      return null;
  }
}

/**
 * Whether a thread is listed as one someone has written in: its host states a
 * message was sent in it, or it branched from a message, which names it before
 * anyone sends. A row whose host does not say reads as written.
 */
export function threadWritten(chat: {
  readonly firstMessageAt?: number | null | undefined;
  readonly anchorMessageId?: string | undefined;
}): boolean {
  return (
    chat.firstMessageAt !== null || (chat.anchorMessageId ?? "").length > 0
  );
}
