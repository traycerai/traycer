import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { ChatParentKind } from "@traycer/protocol/host/epic/chat-records";
import { isUnlabelledCloudChat } from "@/lib/bots-in-tasks/unlabelled-cloud-chat";
import { cloudChatRowKey } from "@/lib/chats/unified-chat-list";
import { cloudChatRoles } from "./cloud-chat-roles";

/**
 * A teammate's bot in the task, as the task's cloud chat list shows it, with
 * the threads branched from it.
 */
export interface TeammateTaskBot {
  /** The row's identity triple (`cloudChatRowKey`): a `chatId` alone is not unique. */
  readonly key: string;
  readonly chat: CloudChatSummaryV13;
  /**
   * Its own computer has not labelled it yet: it is listed by its position,
   * and the threads that computer would make of its chats are not known.
   */
  readonly unlabelled: boolean;
  /** By when each was started, newest first. */
  readonly threads: ReadonlyArray<CloudChatSummaryV13>;
}

/**
 * Whether a cloud row is a teammate's chat on a person's own computer: listed
 * to the viewer, not theirs, not filed under a team computer's environment,
 * and not archived.
 *
 * A team computer's chats (`env_` owners) stay out: the side list does not
 * mark them as a member's, so the panel has no words to mark them with.
 */
function isTeammateChat(chat: CloudChatSummaryV13): boolean {
  return (
    !chat.isOwnedByViewer &&
    !chat.identity.ownerUserId.startsWith("env_") &&
    !chat.isArchived
  );
}

function inOrderAdded(
  left: CloudChatSummaryV13,
  right: CloudChatSummaryV13,
): number {
  if (left.createdAt !== right.createdAt) {
    return left.createdAt - right.createdAt;
  }
  return compareIds(left.identity.chatId, right.identity.chatId);
}

function newestStartedFirst(
  left: CloudChatSummaryV13,
  right: CloudChatSummaryV13,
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
 * The teammates' bots among a task's cloud chat rows, in the order they were
 * added, each with its threads.
 *
 * A row is a bot by its role (`cloudChatRoles`): a stated `bot`, or a row its
 * own computer has not labelled yet that sits at the top of the task, which
 * is listed marked as such. A `thread` is listed under the bot its
 * `threadOf` names under the same owner. An agent, a thread whose bot is not
 * listed and a thread nobody has written in yet (no title) stay in the side
 * list only.
 */
export function teammateTaskBots(
  rows: ReadonlyArray<CloudChatSummaryV13>,
  task: {
    /** Whether the list states kinds (`cloudChatRowsStateKinds`). */
    readonly statesKinds: boolean;
    /** See `cloudChatRoles`. */
    readonly heldParentKind: (
      chat: CloudChatSummaryV13,
    ) => ChatParentKind | null;
  },
): ReadonlyArray<TeammateTaskBot> {
  const roles = cloudChatRoles({ rows, ...task, ownChatIds: [] });
  const listed = rows.filter(isTeammateChat);
  const threadsByBot = new Map<string, CloudChatSummaryV13[]>();
  for (const chat of listed) {
    if (chat.chatKind !== "thread" || chat.threadOf === undefined) continue;
    if (chat.title === null || chat.title.length === 0) continue;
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
