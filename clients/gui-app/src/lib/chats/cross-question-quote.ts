import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  deriveInterviewReviewModel,
  type InterviewReviewInput,
  type InterviewReviewPage,
} from "@traycer/protocol/host/agent/gui/interview-review-model";
import type { InterviewQuestion } from "@traycer/protocol/persistence/epic/schemas";
import { buildQuoteBlockquote } from "@/components/chat/quote/append-quote-to-draft";

/** Options listed for one question; the rest are counted. */
export const CROSS_QUESTION_MAX_OPTIONS = 6;
/** Characters of one option's label. */
export const CROSS_QUESTION_MAX_LABEL_CHARS = 80;
/** Characters of one option's description. */
export const CROSS_QUESTION_MAX_DESCRIPTION_CHARS = 120;
/** Characters of one line of a question or an answer. */
export const CROSS_QUESTION_MAX_LINE_CHARS = 400;
/** Characters of the whole quote, cut at a line. */
export const CROSS_QUESTION_MAX_CHARS = 2000;

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** What a question contributes: its lines, its options, then its answer. */
interface QuotedQuestion {
  readonly question: ReadonlyArray<string>;
  readonly options: ReadonlyArray<string>;
  readonly answer: ReadonlyArray<string>;
}

/**
 * What Cross Question quotes into the thread it opens: a thread starts with
 * none of its bot's conversation, so the question it is about rides in the
 * person's first message.
 *
 * Read through the card's own review model (`deriveInterviewReviewModel`), so
 * the quote says what the card shows and nothing it does not: each question
 * with its header, its options and the answer the card places on it; a
 * skipped card's questions as skipped; answers the card cannot place on one
 * question (two questions worded alike, a card resumed without its
 * questions), once each, apart; never an unsent draft.
 *
 * The questions and answers are kept first: options fill what room is left
 * under `CROSS_QUESTION_MAX_CHARS`, so a card with long options still quotes
 * every question. Lines are cut between graphemes.
 */
export function crossQuestionQuoteText(input: InterviewReviewInput): string {
  const model = deriveInterviewReviewModel(input);
  const skipped = model.outcome === "skipped";
  const questions = model.pages.map((page) => quotedPage(page, skipped));
  const placed = model.fallbackAnswers
    .filter((answer) => !answer.draft)
    .map((answer) => ({
      question: answer.question === null ? [] : questionText(answer.question),
      options: [],
      answer: answerLines(answer.values, answer.notes),
    }));
  const unplaced =
    placed.length > 0 && questions.length > 0
      ? [
          {
            question: ["Other answers on this card:"],
            options: [],
            answer: [],
          },
          ...placed,
        ]
      : placed;
  return capLines(withOptionsThatFit([...questions, ...unplaced]));
}

/** The quote as the blockquote a selection quote makes, or `null` for none. */
export function crossQuestionQuote(
  input: InterviewReviewInput,
): JsonContent | null {
  const text = crossQuestionQuoteText(input);
  if (text.trim().length === 0) return null;
  return buildQuoteBlockquote({ text, fenceLanguage: null });
}

function quotedPage(
  page: InterviewReviewPage,
  skipped: boolean,
): QuotedQuestion {
  return {
    question: questionLines(page.question),
    options: optionLines(page.question),
    answer: pageAnswer(page, skipped),
  };
}

function pageAnswer(
  page: InterviewReviewPage,
  skipped: boolean,
): ReadonlyArray<string> {
  if (page.fidelity === "draft") return skipped ? ["Skipped"] : [];
  if (page.fidelity === "no-answer") {
    // A submitted answer with only a note shows that note on the card.
    const noted = answerLines([], page.notes);
    if (noted.length > 0) return noted;
    return skipped ? ["Skipped"] : [];
  }
  return answerLines(page.values, page.notes);
}

function questionLines(question: InterviewQuestion): ReadonlyArray<string> {
  const header = oneLine(question.header ?? "");
  const [first = "", ...rest] = questionText(question.question);
  if (header.length === 0 || header === first) return [first, ...rest];
  return [`${header}: ${first}`, ...rest];
}

/** A question's own lines, its indentation kept, cut to a line's width. */
function questionText(text: string): ReadonlyArray<string> {
  const lines = text.split(/\r\n?|\n/).map((line) => line.trimEnd());
  while (lines.length > 1 && lines[0].trim().length === 0) lines.shift();
  while (lines.length > 1 && lines[lines.length - 1].trim().length === 0) {
    lines.pop();
  }
  return lines.map((line) => cut(line, CROSS_QUESTION_MAX_LINE_CHARS));
}

function optionLines(question: InterviewQuestion): ReadonlyArray<string> {
  return question.options.map((option) => {
    const label = cut(oneLine(option.label), CROSS_QUESTION_MAX_LABEL_CHARS);
    const description = cut(
      oneLine(option.description ?? ""),
      CROSS_QUESTION_MAX_DESCRIPTION_CHARS,
    );
    return description.length === 0
      ? `- ${label}`
      : `- ${label}: ${description}`;
  });
}

function answerLines(
  values: ReadonlyArray<string>,
  notes: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const said = values
    .map(oneLine)
    .filter((value) => value.length > 0)
    .join(", ");
  const noted = notes
    .map(oneLine)
    .filter((note) => note.length > 0)
    .join("; ");
  const lines: string[] = [];
  if (said.length > 0) lines.push(`Answer: ${said}`);
  if (noted.length > 0) lines.push(`Note: ${noted}`);
  return lines.map((line) => cut(line, CROSS_QUESTION_MAX_LINE_CHARS));
}

/**
 * Each question's lines and answer, with as many of its options (up to
 * `CROSS_QUESTION_MAX_OPTIONS`) as the room the questions and answers leave
 * holds, and a count of the rest; questions apart by a blank line.
 */
function withOptionsThatFit(
  quoted: ReadonlyArray<QuotedQuestion>,
): ReadonlyArray<string> {
  const fixed = quoted.flatMap((entry, index) => [
    ...(index === 0 ? [] : [""]),
    ...entry.question,
    ...entry.answer,
  ]);
  let room = CROSS_QUESTION_MAX_CHARS - lengthOf(fixed);
  return quoted.flatMap((entry, index) => {
    const shown: string[] = [];
    for (const line of entry.options.slice(0, CROSS_QUESTION_MAX_OPTIONS)) {
      // Room is kept for the count line after it.
      if (line.length + 1 > room - 24) break;
      shown.push(line);
      room -= line.length + 1;
    }
    const hidden = entry.options.length - shown.length;
    if (hidden > 0) {
      const more = `- …and ${String(hidden)} more`;
      shown.push(more);
      room -= more.length + 1;
    }
    return [
      ...(index === 0 ? [] : [""]),
      ...entry.question,
      ...shown,
      ...entry.answer,
    ];
  });
}

function lengthOf(lines: ReadonlyArray<string>): number {
  return lines.reduce((total, line) => total + line.length + 1, 0);
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** `text` cut to `max` UTF-16 units with "…", never inside a grapheme. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = 0;
  for (const { index, segment } of GRAPHEMES.segment(text)) {
    if (index + segment.length > max - 1) break;
    end = index + segment.length;
  }
  return `${text.slice(0, end).trimEnd()}…`;
}

/** The lines joined, ending at the last whole line that fits, then "…". */
function capLines(lines: ReadonlyArray<string>): string {
  const whole = lines.join("\n");
  if (whole.length <= CROSS_QUESTION_MAX_CHARS) return whole;
  const kept: string[] = [];
  let length = 0;
  for (const line of lines) {
    const next = length + line.length + 1;
    if (next > CROSS_QUESTION_MAX_CHARS - 1) break;
    kept.push(line);
    length = next;
  }
  if (kept.length === 0) return cut(whole, CROSS_QUESTION_MAX_CHARS);
  return [...kept, "…"].join("\n");
}
