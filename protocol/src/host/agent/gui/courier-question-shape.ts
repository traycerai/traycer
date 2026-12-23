import type { InterviewQuestion } from "@traycer/protocol/persistence/epic/schemas";

/**
 * Whether a pending question is drawn as the conversation's own card: one
 * question with one answer from a list. Anything else - several questions,
 * several answers at once - keeps the full question card.
 */
export function courierAsksSimply(
  questions: ReadonlyArray<InterviewQuestion>,
): boolean {
  if (questions.length !== 1) return false;
  const question = questions[0];
  return !question.multiSelect && question.options.length > 0;
}
