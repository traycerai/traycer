import { knownChatPublicId } from "@/lib/chats/held-chat-public-id";
import type { ChatSearchOpenTarget } from "@/lib/chat-search/chat-search-results";
import {
  routeNotificationForHost,
  type NotificationNavigate,
} from "@/lib/notifications";

export interface ChatSearchResultTarget extends ChatSearchOpenTarget {
  /** The host that answered the search: results are host-local. */
  readonly hostId: string;
}

/**
 * Opens a search result through the chat-notification route. A bot chat's
 * result takes that route's bot branch and opens no chat tile.
 *
 * The jump belongs to the occurrence the route opens or focuses on the
 * answering host. For a reply the tile targets the particular send that
 * matched within the record.
 */
export function openChatSearchResult(
  navigate: NotificationNavigate,
  target: ChatSearchResultTarget,
  context: { readonly effectiveHostId: string | null; readonly now: number },
): void {
  routeNotificationForHost(
    navigate,
    {
      kind: "chat",
      epicId: target.epicId,
      chatId: target.chatId,
      hostId: target.hostId,
      messageId: target.messageId ?? undefined,
      eventId: undefined,
      publicId:
        target.publicId ??
        knownChatPublicId({
          taskId: target.epicId,
          chatId: target.chatId,
          ownerHostId: target.hostId,
          ownerUserId: target.ownerUserId ?? null,
        }) ??
        undefined,
    },
    context.now,
    {
      originHostId: target.hostId,
      effectiveHostId: context.effectiveHostId,
      searchReply: target.replyTarget,
    },
  );
}
