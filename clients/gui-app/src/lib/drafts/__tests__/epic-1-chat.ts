import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";

export function epic1Chat(chatId: string): ChatDraftAddress {
  return { epicId: "epic-1", chatId };
}
