import type { JsonContent } from "@traycer/protocol/common/registry";

/** A reply's quote, read back from the message the person sent with it. */
export interface CourierReplyQuote {
  /** Who wrote the message it answers, as the reply named them. */
  readonly author: string;
  /** That message's text, line by line, as the reply quoted it. */
  readonly lines: ReadonlyArray<string>;
  /** The message without its quote: what the person wrote. */
  readonly rest: JsonContent;
}

/**
 * The quote a reply leads with (`replyQuote` in `courier-reply-send.ts`): the
 * message's first node, a blockquote whose first paragraph is the author in
 * bold alone, then one paragraph per line of the message it answers. `null`
 * for any other message, a quote of a selection included, whose blockquote
 * names no author.
 */
export function courierReplyQuoteOf(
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
  return { author, lines, rest: { ...content, content: nodes.slice(1) } };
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
