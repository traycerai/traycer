import {
  personReactionOfContent,
  type PersonReaction,
} from "@traycer/protocol/host/courier/person-reaction";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";

/**
 * The person's reaction a row carries, or `null` for every other row. A
 * reaction is a PERSON's send whose content is one `personReaction` node: it
 * is a mark under the bot's bubble it names, never a bubble of its own. A row
 * another agent sent is never one, whatever its content: the node says nothing
 * about who sent it.
 */
export function personReactionOfRow(
  model: ChatMessageModel,
): PersonReaction | null {
  if (model.role !== "user" || model.structuredContent === null) return null;
  if (model.agentSenderInfo !== null) return null;
  return personReactionOfContent(model.structuredContent);
}
