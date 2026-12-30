import type { QuoteTextSnapshot } from "@/components/chat/quote/append-quote-to-draft";
import { useChatAttachmentScope } from "@/components/chat/chat-attachment-scope-context";
import { QuoteArea } from "@/components/chat/quote/quote-area";
import {
  registerQuestionQuote,
  quotedAnswerText,
} from "@/components/chat/quote/question-quote";
import {
  draftsFromStoredAnswers,
  emptyDraft,
  draftToStoredAnswer,
} from "@/components/chat/segments/pending-interview/interview-draft";
import {
  readInterviewDraftSnapshot,
  useInterviewDraftStore,
} from "@/stores/composer/interview-draft-store";
import { useEffect, useRef } from "react";
import { useTabBodySelected } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import type {
  InterviewAnswer,
  InterviewQuestion,
  InterviewQuestionOption,
} from "@traycer/protocol/persistence/epic/schemas";
import { questionAllowsCustomAnswer } from "@/components/chat/segments/interview-custom-answer";
import { OptionRow } from "@/components/chat/segments/pending-interview/question-page";
import {
  RequestAsk,
  RequestShell,
} from "@/components/chat/segments/request-shell";
import {
  REQUEST_END_TARGET,
  REQUEST_TARGET,
} from "@/components/chat/segments/request-look";
import {
  PENDING_CARD_HIGHLIGHT_CLASSNAME,
  useRestartHighlightPulse,
} from "@/components/chat/chat-navigation-highlight";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface CourierQuestionProps {
  readonly question: InterviewQuestion;
  readonly isBusy: boolean;
  readonly onAnswer: ((answers: ReadonlyArray<InterviewAnswer>) => void) | null;
  /** `null` while the chat cannot send. */
  readonly onSkip: (() => void) | null;
  readonly onSomethingElse: () => void;
}

/**
 * A question with choices, in the request shell every open request is drawn
 * in, its choices as the rows the request question card draws. A choice
 * answers at once, and Skip skips it. "Something else", when the question
 * takes a written answer, opens the full question card. A notification that
 * lands on the question pulses and focuses it, as it does the full card.
 */
export function CourierQuestionCard(
  props: CourierQuestionProps & {
    readonly blockId: string;
    readonly navigationHighlighted: boolean;
    readonly highlightGeneration: number;
  },
) {
  const { navigationHighlighted, highlightGeneration } = props;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const scope = useChatAttachmentScope();
  useRestartHighlightPulse(
    navigationHighlighted,
    highlightGeneration,
    containerRef,
  );
  // A jump can land while the tile is kept mounted but hidden; focus waits
  // until it is shown, as the pulse does.
  const paneVisible = usePaneVisible();
  const tabSelected = useTabBodySelected();
  const shown = paneVisible && tabSelected;
  useEffect(() => {
    if (!navigationHighlighted || !shown) return;
    containerRef.current?.focus({ preventScroll: true });
  }, [highlightGeneration, navigationHighlighted, shown]);
  return (
    <div
      ref={containerRef}
      data-block-id={props.blockId}
      data-navigation-highlighted={navigationHighlighted ? "true" : undefined}
      tabIndex={-1}
      className={cn(
        "w-full rounded-xl outline-none transition-[background-color,box-shadow] duration-300",
        navigationHighlighted && PENDING_CARD_HIGHLIGHT_CLASSNAME,
      )}
    >
      {scope ? (
        <QuoteArea
          epicId={scope.epicId}
          chatId={scope.chatId}
          containerRef={containerRef}
          active={shown}
          bottomOverlayInsetPx={0}
          onQuoted={() => undefined}
        />
      ) : null}
      <CourierQuestionBody
        blockId={props.blockId}
        question={props.question}
        isBusy={props.isBusy}
        onAnswer={props.onAnswer}
        onSkip={props.onSkip}
        onSomethingElse={props.onSomethingElse}
      />
    </div>
  );
}

function CourierQuestionBody(
  props: CourierQuestionProps & { readonly blockId: string },
) {
  const scope = useChatAttachmentScope();
  const { question } = props;
  const disabled = props.onAnswer === null || props.isBusy;
  const skipDisabled = props.onSkip === null || props.isBusy;
  const quoteAnswer = (quote: QuoteTextSnapshot) => {
    if (!scope) return;
    const address = { epicId: scope.epicId, chatId: scope.chatId };
    const stored = readInterviewDraftSnapshot(address, props.blockId);
    const [draft] = draftsFromStoredAnswers(stored?.answers, [question]);
    const answer = {
      ...emptyDraft(),
      otherSelected: true,
      otherText: quotedAnswerText(draft.otherText, quote),
    };
    useInterviewDraftStore.getState().saveDraft(address, props.blockId, {
      pageIndex: 0,
      answers: [draftToStoredAnswer(answer, question)],
    });
    props.onSomethingElse();
  };
  const pick = (option: InterviewQuestionOption, index: number) => {
    if (props.onAnswer === null || props.isBusy) return;
    props.onAnswer([
      {
        questionId: question.questionId,
        question: question.question,
        values: [option.label],
        notes: null,
        selection: {
          questionIndex: 0,
          optionIndices: [index],
          optionLabels: [option.label],
          customText: null,
        },
      },
    ]);
  };
  return (
    <RequestShell
      find={null}
      label="Question from the agent"
      kind="Question"
      askedAt={null}
      aside={null}
      settled={null}
      footer={
        <>
          {questionAllowsCustomAnswer(question) ? (
            <Button
              type="button"
              size="default"
              variant="outline"
              className={REQUEST_TARGET}
              disabled={disabled}
              onClick={props.onSomethingElse}
            >
              Something else
            </Button>
          ) : null}
          <Button
            type="button"
            size="default"
            variant="ghost"
            className={REQUEST_END_TARGET}
            disabled={skipDisabled}
            onClick={props.onSkip ?? undefined}
          >
            Skip
          </Button>
        </>
      }
    >
      <RequestAsk>
        <span
          data-quotable="true"
          data-question-quote=""
          ref={(page) =>
            registerQuestionQuote(
              page,
              !disabled && questionAllowsCustomAnswer(question) && scope
                ? quoteAnswer
                : null,
            )
          }
        >
          {question.question}
        </span>
      </RequestAsk>
      {/* The card grows up from the message box, so a long list is bounded
          and scrolls while Skip stays put. */}
      <ul
        data-native-scrollbar="true"
        className="m-0 flex max-h-[min(55dvh,36rem)] min-h-0 list-none flex-col gap-1.5 overflow-y-auto overscroll-contain pl-0"
      >
        {question.options.map((option, index) => (
          <li key={option.label}>
            <OptionRow
              label={option.label}
              ariaLabel={option.label}
              option={null}
              description={
                option.description === option.label ? null : option.description
              }
              selected={false}
              pending={false}
              disabled={disabled}
              choiceKind="single"
              badge={null}
              badgeDescribesRow={false}
              onToggle={() => {
                pick(option, index);
              }}
            />
          </li>
        ))}
      </ul>
    </RequestShell>
  );
}

const OPTION_KEYS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** A choice's letter, A for the first. */
export function OptionKey(props: { readonly index: number }) {
  return (
    <span
      aria-hidden
      className="flex size-6 shrink-0 items-center justify-center rounded-md border border-border text-ui-xs text-muted-foreground"
    >
      {OPTION_KEYS.at(props.index) ?? ""}
    </span>
  );
}
