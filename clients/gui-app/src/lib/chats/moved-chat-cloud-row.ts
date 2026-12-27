import type { QueryClient } from "@tanstack/react-query";
import {
  endFinishedMove,
  finishedChatMove,
  type OwnedChat,
} from "@/lib/chats/chat-live-move-state";
import {
  isCloudChatListData,
  matchesCloudChatTaskQueryKey,
  uniqueConcreteHostOf,
} from "@/lib/chats/chat-tab-ownership";
import { cloudChatViewerIdSnapshot } from "@/lib/chats/cloud-chat-list-cache";

/** The computer a cloud list places the chat on, `null` where it names none. */
function cloudHostOf(list: unknown, chat: OwnedChat): string | null {
  if (!isCloudChatListData(list)) return null;
  return uniqueConcreteHostOf(
    list.chats.filter(
      ({ identity }) =>
        identity.chatId === chat.chatId &&
        identity.ownerUserId === chat.ownerUserId,
    ),
  );
}

/**
 * Ends the move of `chat` that has just finished once a cloud list names the
 * computer the chat is on. Only a list asked for after this call says so: one
 * asked for earlier can be from before the move, and a row changed in the cache
 * is this window's own word. Stops by itself when the task's records have the
 * move, or the chat has moved again.
 */
export function endFinishedMoveByCloudRow(
  queryClient: QueryClient,
  chat: OwnedChat,
): void {
  const move = finishedChatMove(chat);
  if (move === null) return;
  const viewerUserId = cloudChatViewerIdSnapshot();
  const askedSince = new Set<string>();
  const cache = queryClient.getQueryCache();
  const stop = cache.subscribe((event) => {
    if (finishedChatMove(chat) !== move) {
      stop();
      return;
    }
    if (event.type !== "updated") return;
    const { action } = event;
    const query = cache.get(event.query.queryHash);
    if (
      query === undefined ||
      !matchesCloudChatTaskQueryKey(query.queryKey, chat.epicId, viewerUserId)
    )
      return;
    if (action.type === "fetch") askedSince.add(query.queryHash);
    if (
      action.type !== "success" ||
      action.manual === true ||
      !askedSince.has(query.queryHash)
    )
      return;
    const hostId = cloudHostOf(query.state.data, chat);
    if (hostId === null) return;
    stop();
    endFinishedMove(move, hostId);
  });
}
