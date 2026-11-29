import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import {
  cloudChatRowKey,
  type UnifiedCloudChatEntry,
} from "@/lib/chats/unified-chat-list";

/** `chat` as a root-list entry with nothing nested under it. */
export function leafCloudEntry(chat: CloudChatSummary): UnifiedCloudChatEntry {
  return {
    kind: "cloud",
    key: cloudChatRowKey(chat.identity),
    chat,
    children: [],
  };
}

/** The expansion props of a row with nothing nested under it. */
export const LEAF_ROW = {
  hasChildren: false,
  expanded: false,
  expansionId: "leaf",
  onToggleExpanded: () => undefined,
} as const;
