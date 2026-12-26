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
 * The route parks the jump for the answering host and chat. On a cold
 * open, useChatLocateRowAnswer locates the record. For a reply the tile
 * then targets the particular send that matched within that record.
 *
 * `target.hostId` is the host that answered the search and
 * `context.effectiveHostId` the host the window addresses; a caller may pass
 * different ones. When they differ, an Epic chat still opens on
 * `target.hostId`, and the jump's key names that host, so another host's tile
 * of the same chat id never takes it.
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
    },
    context.now,
    {
      originHostId: target.hostId,
      effectiveHostId: context.effectiveHostId,
      searchReply: target.replyTarget,
    },
  );
}
