import type { ReactNode } from "react";
import {
  deriveInterviewReviewModel,
  type InterviewReviewPage,
} from "@traycer/protocol/host/agent/gui/interview-review-model";
import { AnswerChoice } from "@/components/chat/segments/request-question-card";
import { RequestShell } from "@/components/chat/segments/request-shell";
import { outcomeLook } from "@/components/chat/segments/request-look";
import type { InterviewSegment } from "@/stores/composer/chat-store";

/**
 * A question the person answered or skipped, in the bubble every settled
 * request is: the verdict, the question and the answer, opening to each
 * question with its choices, the person's marked and the rest dimmed.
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
  const first = model.pages.at(0) ?? null;
  const fallback = joinedValues(
    model.fallbackAnswers.flatMap((answer) =>
      answer.draft ? [] : answer.values,
    ),
  );
  let answer: string | null = null;
  if (!skipped) answer = first === null ? fallback : answerText(first);
  const more = model.pages.length - 1;
  const look = outcomeLook(skipped ? "skipped" : "answered");
  let details: ReactNode = null;
  if (model.pages.length > 0) {
    details = model.pages.map((page, index) => (
      <AnsweredQuestion
        key={page.question.questionId ?? index}
        page={page}
        skipped={skipped}
      />
    ));
  } else if (answer !== null) {
    // No questions to page through: the answer, whole, which the line can
    // only show cut.
    details = (
      <p className="m-0 whitespace-pre-wrap break-words text-foreground">
        {answer}
      </p>
    );
  }
  return (
    <div data-testid="courier-answered-question" className="w-full min-w-0">
      <RequestShell
        label="Question from the agent"
        kind="Question"
        askedAt={null}
        aside={null}
        footer={null}
        settled={{
          icon: look.icon,
          tone: look.tone,
          verdict: look.verdict,
          mono: false,
          at: null,
          answerLink: null,
          notice: null,
          facts: null,
          subject: (
            <>
              {first?.question.question ?? "Question"}
              {answer === null ? null : (
                <>
                  {" "}
                  <span className="font-medium text-foreground">{answer}</span>
                </>
              )}
              {more > 0 ? ` and ${more} more` : null}
            </>
          ),
        }}
      >
        {details}
      </RequestShell>
    </div>
  );
}

/** What the person picked or wrote for one question, on one line. */
function answerText(page: InterviewReviewPage): string | null {
  const picked = page.selectedOptionIndices.flatMap((index) => {
    const option = page.question.options.at(index);
    return option === undefined ? [] : [option.label];
  });
  const typed = typedAnswer(page);
  return joinedValues(typed === null ? picked : [...picked, typed]);
}

function AnsweredQuestion(props: {
  readonly page: InterviewReviewPage;
  readonly skipped: boolean;
}): ReactNode {
  const { page, skipped } = props;
  const chosen = skipped ? [] : page.selectedOptionIndices;
  const typed = skipped ? null : typedAnswer(page);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <p className="m-0 font-medium break-words text-foreground">
        {page.question.question}
      </p>
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
        {page.question.options.map((option, index) => (
          <AnswerChoice
            key={option.label}
            label={option.label}
            chosen={chosen.includes(index)}
            pick={false}
          />
        ))}
        {typed === null ? null : (
          <AnswerChoice label={typed} chosen pick={false} />
        )}
      </ul>
    </div>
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
