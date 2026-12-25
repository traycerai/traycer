import type {
  ChatRequestFieldValue,
  ChatRequestInput,
  ChatRequestSettlement,
} from "@traycer/protocol/persistence/epic/content-blocks";
import {
  requestTitle,
  settledFieldValue,
  valueText,
} from "@/components/chat/segments/request-question-values";
import type { FieldDraft } from "./session";

export type RequestField = ChatRequestInput["fields"][number];

export function draftFromValue(
  field: RequestField,
  value: ChatRequestFieldValue | null,
): FieldDraft {
  const text = value?.text ?? "";
  return {
    optionIds: value?.optionIds ?? [],
    text,
    content: null,
    otherSelected: field.type !== "text" && text.length > 0,
  };
}

/** What goes to the host for one field. Text beside options needs "Other". */
export function answerOf(
  field: RequestField,
  draft: FieldDraft,
): ChatRequestFieldValue {
  const text = draft.text.trim();
  if (field.type === "text")
    return { optionIds: [], text: text.length === 0 ? null : text };
  return {
    optionIds: [...draft.optionIds],
    text: draft.otherSelected && text.length > 0 ? text : null,
  };
}

export function isAnswered(value: ChatRequestFieldValue): boolean {
  return value.optionIds.length > 0 || value.text !== null;
}

/** The draft after `optionId` is tapped. */
export function toggled(
  field: RequestField,
  draft: FieldDraft,
  optionId: string,
): FieldDraft {
  if (field.type !== "multiChoice")
    return { ...draft, optionIds: [optionId], otherSelected: false };
  return {
    ...draft,
    optionIds: draft.optionIds.includes(optionId)
      ? draft.optionIds.filter((id) => id !== optionId)
      : [...draft.optionIds, optionId],
  };
}

/** The draft after "Other" is tapped: a single choice gives up its option. */
export function withOther(field: RequestField, draft: FieldDraft): FieldDraft {
  return field.type === "multiChoice"
    ? { ...draft, otherSelected: true }
    : { ...draft, optionIds: [], otherSelected: true };
}

/**
 * What a settled question's row says. Once the answer is on its way it leads,
 * so a long question cannot push it out of view.
 */
export function questionSummary(
  input: ChatRequestInput,
  settlement: ChatRequestSettlement,
  answerOnly: boolean,
): string {
  const answers = input.fields.map((field) =>
    valueText(field, settledFieldValue(settlement, field)),
  );
  if (answerOnly || input.title !== null || input.fields.length <= 1) {
    const answer = answers.filter((text) => text.length > 0).join("; ");
    if (answerOnly && answer.length > 0) return answer;
    return [requestTitle(input) ?? "Question", answer]
      .filter((text) => text.length > 0)
      .join(" ");
  }
  return input.fields
    .map((field, index) => [field.label, answers[index]].join(" ").trim())
    .join("; ");
}
