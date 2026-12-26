import {
  deriveInterviewReviewModel,
  type InterviewReviewModel,
  type InterviewReviewPage,
} from "@traycer/protocol/host/agent/gui/interview-review-model";
import {
  questionBodyFindUnitId,
  questionLabelFindUnitId,
} from "@/components/chat/segments/question-find-units";
import type { InterviewSegment } from "@/stores/composer/chat-store";

/** What `CourierAnsweredQuestionCard` draws of a settled question, and find counts. */

export function answeredQuestionModel(
  segment: InterviewSegment,
): InterviewReviewModel {
  return deriveInterviewReviewModel({
    blockId: segment.id,
    status: segment.status,
    questions: segment.questions,
    answers: segment.answers,
    draftAnswers: segment.draftAnswers,
    outcome: segment.outcome,
    settlement: segment.settlement,
    error: segment.error,
    delivery: segment.delivery,
    forkedWithoutAnswer: segment.forkedWithoutAnswer,
  });
}

/** What the person wrote rather than picked, or `null` when they picked. */
export function typedAnswer(page: InterviewReviewPage): string | null {
  if (page.customText !== null && page.customText.trim().length > 0) {
    return page.customText;
  }
  if (page.fidelity !== "neutral") return null;
  return joinedValues(page.values);
}

/** The answer of a card with no questions to page through. */
export function unpagedAnswer(model: InterviewReviewModel): string | null {
  if (model.outcome === "skipped" || model.pages.length > 0) return null;
  return joinedValues(
    model.fallbackAnswers.flatMap((answer) =>
      answer.draft ? [] : answer.values,
    ),
  );
}

export function joinedValues(values: ReadonlyArray<string>): string | null {
  const text = values
    .map((value) => value.trim())
    .filter((value) => value.length > 0)
    .join(", ");
  return text.length === 0 ? null : text;
}

/** The words of the opened card, by the unit each is drawn in. */
export function answeredQuestionFindTexts(
  segment: InterviewSegment,
): ReadonlyArray<{ readonly unitId: string; readonly text: string }> {
  const model = answeredQuestionModel(segment);
  const unpaged = unpagedAnswer(model);
  if (unpaged !== null) {
    return [{ unitId: questionBodyFindUnitId(segment.id, 0), text: unpaged }];
  }
  return model.pages.flatMap((page, index) => {
    const typed = model.outcome === "skipped" ? null : typedAnswer(page);
    return [
      {
        unitId: questionLabelFindUnitId(segment.id, index),
        text: page.question.question,
      },
      {
        unitId: questionBodyFindUnitId(segment.id, index),
        text: [
          ...page.question.options.map((option) => option.label),
          ...(typed === null ? [] : [typed]),
        ].join("\n"),
      },
    ];
  });
}
