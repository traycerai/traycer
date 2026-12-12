import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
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
 * rows. A row whose parent is neither among them nor an artifact is a bot:
 * the list is one whole answer, so that parent is deleted or elsewhere.
 *
 * A row with no label has no role from a list that states no kinds
 * (`statesKinds`), where a labelled chat would read as one with none, nor
 * before the task's artifacts are known (`artifactIds` `null`), when a row
 * under an artifact would read as one whose parent is missing. An artifact
 * removed for good is not among them, so a row under it is a bot.
 */
export function cloudChatRoles(input: {
  readonly rows: ReadonlyArray<CloudChatSummaryV13>;
  readonly statesKinds: boolean;
  /** The task's artifacts, deleted ones included; `null` until known. */
  readonly artifactIds: ReadonlyArray<string> | null;
  /**
   * The person's own chats of the task, which a row of theirs only the cloud
   * lists can sit under.
   */
  readonly ownChatIds: ReadonlyArray<string>;
}): ReadonlyMap<string, TaskChatRole> {
  const { artifactIds } = input;
  const byPosition = input.statesKinds && artifactIds !== null;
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
      // Read only for a row with no label, which `byPosition` reads only
      // once the artifacts are known.
      artifactIds: artifactIds ?? [],
      // A cloud row is its own computer's to check, not this lane's.
      uncheckedChatIds: [],
    });
    censusByOwner.set(owner, census);
    return census;
  };
  const roles = new Map<string, TaskChatRole>();
  for (const chat of input.rows) {
    if (!byPosition && isUnlabelledCloudChat(chat)) continue;
    const role = classifyTaskChat(
      classifiableChat({
        id: chat.identity.chatId,
        parentId: chat.parentChatId,
        threadOf: chat.threadOf ?? null,
        chatKind: chat.chatKind ?? null,
        createdAt: chat.createdAt,
        updatedAt: cloudChatLastActiveAt(chat),
        archivedAt: chat.isArchived ? chat.metadataUpdatedAt : null,
      }),
      censusFor(chat),
    );
    roles.set(cloudChatRowKey(chat.identity), role);
  }
  return roles;
}

function ownerKeyOf(chat: CloudChatSummaryV13): string {
  return `${chat.identity.taskId}:${chat.identity.ownerUserId}`;
}
