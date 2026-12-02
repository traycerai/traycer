import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";

/** The draft address of `chatId` in the task `epic-1`. */
export function epic1Chat(chatId: string): ChatDraftAddress {
  return { epicId: "epic-1", chatId };
}
