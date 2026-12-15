import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  InterviewAnswer,
  InterviewQuestion,
} from "@traycer/protocol/persistence/epic/schemas";
import { buildQuoteBlockquote } from "@/components/chat/quote/append-quote-to-draft";

/** Options listed for one question; the rest are counted. */
export const CROSS_QUESTION_MAX_OPTIONS = 6;
/** Characters of one option's description. */
export const CROSS_QUESTION_MAX_DESCRIPTION_CHARS = 120;
/** Characters of the whole quote, cut at a line. */
export const CROSS_QUESTION_MAX_CHARS = 2000;

/**
 * What Cross Question quotes into the thread it opens: a thread starts with
 * none of its bot's conversation, so the question it is about rides in the
 * person's first message. Each question with its header, its options (label
 * and description) and the answer recorded for it, if any; questions are
 * separated by a blank line. Long descriptions, long option lists and a long
 * card are cut, so the quote stays readable in the message box.
 */
export function crossQuestionQuoteText(
  questions: ReadonlyArray<InterviewQuestion>,
  answers: ReadonlyArray<InterviewAnswer>,
): string {
  const parts = questions.map((question, index) =>
    questionLines(question, answerFor(question, index, questions, answers)),
  );
  return capLines(
    parts.flatMap((lines, index) => (index === 0 ? lines : ["", ...lines])),
  );
}

/** The quote as the blockquote a selection quote makes, or `null` for no questions. */
export function crossQuestionQuote(
  questions: ReadonlyArray<InterviewQuestion>,
  answers: ReadonlyArray<InterviewAnswer>,
): JsonContent | null {
  const text = crossQuestionQuoteText(questions, answers);
  if (text.trim().length === 0) return null;
  return buildQuoteBlockquote({ text, fenceLanguage: null });
}

function questionLines(
  question: InterviewQuestion,
  answer: InterviewAnswer | null,
): string[] {
  const header = oneLine(question.header ?? "");
  const text = oneLine(question.question);
  const lines = [
    header.length === 0 || header === text ? text : `${header}: ${text}`,
  ];
  const shown = question.options.slice(0, CROSS_QUESTION_MAX_OPTIONS);
  for (const option of shown) {
    const description = cut(
      oneLine(option.description ?? ""),
      CROSS_QUESTION_MAX_DESCRIPTION_CHARS,
    );
    const label = oneLine(option.label);
    lines.push(
      description.length === 0 ? `- ${label}` : `- ${label}: ${description}`,
    );
  }
  const hidden = question.options.length - shown.length;
  if (hidden > 0) lines.push(`- …and ${String(hidden)} more`);
  if (answer !== null) {
    const values = answer.values.map(oneLine).filter((v) => v.length > 0);
    const notes = oneLine(answer.notes ?? "");
    if (values.length > 0 || notes.length > 0) {
      const said = values.join(", ");
      lines.push(
        `Answer: ${
          notes.length === 0
            ? said
            : said.length === 0
              ? notes
              : `${said} (${notes})`
        }`,
      );
    }
  }
  return lines;
}

/**
 * The recorded answer to the question at `index`: by its id when both carry
 * one, else by its text, else by position when the card answered every
 * question in order with no ids or texts to go by.
 */
function answerFor(
  question: InterviewQuestion,
  index: number,
  questions: ReadonlyArray<InterviewQuestion>,
  answers: ReadonlyArray<InterviewAnswer>,
): InterviewAnswer | null {
  if (question.questionId !== null) {
    const byId = answers.find((a) => a.questionId === question.questionId);
    if (byId !== undefined) return byId;
  }
  const byText = answers.find((a) => a.question === question.question);
  if (byText !== undefined) return byText;
  if (answers.length !== questions.length) return null;
  const positional = answers[index];
  return positional.questionId === null && positional.question === null
    ? positional
    : null;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function cut(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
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
