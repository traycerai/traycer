import type { JsonContent } from "@traycer/protocol/common/registry";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type { ReplyQuoteTarget } from "@/components/epic-canvas/renderers/chat-tile-jump-logic";
import { buildQuoteBlockquote } from "@/components/chat/quote/append-quote-to-draft";
import type {
  CourierQuotedMessage,
  CourierReply,
} from "@/stores/courier/courier-reply-store";

/**
 * The blockquote attr naming the message a reply answers. Stored with the
 * message as sent; a renderer that does not know it draws the quote as it
 * always has, and an editor that loads the message drops it.
 */
const REPLY_TO_ATTR = "courierReplyTo";

/** Who a reply to the viewer's own message names. */
export const COURIER_PERSON_REPLY_AUTHOR = "You";

/**
 * Who a reply to another person's message names where it cannot say who
 * wrote it: their name is not known, or the message is not loaded.
 */
export const COURIER_TEAMMATE_REPLY_AUTHOR = "Teammate";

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
 * The quote a reply leads with: a blockquote headed by the author in bold,
 * then the message it answers as the same lines a selection quote makes, and
 * the id of that message in its attrs.
 */
export function courierReplyQuoteNode(reply: CourierReply): JsonContent {
  const quote = buildQuoteBlockquote({ text: reply.text, fenceLanguage: null });
  const author: JsonContent = {
    type: "paragraph",
    content: [{ type: "text", text: reply.author, marks: [{ type: "bold" }] }],
  };
  return {
    ...quote,
    attrs: { [REPLY_TO_ATTR]: reply.quoted },
    content: [author, ...(quote.content ?? [])],
  };
}

/**
 * The quote a reply leads with (`courierReplyQuoteNode`): the message's first
 * node, a blockquote whose first paragraph is the author in bold alone, then
 * one paragraph per line of the message it answers. `null` for any other
 * message, a quote of a selection included, whose blockquote names no author.
 *
 * A quote without the id is a reply only when it names an author a reply
 * named before replies carried one: `botName`, this chat's bot, or
 * `COURIER_PERSON_REPLY_AUTHOR`. Any other quote headed in bold, one pasted
 * from a document, stays the message's own content.
 */
export function courierReplyQuoteOf(
  content: JsonContent | null,
  botName: string | null,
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
  const quoted = quotedMessageOf(first.attrs?.[REPLY_TO_ATTR]);
  if (
    quoted === null &&
    author !== botName &&
    author !== COURIER_PERSON_REPLY_AUTHOR
  ) {
    return null;
  }
  return {
    author,
    lines,
    quoted,
    rest: { ...content, content: nodes.slice(1) },
  };
}

/**
 * The message a reply's quote leads to: the one it names by id, or, for a
 * reply sent before replies named it, the bot's send to the person with the
 * quoted text, at or before `repliedAt`, the reply's own time. `null` for such
 * a reply to a person's message, which no bot's send is.
 */
export function replyQuoteTargetOf(
  quote: CourierReplyQuote,
  repliedAt: number,
): ReplyQuoteTarget | null {
  if (quote.quoted !== null) return quote.quoted;
  if (quote.author === COURIER_PERSON_REPLY_AUTHOR) return null;
  return {
    kind: "sent-text",
    receiverAgentId: COURIER_PERSON_RECIPIENT,
    messageText: quote.lines.join("\n"),
    repliedAt,
  };
}

/**
 * Who a reply's quote names, for the reader. The reply stored the author as
 * its sender saw it, so "You" in a quote of a person's message is whoever
 * sent the reply. A person's message the rows hold names its author for this
 * reader: "You" for the reader's own, else the writer's name
 * (`quotedAuthor`, `null` for the reader's own, `undefined` while it is not
 * loaded). While it is not loaded, the stored author stands, except a "You"
 * in another person's reply, which names no one the reader knows.
 */
export function courierReplyQuoteAuthor(
  quote: CourierReplyQuote,
  quotedAuthor: string | null | undefined,
  repliedByViewer: boolean,
): string {
  if (quote.quoted?.kind !== "message") return quote.author;
  if (quotedAuthor === null) return COURIER_PERSON_REPLY_AUTHOR;
  if (quotedAuthor !== undefined && quotedAuthor.length > 0) {
    return quotedAuthor;
  }
  if (repliedByViewer || quote.author !== COURIER_PERSON_REPLY_AUTHOR) {
    return quote.author;
  }
  return COURIER_TEAMMATE_REPLY_AUTHOR;
}

/** The stored attr as a quoted message, or `null` for none or one unreadable. */
function quotedMessageOf(value: unknown): CourierQuotedMessage | null {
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
