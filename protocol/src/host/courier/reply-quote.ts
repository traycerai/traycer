import type { JsonContent } from "@traycer/protocol/common/registry";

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

/** A reply's quote, read back from the message the person sent with it. */
export interface CourierReplyQuote {
  /** Who wrote the message it answers, as the reply named them. */
  readonly author: string;
  /** That message's text, line by line, as the reply quoted it. */
  readonly lines: ReadonlyArray<string>;
  /**
   * The message it answers by id; `null` for a reply sent before replies
   * named it, found again only by its text.
   */
  readonly quoted: CourierQuotedMessage | null;
  /** The message without its quote: what the person wrote. */
  readonly rest: JsonContent;
}

/**
 * The blockquote a message leads with, read as a reply's quote whether or not
 * it carries the id of the message it answers; `null` where it leads with
 * anything else.
 */
export function leadingReplyQuote(
  content: JsonContent | null,
): CourierReplyQuote | null {
  if (content === null) return null;
  const nodes = content.content ?? [];
  if (nodes.length === 0 || nodes[0].type !== "blockquote") return null;
  const first = nodes[0];
  const [heading, ...body] = first.content ?? [];
  const author = boldAuthorOf(heading);
  if (author === null) return null;
  const lines: string[] = [];
  for (const node of body) {
    if (node.type !== "paragraph") return null;
    lines.push(
      (node.content ?? [])
        .map((inline) => (inline.type === "text" ? (inline.text ?? "") : ""))
        .join(""),
    );
  }
  return {
    author,
    lines,
    quoted: quotedMessageOf(first.attrs?.[COURIER_REPLY_TO_ATTR]),
    rest: { ...content, content: nodes.slice(1) },
  };
}

/** A paragraph holding one bold text and nothing else: the quote's author. */
function boldAuthorOf(node: JsonContent | undefined): string | null {
  if (node?.type !== "paragraph") return null;
  const inlines = node.content ?? [];
  if (inlines.length !== 1) return null;
  const [inline] = inlines;
  const bold = inline.marks?.some((mark) => mark.type === "bold") === true;
  if (inline.type !== "text" || !bold) return null;
  const text = inline.text ?? "";
  return text.length === 0 ? null : text;
}
