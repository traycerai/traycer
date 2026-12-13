/**
 * The message a reply answers, by the id the transcript finds it by: a bot's
 * bubble by its send's block id, a person's message by its message id.
 */
export type CourierQuotedMessage =
  | { readonly kind: "block"; readonly blockId: string }
  | { readonly kind: "message"; readonly messageId: string };

/**
 * The blockquote attr naming the message a reply answers. Stored with the
 * message as sent; a renderer that does not know it draws the quote as it
 * always has, and an editor that loads the message drops it.
 */
export const COURIER_REPLY_TO_ATTR = "courierReplyTo";

/** The stored attr as a quoted message, or `null` for none or one unreadable. */
export function quotedMessageOf(value: unknown): CourierQuotedMessage | null {
  if (typeof value !== "object" || value === null || !("kind" in value)) {
    return null;
  }
  if (value.kind === "block" && "blockId" in value) {
    const { blockId } = value;
    return typeof blockId === "string" && blockId.length > 0
      ? { kind: "block", blockId }
      : null;
  }
  if (value.kind === "message" && "messageId" in value) {
    const { messageId } = value;
    return typeof messageId === "string" && messageId.length > 0
      ? { kind: "message", messageId }
      : null;
  }
  return null;
}
