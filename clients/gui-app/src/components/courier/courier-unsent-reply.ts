import type { ChatMessage } from "@/stores/composer/chat-store";

/** Where Detailed view draws a reply the conversation leaves out. */
export interface UnsentReplyPlace {
  readonly messageId: string;
  readonly blockId: string;
}

/**
 * Where the reply is that a bot's conversation leaves out, when it ends on the
 * person's own message although the bot has finished a turn after it: the turn
 * wrote text and sent the person none of it, so only Detailed view draws what
 * it wrote. The last text it wrote is its answer. It stays the answer while the
 * bot takes further turns the conversation leaves out, so the note at its end
 * does not come and go under the reader. `messages` are the chat's rows up to
 * its newest, `drawn` those the conversation draws.
 */
export function unsentReplyPlace(
  messages: ReadonlyArray<ChatMessage>,
  drawn: ReadonlyArray<ChatMessage>,
): UnsentReplyPlace | null {
  const lastDrawn = drawn.at(-1);
  if (lastDrawn === undefined || !isPersonMessage(lastDrawn)) return null;
  const asked = messages.findLastIndex(isPersonMessage);
  for (const message of messages.slice(asked + 1).reverse()) {
    if (message.role !== "assistant") continue;
    if (message.completedAt === null || message.stopped !== null) continue;
    const reply = message.segments.findLast(
      (segment) =>
        segment.kind === "text" && segment.markdown.trim().length > 0,
    );
    if (reply !== undefined)
      return { messageId: message.id, blockId: reply.id };
  }
  return null;
}

function isPersonMessage(message: ChatMessage): boolean {
  return message.role === "user" && message.agentSenderInfo === null;
}
