import type { ReactNode } from "react";
import { Check } from "lucide-react";
import { CourierCard } from "@/components/courier/courier-cards";
import {
  deriveInterviewReviewModel,
  type InterviewReviewPage,
} from "@/components/chat/segments/interview-review-model";
import { cn } from "@/lib/utils";
import type { InterviewSegment } from "@/stores/composer/chat-store";

/**
 * A question the person answered or skipped, under the bubble that asked it:
 * each question with its choices, the person's marked and the rest dimmed,
 * and what they typed or that they skipped it.
 */
export function CourierAnsweredQuestionCard(props: {
  readonly segment: InterviewSegment;
}): ReactNode {
  const { segment } = props;
  const model = deriveInterviewReviewModel({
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
  const skipped = model.outcome === "skipped";
  return (
    <CourierCard
      tone="plain"
      shape="answered"
      testId="courier-answered-question"
    >
      {model.pages.map((page, index) => (
        <AnsweredQuestion
          key={page.question.questionId ?? index}
          page={page}
          skipped={skipped}
        />
      ))}
      {model.pages.length > 0 ? null : (
        // Answers to questions the record no longer holds: what was given.
        <QuestionLines
          question={null}
          choices={[]}
          typed={
            skipped
              ? null
              : joinedValues(
                  model.fallbackAnswers.flatMap((answer) =>
                    answer.draft ? [] : answer.values,
                  ),
                )
          }
          skipped={skipped}
        />
      )}
    </CourierCard>
  );
}

interface QuestionChoice {
  readonly label: string;
  readonly chosen: boolean;
}

function AnsweredQuestion(props: {
  readonly page: InterviewReviewPage;
  readonly skipped: boolean;
}): ReactNode {
  const { page, skipped } = props;
  const chosen = skipped ? [] : page.selectedOptionIndices;
  return (
    <QuestionLines
      question={page.question.question}
      choices={page.question.options.map((option, index) => ({
        label: option.label,
        chosen: chosen.includes(index),
      }))}
      typed={skipped ? null : typedAnswer(page)}
      skipped={skipped}
    />
  );
}

/** What the person wrote rather than picked, or `null` when they picked. */
function typedAnswer(page: InterviewReviewPage): string | null {
  if (page.customText !== null && page.customText.trim().length > 0) {
    return page.customText;
  }
  if (page.fidelity !== "neutral") return null;
  return joinedValues(page.values);
}

function joinedValues(values: ReadonlyArray<string>): string | null {
  const text = values
    .map((value) => value.trim())
    .filter((value) => value.length > 0)
    .join(", ");
  return text.length === 0 ? null : text;
}

function QuestionLines(props: {
  readonly question: string | null;
  readonly choices: ReadonlyArray<QuestionChoice>;
  readonly typed: string | null;
  readonly skipped: boolean;
}): ReactNode {
  return (
    <div className="flex min-w-0 flex-col gap-2 px-3 py-2.5 not-first:border-t not-first:border-input">
      {props.question === null ? null : (
        <span className="text-ui-md font-semibold text-foreground [overflow-wrap:anywhere]">
          {props.question}
        </span>
      )}
      {props.choices.length === 0 && props.typed === null ? null : (
        <ul className="m-0 flex list-none flex-wrap gap-x-3.5 gap-y-1.5 p-0">
          {props.choices.map((choice) => (
            <QuestionChoiceItem
              key={choice.label}
              label={choice.label}
              chosen={choice.chosen}
            />
          ))}
          {props.typed === null ? null : (
            <QuestionChoiceItem label={props.typed} chosen />
          )}
        </ul>
      )}
      {props.skipped ? (
        <small className="text-ui-xs text-muted-foreground">Skipped</small>
      ) : null}
    </div>
  );
}

function QuestionChoiceItem(props: {
  readonly label: string;
  readonly chosen: boolean;
}): ReactNode {
  return (
    <li
      className={cn(
        "inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-full border py-0.75 text-ui-sm [overflow-wrap:anywhere]",
        props.chosen
          ? "border-border pr-2.5 pl-2 text-foreground"
          : "border-transparent px-0 text-muted-foreground",
      )}
    >
      {props.chosen ? (
        <>
          <Check className="size-3 shrink-0" aria-hidden />
          <span className="sr-only">Chosen: </span>
        </>
      ) : null}
      {props.label}
    </li>
  );
}
