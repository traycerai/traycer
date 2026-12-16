import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { ChatParentKind } from "@traycer/protocol/host/epic/chat-records";
import type { ChatsSlice } from "@/stores/epics/open-epic/types";
import {
  censusOf,
  classifiableChat,
  classifyTaskChat,
  type TaskChatCensus,
  type TaskChatRole,
} from "@/lib/bots-in-tasks";
import { isUnlabelledCloudChat } from "@/lib/bots-in-tasks/unlabelled-cloud-chat";
import {
  cloudChatLastActiveAt,
  cloudChatRowKey,
} from "@/lib/chats/unified-chat-list";

/**
 * Each cloud row's role, by `cloudChatRowKey`: the kind its own computer
 * stated, or for a row with none, what its position makes it by the rule the
 * person's own chats are read by (`classifyTaskChat`), within its owner's
 * rows.
 *
 * The cloud row states no parent kind. A row with no label takes the one the
 * task's own record list states for the same chat ({@link heldParentKind});
 * failing that, a parent among its owner's rows is a chat of the list, which
 * is one whole answer. A row with no label whose parent is neither has no
 * role: it is not guessed into a pane, and every list that shows cloud rows
 * shows it as a plain chat. Nor does any row with no label from a list that
 * states no kinds (`statesKinds`), where a labelled chat would read as one
 * with none.
 */
export function cloudChatRoles(input: {
  readonly rows: ReadonlyArray<CloudChatSummaryV13>;
  readonly statesKinds: boolean;
  /**
   * What the open task's record list states the row's parent is, for a chat
   * it holds under the same owner; `null` for one it does not hold.
   */
  readonly heldParentKind: (chat: CloudChatSummaryV13) => ChatParentKind | null;
  /**
   * The person's own chats of the task, which a row of theirs only the cloud
   * lists can sit under.
   */
  readonly ownChatIds: ReadonlyArray<string>;
}): ReadonlyMap<string, TaskChatRole> {
  const idsByOwner = new Map<string, string[]>();
  for (const chat of input.rows) {
    const owner = ownerKeyOf(chat);
    const ids = idsByOwner.get(owner);
    if (ids === undefined) idsByOwner.set(owner, [chat.identity.chatId]);
    else ids.push(chat.identity.chatId);
  }
  const censusByOwner = new Map<string, TaskChatCensus>();
  const censusFor = (chat: CloudChatSummaryV13): TaskChatCensus => {
    const owner = ownerKeyOf(chat);
    const known = censusByOwner.get(owner);
    if (known !== undefined) return known;
    const ids = idsByOwner.get(owner) ?? [];
    const census = censusOf({
      chatIds: chat.isOwnedByViewer ? [...ids, ...input.ownChatIds] : ids,
      // A cloud row is its own computer's to check, not this lane's.
      uncheckedChatIds: [],
    });
    censusByOwner.set(owner, census);
    return census;
  };
  const roles = new Map<string, TaskChatRole>();
  for (const chat of input.rows) {
    const unlabelled = isUnlabelledCloudChat(chat);
    if (!input.statesKinds && unlabelled) continue;
    const census = censusFor(chat);
    const parentKind = cloudRowParentKind(chat, census, input.heldParentKind);
    if (
      unlabelled &&
      chat.parentChatId !== null &&
      parentKind === "unconfirmed"
    )
      continue;
    const role = classifyTaskChat(
      classifiableChat({
        id: chat.identity.chatId,
        parentId: chat.parentChatId,
        parentKind,
        threadOf: chat.threadOf ?? null,
        chatKind: chat.chatKind ?? null,
        createdAt: chat.createdAt,
        updatedAt: cloudChatLastActiveAt(chat),
        archivedAt: chat.isArchived ? chat.metadataUpdatedAt : null,
      }),
      census,
    );
    roles.set(cloudChatRowKey(chat.identity), role);
  }
  return roles;
}

/** See {@link cloudChatRoles}: the held row's kind, else a chat of the list. */
function cloudRowParentKind(
  chat: CloudChatSummaryV13,
  census: TaskChatCensus,
  heldParentKind: (chat: CloudChatSummaryV13) => ChatParentKind | null,
): ChatParentKind {
  const held = heldParentKind(chat);
  if (held !== null && held !== "unconfirmed") return held;
  return chat.parentChatId !== null && census.chatIds.has(chat.parentChatId)
    ? "chat"
    : "unconfirmed";
}

/**
 * {@link cloudChatRoles}'s `heldParentKind` over the open task's chats: the
 * kind its record list stated for the same chat of the same owner.
 */
export function heldParentKindIn(
  chats: ChatsSlice,
): (chat: CloudChatSummaryV13) => ChatParentKind | null {
  return (chat) => {
    const { chatId, ownerUserId } = chat.identity;
    if (!Object.hasOwn(chats.byId, chatId)) return null;
    const held = chats.byId[chatId];
    return held.userId === ownerUserId ? (held.parentKind ?? null) : null;
  };
}

function ownerKeyOf(chat: CloudChatSummaryV13): string {
  return `${chat.identity.taskId}:${chat.identity.ownerUserId}`;
}
