import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import { createContext, use } from "react";
import type {
  ChatSessionAddress,
  ChatSessionRegistry,
} from "@/stores/chats/session-registry";
import type { EvictedChatSend } from "@/hooks/chats/use-evicted-chat-send";

/**
 * The chat session a chat tile acquired, as the tile addresses it: the same
 * qualified address and bound host it acquired the session with. A surface
 * inside the transcript that needs the session itself (its access, its
 * serving peer) looks it up here: a session the tile owns is filed under the
 * tile's own address, which a bare chat id does not reach.
 *
 * Its own context, not the attachment scope's fields: that scope names the
 * peer chat-plane bytes are asked of, which follows the transcript's serving
 * peer, while a session is identified by the tile's host for life.
 *
 * `null` outside a chat tile.
 */
export interface ChatTileSessionValue {
  readonly epicId: string;
  readonly address: ChatSessionAddress;
  readonly hostId: string;
  /** Undefined for a registry lease, null when the opening has no live action handle. */
  readonly boundHandle?: ChatSessionStoreHandle | null;
}

export const ChatTileSessionContext =
  createContext<ChatTileSessionValue | null>(null);

/** A deliberately parked send can outlive the attempt that displayed the pool copy. */
export const ChatOpeningEvictedSendContext =
  createContext<EvictedChatSend | null>(null);

export function useChatTileSession(): ChatTileSessionValue | null {
  return use(ChatTileSessionContext);
}

/** A bound pane owns its session exclusively. Even a temporarily empty
 * binding must not borrow another tile's warm session at the same address. */
export function peekChatSessionForTile(
  registry: ChatSessionRegistry,
  scope: ChatTileSessionValue | null,
  target: {
    readonly epicId: string;
    readonly chat: ChatSessionAddress;
    readonly hostId: string | null;
  },
): ChatSessionStoreHandle | null {
  const { epicId, chat, hostId } = target;
  if (hostId === null) return null;
  if (scope?.boundHandle === undefined)
    return registry.peek(epicId, chat, hostId);
  const { boundHandle, address } = scope;
  const chatId = typeof chat === "string" ? chat : chat.chatId;
  if (
    boundHandle === null ||
    scope.epicId !== epicId ||
    boundHandle.epicId !== epicId ||
    boundHandle.chatId !== chatId ||
    (typeof address === "string" ? address : address.chatId) !== chatId ||
    (hostId !== scope.hostId && hostId !== boundHandle.servingHostId)
  )
    return null;
  if (
    typeof chat !== "string" &&
    (typeof address === "string" ||
      address.tileInstanceId !== chat.tileInstanceId)
  )
    return null;
  return boundHandle;
}
