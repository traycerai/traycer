import type { JsonContent } from "@traycer/protocol/common/registry";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type { ReplyQuoteTarget } from "@/components/epic-canvas/renderers/chat-tile-jump-logic";
import { buildQuoteBlockquote } from "@/components/chat/quote/append-quote-to-draft";
import {
  COURIER_REPLY_TO_ATTR,
  leadingReplyQuote,
  type CourierReplyQuote,
} from "@traycer/protocol/host/courier/reply-quote";
import {
  markdownToPlainText,
  markdownToPlainTextBlocks,
} from "@/lib/markdown/markdown-to-plain-text";
import type { CourierReply } from "@/stores/courier/courier-reply-store";

export type { CourierReplyQuote };

/** Who a reply to the viewer's own message names. */
export const COURIER_PERSON_REPLY_AUTHOR = "You";

/**
 * Who a reply to another person's message names where it cannot say who
 * wrote it: their name is not known, or the message is not loaded.
 */
export const COURIER_TEAMMATE_REPLY_AUTHOR = "Teammate";

/**
 * How many blocks of a quote the person's bubble draws in a bot's conversation,
 * counting the author's line of a reply's quote (`USER_BUBBLE_QUOTE`).
 */
export const COURIER_QUOTE_BLOCKS_SHOWN = 2;

/**
 * Another person's name as a bubble shows it and a reply to it names them:
 * their label, or "Teammate" where the label is empty or is only the member id
 * the chat could not put a name to.
 */
export function courierPersonName(
  label: string | null,
  userId: string | null,
): string {
  const name = label?.trim() ?? "";
  return name.length === 0 || name === userId
    ? COURIER_TEAMMATE_REPLY_AUTHOR
    : name;
}

/**
 * The message being replied to, on one line, as the bar above the message box
 * shows it: a bot's message as the text a reader sees of its markdown, a
 * person's as they wrote it, since a person's message is plain text. The reply
 * still quotes the message as written.
 */
export function courierReplyExcerpt(reply: CourierReply): string {
  return oneLine(
    reply.quoted.kind === "block"
      ? markdownToPlainText(reply.text)
      : reply.text,
  );
}

/**
 * {@link courierReplyExcerpt} for a reply already sent, read back from its
 * quote: what the bar above the message box showed while it was written.
 */
export function courierReplyQuoteExcerpt(quote: CourierReplyQuote): string {
  const text = quote.lines.join("\n");
  return oneLine(
    quote.quoted?.kind === "block" ? markdownToPlainText(text) : text,
  );
}

/**
 * The first line of the message a reply's quote holds, as its strip shows it:
 * a bot's message's first paragraph, heading, list item or other block as a
 * reader sees it, a person's first line as they wrote it. The quote's own
 * lines stay as written, for finding the message it answers.
 */
export function courierReplyQuoteFirstBlock(quote: CourierReplyQuote): string {
  if (!quotesBotMessage(quote)) {
    return quote.lines.find((line) => line.trim().length > 0) ?? "";
  }
  return (
    markdownToPlainTextBlocks(quote.lines.join("\n"))
      .map(oneLine)
      .find((block) => block.length > 0) ?? ""
  );
}

/**
 * Whether a quote answers a bot's message, whose text is markdown: one whose
 * id names a send's block, or, for a reply sent before replies named the
 * message, one whose author is not the person (`courierReplyQuoteOf` reads
 * such a quote only when it names the chat's bot or the person).
 */
function quotesBotMessage(quote: CourierReplyQuote): boolean {
  if (quote.quoted !== null) return quote.quoted.kind === "block";
  return quote.author !== COURIER_PERSON_REPLY_AUTHOR;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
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
    attrs: { [COURIER_REPLY_TO_ATTR]: reply.quoted },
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
  const quote = leadingReplyQuote(content);
  if (
    quote === null ||
    (quote.quoted === null &&
      quote.author !== botName &&
      quote.author !== COURIER_PERSON_REPLY_AUTHOR)
  ) {
    return null;
  }
  return quote;
}

/** A reply's quote held out of an edit: the node as stored, and its reading. */
export interface HeldReplyQuote {
  readonly node: JsonContent;
  readonly quote: CourierReplyQuote;
}

/**
 * The quote an edit of `content` holds out of the editor: the leading quote of
 * a reply that names the message it answers. `null` for any other message,
 * one leading with a quote the person wrote or with a reply's quote from
 * before replies named their message included: those edit as text.
 */
export function heldReplyQuoteOf(
  content: JsonContent | null,
): HeldReplyQuote | null {
  const quote = leadingReplyQuote(content);
  if (content === null || quote === null || quote.quoted === null) return null;
  // A quote read from the content is its first node.
  const [node] = content.content ?? [];
  return { node, quote };
}

/** `own`, what the person wrote, sent behind the held quote as stored. */
export function withHeldReplyQuote(
  held: HeldReplyQuote,
  own: JsonContent,
): JsonContent {
  return { ...own, content: [held.node, ...(own.content ?? [])] };
}

/**
 * What the person wrote in `edited`, an edit of `original`: all of it, or for
 * a reply whose quote the edit holds, what follows that quote. Whether an
 * edit may be sent is read from this.
 */
export function editOwnContent(
  original: JsonContent | null,
  edited: JsonContent,
): JsonContent {
  if (heldReplyQuoteOf(original) === null) return edited;
  return leadingReplyQuote(edited)?.rest ?? edited;
}

/**
 * An edit of a reply, as it is sent: the editor keeps no id on a quote, so a
 * quote the edit left as it was gets back the id of the message it answers,
 * from the message before the edit. A quote the edit changed, or one the
 * message did not lead with, is sent as edited.
 */
export function withCourierReplyTarget(
  original: JsonContent | null,
  edited: JsonContent,
): JsonContent {
  const before = leadingReplyQuote(original);
  const after = leadingReplyQuote(edited);
  if (
    before === null ||
    before.quoted === null ||
    after === null ||
    after.quoted !== null
  ) {
    return edited;
  }
  const [first, ...rest] = edited.content ?? [];
  const [quoteBefore] = original?.content ?? [];
  // Compared whole, inline nodes included: a mention added to a quoted line
  // is a change the plain text of its lines does not show.
  if (
    canonicalContent(first.content ?? []) !==
    canonicalContent(quoteBefore.content ?? [])
  ) {
    return edited;
  }
  return {
    ...edited,
    content: [
      {
        ...first,
        attrs: { ...first.attrs, [COURIER_REPLY_TO_ATTR]: before.quoted },
      },
      ...rest,
    ],
  };
}

/**
 * Content as one string that two equal documents share: keys in order, and
 * an attribute with no value left out, as an editor may add or drop one.
 */
function canonicalContent(nodes: ReadonlyArray<JsonContent>): string {
  return JSON.stringify(nodes.map(canonicalNode));
}

function canonicalNode(node: JsonContent): unknown {
  const attrs = Object.entries(node.attrs ?? {})
    .filter(([, value]) => value !== null && value !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return [
    node.type,
    node.text ?? null,
    attrs,
    (node.marks ?? []).map((mark) => canonicalNode(mark)),
    (node.content ?? []).map((child) => canonicalNode(child)),
  ];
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
 * reader (`quotedAuthor`): "You" for the reader's own (`null`), the writer's
 * name, or "Teammate" for a writer the chat cannot name (`""`); `undefined`
 * while it is not loaded. Otherwise, a reply without the message's id
 * included, the stored author stands, except a "You" in another person's
 * reply, which names no one the reader knows.
 */
export function courierReplyQuoteAuthor(
  quote: CourierReplyQuote,
  quotedAuthor: string | null | undefined,
  repliedByViewer: boolean,
): string {
  if (quote.quoted?.kind === "block") return quote.author;
  if (quote.quoted !== null && quotedAuthor !== undefined) {
    if (quotedAuthor === null) return COURIER_PERSON_REPLY_AUTHOR;
    return quotedAuthor.length > 0
      ? quotedAuthor
      : COURIER_TEAMMATE_REPLY_AUTHOR;
  }
  if (quote.author !== COURIER_PERSON_REPLY_AUTHOR || repliedByViewer) {
    return quote.author;
  }
  return COURIER_TEAMMATE_REPLY_AUTHOR;
}
