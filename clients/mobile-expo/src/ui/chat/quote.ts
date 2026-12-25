import {
  leadingReplyQuote,
  type CourierReplyQuote,
} from "@traycer/protocol/host/courier/reply-quote";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatTranscriptJumpTarget } from "@/stores/chats/chat-transcript-jump-store";
import { plainText } from "./parse-markdown";

export const YOU = "You";
export const TEAMMATE = "Teammate";

/** The quote a person's message leads with, when it replies to a message. */
export function replyQuoteOf(
  content: JsonContent | null,
  botName: string,
): CourierReplyQuote | null {
  const quote = leadingReplyQuote(content);
  // An older reply names nobody by id. Only a quote of the bot or the person
  // is one; any other bold quote is the message's own text.
  return quote === null ||
    (quote.quoted === null && quote.author !== botName && quote.author !== YOU)
    ? null
    : quote;
}

/**
 * Who a reply's quote names, for this reader: "You" in it is whoever sent the
 * reply.
 */
export function quoteAuthor(
  quote: CourierReplyQuote,
  /** Writer of the quoted message: `null` the reader, `undefined` unknown. */
  writer: string | null | undefined,
  repliedByReader: boolean,
): string {
  if (quote.quoted?.kind === "block") return quote.author;
  if (quote.quoted !== null && writer !== undefined)
    return writer === null ? YOU : writer || TEAMMATE;
  return quote.author === YOU && !repliedByReader ? TEAMMATE : quote.author;
}

/** The first line of the message a reply quotes, as the reader saw it. */
export function quoteFirstLine(quote: CourierReplyQuote): string {
  const fromBot =
    quote.quoted === null
      ? quote.author !== YOU
      : quote.quoted.kind === "block";
  const lines = fromBot
    ? plainText(quote.lines.join("\n")).split("\n")
    : quote.lines;
  return (
    lines
      .find((line) => line.trim() !== "")
      ?.replace(/\s+/g, " ")
      .trim() ?? ""
  );
}

/** Where a quote leads, or `null` for a reply that names no message by id. */
export function quoteTarget(
  quote: CourierReplyQuote,
): ChatTranscriptJumpTarget | null {
  return quote.quoted;
}
