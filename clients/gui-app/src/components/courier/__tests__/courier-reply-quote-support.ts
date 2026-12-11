import type { JsonContent } from "@traycer/protocol/common/registry";
import { buildQuoteBlockquote } from "@/components/chat/quote/append-quote-to-draft";

/**
 * A person's reply as the chat sends it: `replyQuote` in
 * `courier-reply-send.ts`, built the same way from the same quote builder - a
 * blockquote whose first paragraph is the author in bold alone, then one
 * paragraph per line of the message answered, an empty line an empty
 * paragraph - ahead of what the person typed.
 */
export function replyQuoteBlock(author: string, text: string): JsonContent {
  const quote = buildQuoteBlockquote({ text, fenceLanguage: null });
  const heading: JsonContent = {
    type: "paragraph",
    content: [{ type: "text", text: author, marks: [{ type: "bold" }] }],
  };
  return { ...quote, content: [heading, ...(quote.content ?? [])] };
}

export function paragraphOf(text: string): JsonContent {
  return { type: "paragraph", content: [{ type: "text", text }] };
}

/** The doc a reply sends: the quote, then what the person typed. */
export function replyContent(input: {
  readonly author: string;
  readonly quoted: string;
  readonly typed: ReadonlyArray<string>;
}): JsonContent {
  return {
    type: "doc",
    content: [
      replyQuoteBlock(input.author, input.quoted),
      ...input.typed.map(paragraphOf),
    ],
  };
}
