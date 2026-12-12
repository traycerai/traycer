import type {
  ChatRequestFieldValue,
  ChatRequestInput,
  ChatRequestSettlement,
} from "@traycer/protocol/persistence/epic/content-blocks";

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

function settledValue(
  settlement: ChatRequestSettlement,
  field: RequestField,
): ChatRequestFieldValue | null {
  return (
    settlement.answers.find((answer) => answer.fieldId === field.fieldId)
      ?.value ?? null
  );
}

/** The card's title: the request's own, or its one field's label. */
export function requestTitle(input: ChatRequestInput): string | null {
  if (input.title !== null) return input.title;
  return input.fields.length === 1 ? input.fields[0].label : null;
}

/**
 * What a settled question shows chosen for `field`: the person's answer, or,
 * for a skipped question, the pick the agent kept.
 */
export function settledFieldValue(
  settlement: ChatRequestSettlement,
  field: RequestField,
): ChatRequestFieldValue | null {
  if (settlement.outcome === "answered") return settledValue(settlement, field);
  return settlement.outcome === "skipped" ? field.pick : null;
}

/**
 * A settled question's answer per field, as the person's answer bubble says
 * it: what was asked (the title for a one-field question that has one), and
 * what was picked or typed.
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
    answer: valueText(field, settledFieldValue(settlement, field)),
  }));
}
