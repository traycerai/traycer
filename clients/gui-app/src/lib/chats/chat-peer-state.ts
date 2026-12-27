import type { ChatServingKey } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  readChatOwnerPoolState,
  useChatOwnerPoolState,
  type ChatOwnerPoolState,
} from "@/lib/chats/chat-owner-pool-state";
import {
  readChatDropped,
  useDroppedChat,
  type DroppedChatFacts,
} from "@/lib/chats/chat-serving-witness";
import type { AskedChatTab } from "@/lib/chats/known-chat-tile-owner";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";

/**
 * Where a chat with a copy in Traycer cloud is read: its host's state, and
 * `dropped` while that host runs and does not have the chat.
 */
export type ChatPeerState = ChatOwnerPoolState | "dropped";

export interface ChatPeer {
  readonly state: ChatPeerState;
  /** {@link DroppedChat.held}. */
  readonly held: boolean;
}

/** `tab` is the tab that asks, `null` for a reader that is none. */
export function useChatPeer(
  chat: ChatServingKey,
  tab: AskedChatTab | null,
): ChatPeer {
  const host = useChatOwnerPoolState(chat.hostId);
  const { dropped, held } = useDroppedChat(chat, tab);
  return { state: host === "ready" && dropped ? "dropped" : host, held };
}

/** {@link useChatPeer} for a click, which decides at that moment. */
export function readChatPeerState(
  chat: ChatServingKey,
  directory: HostDirectoryService | null,
  facts: Omit<DroppedChatFacts, "chatHost">,
): ChatPeerState {
  const host = readChatOwnerPoolState(chat.hostId, directory);
  return host === "ready" &&
    readChatDropped(chat, {
      ...facts,
      chatHost: directory?.findById(chat.hostId) ?? null,
    })
    ? "dropped"
    : host;
}

/** Whether a tile opened in this state reads the chat's copy at once. */
export function opensOnCopy(state: ChatPeerState): boolean {
  return state === "offline" || state === "connecting" || state === "dropped";
}
