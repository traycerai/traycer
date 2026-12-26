import { courierIncidentsOf } from "@/components/courier/courier-incidents";
import { courierSkillChangesOf } from "@/components/courier/courier-skills";
import type { ChatMessage } from "@/stores/composer/chat-store";

/**
 * Where the list draws what a navigation names: the skills line that took a
 * block's change in, which can stand in an earlier message's row, the card
 * that holds an incident among others, and the named place for all else.
 */
export function drawnChatBlock(
  messages: ReadonlyArray<ChatMessage>,
  named: { readonly messageId: string; readonly blockId: string | null },
): { readonly messageId: string; readonly blockId: string | null } {
  for (const message of messages) {
    const { id, segments } = message;
    if (courierIncidentsOf(message)?.messageIds.has(named.messageId) === true)
      return { messageId: id, blockId: null };
    const line = segments.find((segment) =>
      courierSkillChangesOf(segment)?.some(
        ({ blockId }) => blockId === named.blockId,
      ),
    );
    if (line !== undefined) return { messageId: id, blockId: line.id };
  }
  return named;
}
