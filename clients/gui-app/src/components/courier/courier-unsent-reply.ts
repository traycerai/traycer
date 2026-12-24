import type { ChatMessage } from "@/stores/composer/chat-store";

/** Where Detailed view draws a reply the conversation leaves out. */
export interface UnsentReplyPlace {
  readonly messageId: string;
  readonly blockId: string;
}

/**
 * Where the reply is that a bot's conversation leaves out, when it ends on the
 * person's own message although the bot has finished the turn after it: the
 * turn wrote text and sent the person none of it, so only Detailed view draws
 * what it wrote. The last text it wrote is its answer. `messages` are the
 * chat's rows up to its newest, `drawn` those the conversation draws.
 */
export function unsentReplyPlace(
  messages: ReadonlyArray<ChatMessage>,
  drawn: ReadonlyArray<ChatMessage>,
): UnsentReplyPlace | null {
  const last = messages.at(-1);
  if (last === undefined || last.role !== "assistant") return null;
  if (last.completedAt === null || last.stopped !== null) return null;
  const lastDrawn = drawn.at(-1);
  if (lastDrawn === undefined || lastDrawn.role !== "user") return null;
  if (lastDrawn.agentSenderInfo !== null) return null;
  const reply = last.segments.findLast(
    (segment) => segment.kind === "text" && segment.markdown.trim().length > 0,
  );
  return reply === undefined ? null : { messageId: last.id, blockId: reply.id };
}
