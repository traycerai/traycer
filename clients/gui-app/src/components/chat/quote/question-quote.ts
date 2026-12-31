import { extractPlainTextFromComposerNodes } from "@traycer/protocol/common/composer-plain-text";
import {
  buildQuoteBlockquote,
  type QuoteTextSnapshot,
} from "./append-quote-to-draft";

type QuoteAnswer = (quote: QuoteTextSnapshot) => void;

// One selection listener serves the whole virtualized transcript. The mounted
// page owns its editor and draft, including when two tiles show the same card.
const answers = new WeakMap<Element, QuoteAnswer>();

export function registerQuestionQuote(
  page: HTMLElement | null,
  answer: QuoteAnswer | null,
) {
  if (!page || !answer) return;
  answers.set(page, answer);
  return () => {
    answers.delete(page);
  };
}

export function answerForSelection(root: Element): QuoteAnswer | null {
  const page = root.closest("[data-question-quote]");
  return page === null ? null : (answers.get(page) ?? null);
}

/** Provider interviews have plain text fields. Leave a line for the reply. */
export function quotedAnswerText(
  text: string,
  quote: QuoteTextSnapshot,
): string {
  const excerpt = extractPlainTextFromComposerNodes([
    buildQuoteBlockquote(quote),
  ]);
  const separator = text.length === 0 || text.endsWith("\n") ? "" : "\n";
  return text + separator + excerpt + "\n";
}
