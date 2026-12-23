import type { ChatMessage } from "@/stores/composer/chat-store";

/**
 * Whether a bot's conversation ends on the person's own message although the
 * bot has finished the turn after it: the turn wrote text and sent the person
 * none of it, so only Detailed view draws what it wrote. `messages` are
 * the chat's rows up to its newest, `drawn` those the conversation draws.
 */
export function endsOnUnsentReply(
  messages: ReadonlyArray<ChatMessage>,
  drawn: ReadonlyArray<ChatMessage>,
): boolean {
  const last = messages.at(-1);
  if (last === undefined || last.role !== "assistant") return false;
  if (last.completedAt === null || last.stopped !== null) return false;
  const lastDrawn = drawn.at(-1);
  if (lastDrawn === undefined || lastDrawn.role !== "user") return false;
  if (lastDrawn.agentSenderInfo !== null) return false;
  return last.segments.some(
    (segment) => segment.kind === "text" && segment.markdown.trim().length > 0,
  );
}
