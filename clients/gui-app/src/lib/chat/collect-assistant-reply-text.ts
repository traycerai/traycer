import { personMessageOf } from "@traycer/protocol/persistence/chat-transcript/person-message";
import type { MessageSegment } from "@/stores/composer/chat-store";

/** Copy the reply from this row, or the whole turn at a stopped boundary. */
export function collectAssistantReplyText(
  segments: ReadonlyArray<MessageSegment>,
): string {
  return collectAssistantReplyMarkdowns(segments).join("\n\n").trim();
}

/**
 * Detailed view renders successful sends to the person as prose alongside
 * ordinary text. Keep one part per segment, even when two say the same thing.
 * A question takes precedence over a send stamp, as it does in the renderer.
 */
export function collectAssistantReplyMarkdowns(
  segments: ReadonlyArray<MessageSegment>,
): string[] {
  return segments.flatMap((segment) => {
    if (segment.kind === "text" && segment.browserSession === undefined) {
      return [segment.markdown];
    }
    if (segment.kind !== "tool" || segment.request !== undefined) return [];
    const message = personMessageOf(segment);
    return message?.reached === true ? [message.text] : [];
  });
}
