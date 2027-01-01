import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  ChatRequestFieldValue,
  ChatRequestInput,
  ChatRequestSettlement,
} from "@traycer/protocol/persistence/epic/content-blocks";
import { drawnAnswerText } from "@/components/chat/segments/answer-mention-doc";
import { outcomeLook } from "@/components/chat/segments/request-look";

type RequestField = ChatRequestInput["fields"][number];

/** A value as the person reads it: the picked options' labels, then the text. */
export function valueText(
  field: RequestField,
  value: ChatRequestFieldValue | null,
): string {
  if (value === null) return "";
  const labels = value.optionIds.flatMap((id) => {
    const option = field.options.find((candidate) => candidate.id === id);
    return option === undefined ? [] : [option.label];
  });
  return [...labels, ...(value.text === null ? [] : [value.text])].join(", ");
}

/** What a question reads where the person sent the card without answering it. */
export const NOT_ANSWERED = "Not answered";

/** Whether `value` holds an answer. The host refuses one that does not. */
export function hasAnswer(value: ChatRequestFieldValue): boolean {
  return value.optionIds.length > 0 || value.text !== null;
}

/** What the person answered `field` on a card they sent. */
export function sentAnswerText(
  settlement: ChatRequestSettlement,
  field: RequestField,
): string {
  const value = settledFieldValue(settlement, field);
  return value === null ? NOT_ANSWERED : valueText(field, value);
}

/** The card's title: the request's own, or its one field's label. */
export function requestTitle(input: ChatRequestInput): string | null {
  if (input.title !== null) return input.title;
  return input.fields.length === 1 ? input.fields[0].label : null;
}

interface QuestionTextSource {
  readonly title: string | null;
  readonly fields: ReadonlyArray<{ readonly label: string }>;
}

/**
 * A question's text as a reply quote and clipboard copy hold it: its title
 * first when present, then each field's label as its own paragraph. Blank
 * lines keep the sent quote strip on the title alone while preserving every
 * asked question for the agent and copy-text.
 */
export function questionReplyText(input: QuestionTextSource): string {
  const parts: string[] = [];
  const title = input.title?.trim() ?? "";
  if (title.length > 0) parts.push(title);
  for (const field of input.fields) {
    const label = field.label.trim();
    if (label.length === 0) continue;
    if (parts.length === 1 && parts[0] === label) continue;
    parts.push(label);
  }
  return parts.length === 0 ? "Question" : parts.join("\n\n");
}

/**
 * What a settled question shows chosen for `field`: the answer the person
 * gave, or the agent recorded from their message.
 */
export function settledFieldValue(
  settlement: ChatRequestSettlement,
  field: RequestField,
): ChatRequestFieldValue | null {
  if (
    settlement.outcome !== "answered" &&
    settlement.outcome !== "answeredInChat"
  ) {
    return null;
  }
  return (
    settlement.answers.find((answer) => answer.fieldId === field.fieldId)
      ?.value ?? null
  );
}

/**
 * A settled question's answer per field, as the person's answer bubble says
 * it: what was asked (the title for a one-field question that has one), and
 * what was picked or typed, or that it was left out.
 */
export function settledAnswerLines(
  input: ChatRequestInput,
  settlement: ChatRequestSettlement,
): ReadonlyArray<{
  readonly key: string;
  readonly asked: string;
  readonly answer: string;
}> {
  return input.fields.map((field) => ({
    key: field.fieldId,
    asked:
      input.fields.length === 1
        ? (requestTitle(input) ?? field.label)
        : field.label,
    answer: sentAnswerText(settlement, field),
  }));
}

/** A question's answer bubble as it reads, line by line. */
export function questionAnswerWords(
  input: ChatRequestInput,
  settlement: ChatRequestSettlement,
): string {
  const lines = settledAnswerLines(input, settlement);
  return (
    settlement.outcome === "answered"
      ? lines.flatMap((line) => [line.asked, drawnAnswerText(line.answer)])
      : [
          ...lines.map((line) => line.asked),
          outcomeLook(settlement.outcome).verdict,
        ]
  ).join("\n");
}

/** Plain text as a composer doc, one paragraph per line. */
export function docFromText(text: string): JsonContent {
  return {
    type: "doc",
    content: text
      .split(/\r\n?|\n/)
      .map((line) =>
        line.length === 0
          ? { type: "paragraph" }
          : { type: "paragraph", content: [{ type: "text", text: line }] },
      ),
  };
}
