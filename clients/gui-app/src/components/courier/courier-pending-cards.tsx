import { useEffect, useRef } from "react";
import { useTabBodySelected } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import { SquareTerminal, Wrench } from "lucide-react";
import type { ChatApprovalState } from "@traycer/protocol/host/agent/gui/subscribe";
import { deriveToolInputDetail } from "@traycer/protocol/host/agent/gui/tool-input-detail";
import type {
  InterviewAnswer,
  InterviewQuestion,
  InterviewQuestionOption,
} from "@traycer/protocol/persistence/epic/schemas";
import {
  CourierBotBubble,
  CourierCard,
  CourierCardCommand,
  CourierCardRow,
} from "@/components/courier/courier-cards";
import {
  PENDING_CARD_HIGHLIGHT_CLASSNAME,
  useRestartHighlightPulse,
} from "@/components/chat/chat-navigation-highlight";
import { humanActionableApprovals } from "@/components/epic-canvas/renderers/chat-approval-visibility";
import { Button } from "@/components/ui/button";
import {
  autoModeRuleDisplayName,
  autoModeRuleDraftAction,
  autoModeRuleDraftText,
  type AutoModeRuleDraftWorkspace,
} from "@/lib/auto-mode/auto-mode-rule-copy";
import { deriveToolInputSummary } from "@/lib/segment-summary";
import { cn } from "@/lib/utils";
import type { TabHostSettingsOpts } from "@/stores/tabs/system-overlay-types";

/** The marker on a card the bot is waiting on the person to answer. */
function WaitingForYou() {
  return (
    <div className="flex items-center gap-1.5 bg-warning/10 px-3 py-1.5 text-ui-xs font-semibold text-warning-foreground">
      <span aria-hidden className="size-1.5 rounded-full bg-warning" />
      Waiting for you
    </div>
  );
}

/**
 * The approvals the person can answer now, each as a card. One still with the
 * judge is not the person's yet, so it is not drawn. A notification that
 * lands on one pulses it, as it does the approval queue's row.
 */
export function CourierPendingApprovalCards(props: {
  readonly approvals: ReadonlyArray<ChatApprovalState>;
  readonly canAct: boolean;
  /** The approvals whose decision is on its way to the host or accepted. */
  readonly decisionsInFlight: ReadonlySet<string>;
  readonly onDecision: (approvalId: string, approved: boolean) => void;
  readonly ruleDraftWorkspace: AutoModeRuleDraftWorkspace;
  readonly onOpenSettings: (opts: TabHostSettingsOpts) => void;
  readonly highlightedApprovalId: string | null;
  readonly highlightGeneration: number;
}) {
  const actionable = humanActionableApprovals(props.approvals);
  if (actionable.length === 0) return null;
  return (
    // Capped, so several waiting at once leave the conversation in view and
    // scroll on their own; the inset keeps a pulsing card's ring inside.
    <div className="flex max-h-[50vh] flex-col gap-2 overflow-y-auto p-0.5">
      {actionable.map((approval) => {
        // A card whose decision is on its way takes no other.
        const canAct =
          props.canAct && !props.decisionsInFlight.has(approval.approvalId);
        return (
          <CourierPendingApprovalCard
            key={approval.approvalId}
            approval={approval}
            canAct={canAct}
            onDecision={props.onDecision}
            ruleDraftWorkspace={props.ruleDraftWorkspace}
            onOpenSettings={props.onOpenSettings}
            navigationHighlighted={
              props.highlightedApprovalId === approval.approvalId
            }
            highlightGeneration={props.highlightGeneration}
          />
        );
      })}
    </div>
  );
}

function CourierPendingApprovalCard(props: {
  readonly approval: ChatApprovalState;
  readonly canAct: boolean;
  readonly onDecision: (approvalId: string, approved: boolean) => void;
  readonly ruleDraftWorkspace: AutoModeRuleDraftWorkspace;
  readonly onOpenSettings: (opts: TabHostSettingsOpts) => void;
  readonly navigationHighlighted: boolean;
  readonly highlightGeneration: number;
}) {
  const { approval, canAct, onDecision, navigationHighlighted } = props;
  const cardRef = useRef<HTMLDivElement | null>(null);
  useRestartHighlightPulse(
    navigationHighlighted,
    props.highlightGeneration,
    cardRef,
  );
  const summary = deriveToolInputSummary(approval.toolName, approval.input);
  const detail = deriveToolInputDetail(approval.toolName, approval.input);
  const command = detail?.kind === "command" ? detail.command : null;
  const alwaysAllowRule = alwaysAllowRuleText(
    approval,
    summary,
    props.ruleDraftWorkspace,
  );
  const repo = repoName(props.ruleDraftWorkspace);
  return (
    <div
      ref={cardRef}
      data-approval-id={approval.approvalId}
      data-navigation-highlighted={navigationHighlighted ? "true" : undefined}
      data-navigation-highlight-generation={
        navigationHighlighted ? String(props.highlightGeneration) : undefined
      }
      className={cn(
        "w-full rounded-xl transition-[background-color,box-shadow] duration-300",
        navigationHighlighted && PENDING_CARD_HIGHLIGHT_CLASSNAME,
      )}
    >
      <CourierCard tone="waiting" testId="courier-pending-approval">
        <WaitingForYou />
        <CourierCardRow
          icon={
            command === null ? (
              <Wrench className="size-4" aria-hidden />
            ) : (
              <SquareTerminal className="size-4" aria-hidden />
            )
          }
          title={command === null ? approval.toolName : "Run a command"}
          detail={repo === null ? null : `in ${repo}`}
          action={null}
        />
        {command !== null || summary !== null ? (
          <CourierCardCommand command={command ?? summary ?? ""} whole />
        ) : null}
        <div className="flex flex-wrap justify-end gap-2 px-3 pb-3">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={!canAct}
            onClick={() => {
              onDecision(approval.approvalId, false);
            }}
          >
            Deny
          </Button>
          {alwaysAllowRule === null ? null : (
            // Allows this request and opens the rule that allows the rest, for
            // the person to save.
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!canAct}
              onClick={() => {
                onDecision(approval.approvalId, true);
                props.onOpenSettings({
                  section: "permissions",
                  tab: "rules",
                  draft: { section: "allow", text: alwaysAllowRule },
                  resetToGeneral: false,
                });
              }}
            >
              Always allow
            </Button>
          )}
          <Button
            type="button"
            variant="default"
            size="sm"
            disabled={!canAct}
            onClick={() => {
              onDecision(approval.approvalId, true);
            }}
          >
            Allow once
          </Button>
        </div>
      </CourierCard>
    </div>
  );
}

/**
 * The allow rule "Always allow" drafts, or `null` when the approval offers no
 * way to allow it from now on: only a soft judge refusal of a call that names
 * an action does, the same rule the approval queue's "Allow from now on…"
 * follows.
 */
function alwaysAllowRuleText(
  approval: ChatApprovalState,
  summary: string | null,
  workspace: AutoModeRuleDraftWorkspace,
): string | null {
  if (approval.reason === null || approval.reason.tier !== "soft") return null;
  const action = autoModeRuleDraftAction({
    inputSummary: summary,
    toolName: approval.toolName,
  });
  if (action === null) return null;
  return autoModeRuleDraftText({
    workspace,
    ruleName: autoModeRuleDisplayName(approval.reason.rule),
    action,
  });
}

function repoName(workspace: AutoModeRuleDraftWorkspace): string | null {
  if (workspace.remote === null) return null;
  return workspace.remote.split("/").at(-1) ?? null;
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
          <p className="m-0 text-ui leading-7 text-foreground">
            {question.question}
          </p>
        </CourierBotBubble>
        <div className="flex flex-wrap gap-2">
          {question.options.map((option, index) => (
            <Button
              key={option.label}
              type="button"
              variant="outline"
              size="sm"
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
              size="sm"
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
            size="sm"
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
    <CourierCard tone="waiting" testId="courier-question-list">
      <WaitingForYou />
      <div className="flex flex-col gap-2 p-3">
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
