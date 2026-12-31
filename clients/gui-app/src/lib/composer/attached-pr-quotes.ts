import type { JsonContent } from "@traycer/protocol/common/registry";
import { contentHasInput } from "@/lib/composer/composer-blocks";

/** The first line of every quote `lib/pr/pr-quote.ts` builds. */
const PR_LINE = /^PR (\S+\/\S+#\d+)(?: · .+)?$/;

/** A pull request's quote, in the words its card draws. */
export interface AttachedPrQuote {
  /** `owner/repo#number`. */
  readonly slug: string;
  /** What was said or, for a file or a check, what it is. */
  readonly text: string;
  /** What it is of, after the pull request: who said it, the file and line. */
  readonly origin: string | null;
}

/** `null` for a quote that names no pull request. */
export function attachedPrQuote(node: JsonContent): AttachedPrQuote | null {
  if (node.type !== "blockquote") return null;
  const lines = (node.content ?? []).map(plainText);
  const [first = "", ...others] = lines;
  const slug = PR_LINE.exec(first)?.[1];
  if (slug === undefined) return null;
  const kind = first.slice(`PR ${slug} · `.length);
  const blank = others.indexOf("");
  const about = blank === -1 ? [] : others.slice(0, blank);
  const said = (blank === -1 ? others : others.slice(blank + 1))
    .filter((line) => line.length > 0)
    .join("\n");
  const origin = [kind, ...about].filter((line) => line.length > 0).join(" · ");
  if (said.length > 0) {
    return { slug, text: said, origin: origin.length === 0 ? null : origin };
  }
  return { slug, text: origin.length === 0 ? first : origin, origin: null };
}

/**
 * The pull request quotes a message starts with, which stand on cards above
 * its text, and that text. A quote further down was put between the person's
 * own lines and stays there.
 */
export function splitAttachedPrQuotes(content: JsonContent): {
  readonly quotes: ReadonlyArray<AttachedPrQuote>;
  readonly text: JsonContent;
} {
  const quotes: AttachedPrQuote[] = [];
  for (const node of content.content ?? []) {
    const quote = attachedPrQuote(node);
    if (quote === null) break;
    quotes.push(quote);
  }
  return quotes.length === 0
    ? { quotes, text: content }
    : {
        quotes,
        text: {
          ...content,
          content: (content.content ?? []).slice(quotes.length),
        },
      };
}

/**
 * As {@link splitAttachedPrQuotes} for a sent message, whose text is nothing
 * at all when only quotes were sent.
 */
export function sentPrQuotes(content: JsonContent | null): {
  readonly quotes: ReadonlyArray<AttachedPrQuote>;
  readonly text: JsonContent | null;
} {
  if (content === null) return { quotes: [], text: null };
  const { quotes, text } = splitAttachedPrQuotes(content);
  return quotes.length === 0 || contentHasInput(text)
    ? { quotes, text }
    : { quotes, text: { ...text, content: [] } };
}

/** Puts a quote after those already attached, and leaves the text alone. */
export function attachPrQuote(
  content: JsonContent,
  quote: JsonContent,
): JsonContent {
  const nodes = content.content ?? [];
  const { quotes } = splitAttachedPrQuotes(content);
  const text = nodes.slice(quotes.length);
  return {
    ...content,
    content: [
      ...nodes.slice(0, quotes.length),
      quote,
      ...(text.length === 0 ? [{ type: "paragraph" }] : text),
    ],
  };
}

/** Takes attached quotes off, by their place among them. */
export function withoutPrQuotes(
  content: JsonContent,
  indexes: ReadonlySet<number>,
): JsonContent {
  return {
    ...content,
    content: (content.content ?? []).filter((_, index) => !indexes.has(index)),
  };
}

/** Quotes of one pull request, each with its place among all of them. */
export interface AttachedPrQuoteGroup {
  readonly slug: string;
  readonly quotes: ReadonlyArray<{
    readonly index: number;
    readonly quote: AttachedPrQuote;
  }>;
}

export function attachedPrQuoteGroups(
  quotes: ReadonlyArray<AttachedPrQuote>,
): ReadonlyArray<AttachedPrQuoteGroup> {
  return [...new Set(quotes.map((quote) => quote.slug))].map((slug) => ({
    slug,
    quotes: quotes
      .map((quote, index) => ({ index, quote }))
      .filter((entry) => entry.quote.slug === slug),
  }));
}

function plainText(node: JsonContent): string {
  return node.text ?? (node.content ?? []).map(plainText).join("");
}
