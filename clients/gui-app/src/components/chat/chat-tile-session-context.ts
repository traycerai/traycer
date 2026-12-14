import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import { createContext, use } from "react";
import type { ChatSessionAddress } from "@/stores/chats/session-registry";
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
