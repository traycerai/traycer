import type { ChatRestoreDraftTarget } from "@/hooks/chats/use-chat-restore-draft-target";

/** The target of a tile whose composer is the plain, writable chat draft. */
export function plainRestoreTarget(
  epicId: string,
  chatId: string,
): ChatRestoreDraftTarget {
  return { resolve: () => ({ epicId, chatId }) };
}
