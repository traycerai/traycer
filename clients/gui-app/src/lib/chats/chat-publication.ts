import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import { hostUnavailability } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import {
  fetchChatPublicationId,
  readChatPublicationAnswer,
} from "@/lib/chats/chat-publication-answers";
import { readCachedCloudChatsForTask } from "@/lib/chats/chat-tab-ownership";
import { cloudChatViewerIdSnapshot } from "@/lib/chats/cloud-chat-list-cache";
import { isLocalHostBootingEntry } from "@/lib/host/transport-key";
import { queryClient } from "@/lib/query-client";
import {
  getEpicSessionHandleHostClient,
  getEpicSessionHandleHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";

/**
 * The id a chat's copy in Traycer cloud is under. It is the chat's own until
 * the chat carries on beside another computer's of the same id, and from then
 * on a second one, which only the chat's own computer can tell.
 */
export type ChatPublication =
  | { readonly kind: "known"; readonly chatId: string }
  /** The cloud lists the chat and has no copy of it. */
  | { readonly kind: "none" }
  | { readonly kind: "unanswered" };

/** A chat known by its owner and the computer it lives on. */
interface OwnedChat {
  readonly taskId: string;
  readonly ownerUserId: string;
  readonly hostId: string;
  readonly chatId: string;
}

export const UNANSWERED_PUBLICATION: ChatPublication = Object.freeze({
  kind: "unanswered",
});

/**
 * What this device already knows of `chat`'s publication: its computer's
 * answer that names a second id, else the cloud's row of this very chat, else
 * its computer's answer that names none.
 */
export function readChatPublication(chat: OwnedChat): ChatPublication {
  const { taskId, ownerUserId, hostId, chatId } = chat;
  const viewerUserId = cloudChatViewerIdSnapshot();
  const answer =
    ownerUserId === viewerUserId
      ? readChatPublicationAnswer(queryClient, hostId, taskId, {
          chatId,
          viewerUserId,
        })
      : null;
  if (answer !== null && answer !== chatId)
    return { kind: "known", chatId: answer };
  const session = getOpenEpicRegistry().peek(taskId);
  const listed = readCachedCloudChatsForTask(
    queryClient,
    taskId,
    session === null ? null : getEpicSessionHandleHostId(session),
  )?.find(
    (row) =>
      row.identity.chatId === chatId &&
      row.identity.ownerUserId === ownerUserId &&
      row.ownerHostId === hostId,
  );
  if (listed !== undefined)
    return listed.headSha256 === null
      ? { kind: "none" }
      : { kind: "known", chatId };
  return answer === null ? UNANSWERED_PUBLICATION : { kind: "known", chatId };
}

/** Whether `chat`'s computer is connected and can be asked. */
export function canAskChatPublication(chat: OwnedChat): boolean {
  return askedClientOf(chat) !== null;
}

/**
 * Asks `chat`'s computer once which id its copy is under. `unanswered` where it
 * cannot say: it refuses the task's data, does not know the question, or does
 * not answer in the time a request to it has.
 */
export async function askChatPublication(
  chat: OwnedChat,
): Promise<ChatPublication> {
  const client = askedClientOf(chat);
  if (client === null) return UNANSWERED_PUBLICATION;
  try {
    const chatId = await fetchChatPublicationId(queryClient, client, {
      hostId: chat.hostId,
      epicId: chat.taskId,
      chatId: chat.chatId,
      viewerUserId: chat.ownerUserId,
    });
    return { kind: "known", chatId };
  } catch {
    return UNANSWERED_PUBLICATION;
  }
}

/**
 * A computer answers for the viewer's own chats alone. `null` for another
 * person's, and for a computer that is not connected.
 */
function askedClientOf(chat: OwnedChat): HostClient<HostRpcRegistry> | null {
  const session = getOpenEpicRegistry().peek(chat.taskId);
  if (session === null || chat.ownerUserId !== cloudChatViewerIdSnapshot())
    return null;
  const entry = readHostDirectoryEntry(chat.hostId);
  if (
    entry !== null &&
    (isLocalHostBootingEntry(entry) || hostUnavailability(entry) !== null)
  )
    return null;
  const serving = getEpicSessionHandleHostClient(session);
  if (getEpicSessionHandleHostId(session) === chat.hostId) return serving;
  return entry === null
    ? null
    : (serving?.createRequesterForHostId(chat.hostId) ?? null);
}
