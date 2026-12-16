import { createContext } from "react";
import type { SavedChatTabScrollState } from "@/stores/chats/chat-tab-state-cache";

export interface ChatEvictionReader {
  readonly instanceId: string;
  readonly read: () => SavedChatTabScrollState | null | undefined;
  snapshot: SavedChatTabScrollState | null | undefined;
}

export const ChatEvictionContext =
  createContext<Set<ChatEvictionReader> | null>(null);
