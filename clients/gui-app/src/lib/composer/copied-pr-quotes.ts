import type { AttachedPrQuote } from "@/lib/composer/attached-pr-quotes";

const COPIED_PR_QUOTES_ATTRIBUTE = "data-copied-pr-quotes";

/** A quote to keep on paste, where a page's quotes are pasted as their text. */
export const PASTED_PR_QUOTE_ATTRIBUTE = "data-composer-pr-quote";

/**
 * Marks a card with the quotes it stands for, so that a selection copied
 * across it pastes as those quotes and not as the words the card draws.
 */
export function copiedPrQuotesAttribute(
  quotes: ReadonlyArray<AttachedPrQuote>,
): Readonly<Record<typeof COPIED_PR_QUOTES_ATTRIBUTE, string>> {
  return {
    [COPIED_PR_QUOTES_ATTRIBUTE]: JSON.stringify(
      quotes.map((quote) => quote.lines),
    ),
  };
}

const COPIED_WORDS_ATTRIBUTE = "data-copied-words";

/** For words of the message that stand in a button. */
export const COPIED_WORDS = { [COPIED_WORDS_ATTRIBUTE]: "" } as const;

/** A group of quotes is a button whose words are its own. */
const NOT_COPIED_SELECTOR = `button:not([${COPIED_PR_QUOTES_ATTRIBUTE}]), .sr-only, [data-attachment-image-badge]`;

/**
 * What `range` takes in of the cards above a sent message's text, in their
 * order, as blocks a message box reads back: a quote whose card it covers, and
 * otherwise the words it covers.
 */
export function copiedAttachments(
  range: Range,
  within: Element,
): {
  readonly blocks: ReadonlyArray<HTMLElement>;
  readonly holdsQuote: boolean;
} {
  const cards = [
    ...within.querySelectorAll(`[${COPIED_PR_QUOTES_ATTRIBUTE}]`),
  ].filter((card) => coversWordsOf(range, card));
  const blocks: HTMLElement[] = [];
  const placed = new Set<Element>();
  for (const node of textNodesIn(within)) {
    const card = cards.find((candidate) => candidate.contains(node));
    if (card !== undefined) {
      if (!placed.has(card)) blocks.push(...quotesOf(card));
      placed.add(card);
      continue;
    }
    if (!range.intersectsNode(node) || !isCopied(node)) continue;
    const text = node.data.slice(
      node === range.startContainer ? range.startOffset : 0,
      node === range.endContainer ? range.endOffset : undefined,
    );
    if (text.trim().length > 0) blocks.push(paragraphOf(text));
  }
  return { blocks, holdsQuote: placed.size > 0 };
}

function isCopied(node: Text): boolean {
  const nearest =
    node.parentElement?.closest(
      `${NOT_COPIED_SELECTOR}, [${COPIED_WORDS_ATTRIBUTE}]`,
    ) ?? null;
  return nearest === null || nearest.hasAttribute(COPIED_WORDS_ATTRIBUTE);
}

/** The quotes `card` stands for, as blocks the message box keeps as quotes. */
function quotesOf(card: Element): ReadonlyArray<HTMLElement> {
  return copiedLines(card.getAttribute(COPIED_PR_QUOTES_ATTRIBUTE) ?? "[]").map(
    (lines) => {
      const quote = document.createElement("blockquote");
      quote.setAttribute(PASTED_PR_QUOTE_ATTRIBUTE, "");
      quote.append(...lines.map(paragraphOf));
      return quote;
    },
  );
}

function textNodesIn(element: Element): ReadonlyArray<Text> {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) {
    if (walker.currentNode instanceof Text) nodes.push(walker.currentNode);
  }
  return nodes;
}

function coversWordsOf(range: Range, card: Element): boolean {
  if (!range.intersectsNode(card)) return false;
  const left = document.createRange();
  left.selectNodeContents(card);
  if (card.contains(range.startContainer)) {
    left.setEnd(range.startContainer, range.startOffset);
    if (left.toString().length > 0) return false;
    left.selectNodeContents(card);
  }
  if (!card.contains(range.endContainer)) return true;
  left.setStart(range.endContainer, range.endOffset);
  return left.toString().length === 0;
}

function copiedLines(value: string): ReadonlyArray<ReadonlyArray<string>> {
  const parsed: unknown = JSON.parse(value);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(
    (lines): lines is string[] =>
      Array.isArray(lines) && lines.every((line) => typeof line === "string"),
  );
}

function paragraphOf(text: string): HTMLParagraphElement {
  const paragraph = document.createElement("p");
  paragraph.textContent = text;
  return paragraph;
}
