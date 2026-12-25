import {
  routeNotificationForHost,
  type NotificationNavigate,
} from "@/lib/notifications";

export interface ChatSearchResultTarget {
  /** The host that answered the search: results are host-local. */
  readonly hostId: string;
  readonly epicId: string;
  readonly chatId: string;
  /** The row to land on; `null` opens the chat where the reader left it. */
  readonly messageId: string | null;
}

/**
 * Opens a search result through the chat-notification route. A bot chat's
 * result takes that route's bot branch and opens no chat tile.
 *
 * For an Epic chat this is the route a chat notification with a message
 * anchor already takes, reused rather than restated: it focuses an open tile
 * of that chat on the host that answered the search, or opens one bound to
 * that host, and, when the result has a message id, parks a `message` jump in
 * `useChatTranscriptJumpStore` keyed by `(hostId, chatId)`. The chat tile
 * consumes it, and when the row is cold - an assistant record, whose rows are
 * turn-keyed - asks the host where it is through `useChatLocateRowAnswer` with
 * the same `message` locator, then centers the row.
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
    { originHostId: target.hostId, effectiveHostId: context.effectiveHostId },
  );
}
