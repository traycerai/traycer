import { useEffect, useRef } from "react";
import { useTabBodySelected } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import type {
  InterviewAnswer,
  InterviewQuestion,
  InterviewQuestionOption,
} from "@traycer/protocol/persistence/epic/schemas";
import {
  CourierBotBubble,
  CourierCard,
} from "@/components/courier/courier-cards";
import {
  PENDING_CARD_HIGHLIGHT_CLASSNAME,
  useRestartHighlightPulse,
} from "@/components/chat/chat-navigation-highlight";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** The marker on a card the bot is waiting on the person to answer. */
function WaitingForYou() {
  return (
    <div className="flex items-center gap-2 bg-warning/10 px-3 py-2 text-ui-xs font-semibold text-warning-foreground">
      <span aria-hidden className="size-1.5 rounded-full bg-warning" />
      Waiting for you
    </div>
  );
}

const CHIP_LABEL_MAX = 32;
const CHIP_OPTIONS_MAX = 3;
const OPTION_KEYS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

interface CourierQuestionProps {
  readonly question: InterviewQuestion;
  readonly isBusy: boolean;
  readonly onAnswer: ((answers: ReadonlyArray<InterviewAnswer>) => void) | null;
  /** `null` while the chat cannot send. */
  readonly onSkip: (() => void) | null;
  readonly onSomethingElse: () => void;
}

/**
 * A question with choices: the bot's bubble with the choices as chips under
 * it, or, for longer or more choices, a card listing them by letter under the
 * marker approvals waiting on the person carry. A choice answers at once, and
 * Skip skips it. "Something else", when the question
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
  const containerRef = useRef<HTMLElement | null>(null);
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
    <section
      ref={containerRef}
      aria-label="Question"
      data-block-id={props.blockId}
      data-navigation-highlighted={navigationHighlighted ? "true" : undefined}
      tabIndex={-1}
      className={cn(
        "w-full rounded-xl outline-none transition-[background-color,box-shadow] duration-300",
        navigationHighlighted && PENDING_CARD_HIGHLIGHT_CLASSNAME,
      )}
    >
      <CourierQuestionBody
        question={props.question}
        isBusy={props.isBusy}
        onAnswer={props.onAnswer}
        onSkip={props.onSkip}
        onSomethingElse={props.onSomethingElse}
      />
    </section>
  );
}

function CourierQuestionBody(props: CourierQuestionProps) {
  const { question } = props;
  const disabled = props.onAnswer === null || props.isBusy;
  const skipDisabled = props.onSkip === null || props.isBusy;
  const somethingElse = question.allowsCustomAnswer;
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
  if (asChips(question.options)) {
    return (
      <div
        className="flex flex-col items-start gap-2"
        data-testid="courier-question-chips"
      >
        <CourierBotBubble focusable={false}>
          <p className="m-0 text-ui leading-normal text-foreground">
            {question.question}
          </p>
        </CourierBotBubble>
        <div className="flex flex-wrap gap-2">
          {question.options.map((option, index) => (
            <Button
              key={option.label}
              type="button"
              variant="outline"
              className="rounded-full"
              disabled={disabled}
              onClick={() => {
                pick(option, index);
              }}
            >
              {option.label}
            </Button>
          ))}
          {somethingElse ? (
            <Button
              type="button"
              variant="muted"
              className="rounded-full"
              disabled={disabled}
              onClick={props.onSomethingElse}
            >
              Something else
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            className="rounded-full"
            disabled={skipDisabled}
            onClick={props.onSkip ?? undefined}
          >
            Skip
          </Button>
        </div>
      </div>
    );
  }
  return (
    <CourierCard tone="waiting" shape="card" testId="courier-question-list">
      <WaitingForYou />
      <div className="flex flex-col gap-2 p-3">
        {/* The card grows up from the message box, so a long list is bounded
            and scrolls, as the classic question card's body does, while Skip
            stays put. */}
        <div
          data-native-scrollbar="true"
          className="flex min-h-0 max-h-[min(55dvh,36rem)] flex-col gap-2 overflow-y-auto overscroll-contain"
        >
          <h3 className="m-0 px-1 pb-1 text-ui-sm font-semibold text-foreground">
            {question.question}
          </h3>
          {question.options.map((option, index) => (
            <Button
              key={option.label}
              type="button"
              variant="card-row"
              size="card-row"
              className="w-full"
              disabled={disabled}
              onClick={() => {
                pick(option, index);
              }}
            >
              <OptionKey index={index} />
              <span className="flex min-w-0 flex-col">
                <span className="whitespace-normal text-foreground">
                  {option.label}
                </span>
                {option.description === null ||
                option.description === option.label ? null : (
                  <small className="whitespace-normal text-ui-xs text-muted-foreground">
                    {option.description}
                  </small>
                )}
              </span>
            </Button>
          ))}
          {somethingElse ? (
            <Button
              type="button"
              variant="card-row"
              size="card-row"
              className="w-full"
              disabled={disabled}
              onClick={props.onSomethingElse}
            >
              <OptionKey index={question.options.length} />
              <span className="text-muted-foreground">Something else</span>
            </Button>
          ) : null}
        </div>
        <div className="flex justify-end">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={skipDisabled}
            onClick={props.onSkip ?? undefined}
          >
            Skip
          </Button>
        </div>
      </div>
    </CourierCard>
  );
}

function asChips(options: ReadonlyArray<InterviewQuestionOption>): boolean {
  return (
    options.length <= CHIP_OPTIONS_MAX &&
    options.every(
      (option) =>
        option.label.length <= CHIP_LABEL_MAX &&
        (option.description === null || option.description.trim() === ""),
    )
  );
}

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
