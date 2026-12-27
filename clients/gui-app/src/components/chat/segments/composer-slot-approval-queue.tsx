import { browserApproval, type BrowserApproval } from "./browser-approval";
import {
  connectorApproval,
  denial,
  hasJudgeReason,
} from "./connector-approval";
import { ConnectorApprovalBody } from "./connector-approval-body";
import { useRef } from "react";
import { Check, ChevronRight, ShieldAlert, ShieldCheck, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { RequestAsker } from "@/components/chat/segments/request-asker";
import { REQUEST_TARGET } from "./request-look";
import {
  RequestAsk,
  RequestCommand,
} from "@/components/chat/segments/request-shell";
import { useRunningTurnMessage } from "@/components/chat/segments/use-request-session";
import { ToolInputPanel } from "@/components/chat/segments/tool-input-panel";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import {
  PENDING_CARD_HIGHLIGHT_CLASSNAME,
  useRestartHighlightPulse,
} from "@/components/chat/chat-navigation-highlight";
import { deriveToolInputSummary } from "@/lib/segment-summary";
import {
  approvalCardText,
  askedPost,
  type ApprovalCardText,
  type AskedPost,
} from "@traycer/protocol/host/agent/gui/approval-text";
import {
  approvalIdsLeftOutOfApproveAll,
  bulkApprovableApprovals,
  humanActionableApprovals,
} from "@/components/epic-canvas/renderers/chat-approval-visibility";
import {
  APPROVAL_PAUSED_LINE,
  INDIVIDUAL_APPROVAL_MARKER,
  JUDGE_FIX_IN_SETTINGS_LABEL,
  approvalWaitLine,
  individualApprovalCountLine,
  isJudgeUnavailableReason,
  judgeUnavailableHumanLine,
  judgeWaitDisclosure,
} from "@/components/chat/segments/approval-card-disclosure";
import {
  AUTO_JUDGE_ALLOW_FROM_NOW_ON_LABEL,
  allowRuleDraftSettings,
  autoJudgeTierLine,
  autoModeRuleDisplayName,
  autoModeRuleDraftAction,
  type AutoModeRuleDraftWorkspace,
} from "@/lib/auto-mode/auto-mode-rule-copy";
import { useElapsedSeconds } from "@/hooks/use-elapsed-seconds";
import { useSampledNow } from "@/lib/relative-time";
import { bareToolName } from "@traycer/protocol/host/agent/gui/activity-step-label";
import { COURIER_BOT_BUBBLE } from "@/components/courier/courier-cards";
import { cn } from "@/lib/utils";
import type {
  ChatApprovalReason,
  ChatApprovalState,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { codexTraycerCommand } from "@traycer/protocol/host/agent/gui/codex-traycer-command";
import {
  deriveToolInputDetail,
  type ToolInputDetail,
} from "@traycer/protocol/host/agent/gui/tool-input-detail";
import type { TabHostSettingsOpts } from "@/stores/tabs/system-overlay-types";

interface ComposerSlotApprovalQueueProps {
  readonly approvals: ReadonlyArray<ChatApprovalState>;
  readonly canAct: boolean;
  readonly onDecision: (approvalId: string, approved: boolean) => void;
  readonly highlightedApprovalId: string | null;
  readonly highlightedGeneration?: number;
  /**
   * What this chat's workspace binding says about where it runs, for the rule
   * "Allow from now on…" drafts. Either part is `null` when unknown.
   */
  readonly ruleDraftWorkspace: AutoModeRuleDraftWorkspace;
  readonly canDraftRule?: boolean;
  readonly canOpenJudge?: boolean;
  /** Opens Settings; the card's two links land on Permissions tabs. */
  readonly onOpenSettings: (opts: TabHostSettingsOpts) => void;
}

/**
 * Copy for each judge stage, keyed by `ChatApprovalState.reviewing`.
 *
 * Two stages, two very different waits: the fast pass answers within seconds,
 * the deep one reads the conversation and may run for minutes, so the line
 * says which one is running rather than one generic "Reviewing…" for both.
 * "Auto mode" rather than "the judge": this is the mode the user chose, and the
 * same shield as its icon, so the wait is recognisably that mode at work.
 */
const JUDGE_REVIEWING_LABEL: Record<
  NonNullable<ChatApprovalState["reviewing"]>,
  string
> = {
  checking: "Auto mode is checking",
  reviewing: "Auto mode is reading the conversation",
};

/**
 * Single canonical surface for ALL pending approvals - one row when there
 * is one, N rows when many. Replaces the prior split where a single
 * approval lived in the composer slot and ≥2 spilled inline. Keeps the
 * action surface consistent regardless of queue depth.
 *
 * Under the `auto` permission mode a row can be here without being a question:
 * an approval a judge is still deciding rides the same list carrying
 * `reviewing`, and renders its stage with no buttons (plan decision 19 - there
 * is no human override while the judge runs; the stage-2 cap bounds the wait).
 * The bulk actions therefore act on - and count - only the rows a human can
 * actually answer, so "Approve all" can never resolve a call the judge is still
 * thinking about.
 *
 * "Approve all" also leaves out a row the provider stamped `cautious`, and the
 * header says how many it left: those are asks the provider or the user's own
 * rule wants answered one by one. "Deny all" takes them with the rest.
 */
export function ComposerSlotApprovalQueue(
  props: ComposerSlotApprovalQueueProps,
) {
  const { approvals, canAct, onDecision } = props;
  const count = approvals.length;
  if (count === 0) return null;
  const actionable = humanActionableApprovals(approvals);
  const bulkApprovable = bulkApprovableApprovals(approvals);
  const leftOutIds = approvalIdsLeftOutOfApproveAll(approvals);
  const individualCount = leftOutIds.size;
  const showBulk = actionable.length >= 2;
  // Nothing is needed from the user while every row is still with the judge, so
  // the heading does not claim otherwise. It flips to "Approval needed" the
  // moment one row is actually answerable - including the same card's other
  // rows, which is the common case in a queue of several calls.
  const awaitingJudgeOnly = actionable.length === 0;
  // While every row is with the judge the HEADER is the wait line: the quiet
  // card is one line naming the stage, then the commands. It describes the
  // first judged row, which is the one running - the judge's per-chat queue
  // admits one call at a time - and that row does not repeat it.
  const headerApproval = awaitingJudgeOnly
    ? (approvals.find((approval) => approval.reviewing !== null) ?? null)
    : null;
  const headerStage = headerApproval?.reviewing ?? null;
  return (
    // The heading follows the flag, and that is the whole fix for the
    // post-retirement flicker: once an allowed command retires its own card,
    // EVERY judged command puts a row on screen for the ~5 s stage-1 spawn. A
    // five-second muted line saying what the pause is for is good feedback; an
    // uppercase alert saying the same thing is what makes a working feature
    // feel like it is malfunctioning. The alert returns the instant any row
    // becomes answerable, which this flag already tracks. No timer and no
    // hold: a threshold delay would open a race where a retire arriving during
    // the hold lets the card appear AFTER the allow.
    <div
      className={cn(
        // A request the agent is blocked on is a bot bubble, as every
        // request is (`RequestShell`).
        "@container flex min-w-0 flex-col gap-2 text-ui-sm",
        COURIER_BOT_BUBBLE,
      )}
      data-testid="approval-prompt"
    >
      {headerApproval !== null && headerStage !== null ? (
        <JudgeReviewingLine
          stage={headerStage}
          startedAt={headerApproval.requestedAt}
          placement="header"
        />
      ) : null}
      {awaitingJudgeOnly ? null : (
        // Wraps, so on a narrow pane the bulk buttons drop below the labels
        // instead of running past the card.
        <div className="flex flex-wrap items-center gap-2">
          <ShieldAlert
            className="size-3.5 shrink-0 text-warning-foreground"
            aria-hidden
          />
          <span className="select-none font-medium uppercase text-overline text-warning-foreground">
            Approval needed
          </span>
          {showBulk ? (
            <>
              <span aria-hidden className="text-muted-foreground/40">
                ·
              </span>
              <span className="text-ui-xs text-muted-foreground">
                {actionable.length} pending
              </span>
              {individualCount > 0 ? (
                <>
                  <span aria-hidden className="text-muted-foreground/40">
                    ·
                  </span>
                  <span
                    className="text-ui-xs text-muted-foreground"
                    data-testid="approval-individual-count"
                  >
                    {individualApprovalCountLine(individualCount)}
                  </span>
                </>
              ) : null}
              <div className="ml-auto flex flex-wrap items-center gap-2 @max-md:w-full">
                <Button
                  type="button"
                  size="sm"
                  className={REQUEST_TARGET}
                  variant="outline"
                  disabled={!canAct}
                  onClick={() => {
                    for (const approval of actionable) {
                      onDecision(approval.approvalId, false);
                    }
                  }}
                >
                  <X className="size-3.5" aria-hidden />
                  Deny all
                </Button>
                <Button
                  type="button"
                  size="sm"
                  className={REQUEST_TARGET}
                  variant="default"
                  disabled={!canAct || bulkApprovable.length === 0}
                  onClick={() => {
                    for (const approval of bulkApprovable) {
                      onDecision(approval.approvalId, true);
                    }
                  }}
                >
                  <Check className="size-3.5" aria-hidden />
                  Approve all
                </Button>
              </div>
            </>
          ) : null}
        </div>
      )}
      <div className="flex flex-col divide-y divide-border/30">
        {approvals.map((approval) => (
          <ApprovalRow
            key={approval.approvalId}
            approval={approval}
            canAct={canAct}
            onDecision={onDecision}
            navigationHighlighted={
              props.highlightedApprovalId === approval.approvalId
            }
            highlightGeneration={props.highlightedGeneration ?? 0}
            stageInHeader={approval === headerApproval}
            leftOutOfApproveAll={
              showBulk ? leftOutIds.has(approval.approvalId) : false
            }
            ruleDraftWorkspace={props.ruleDraftWorkspace}
            canDraftRule={props.canDraftRule === true}
            canOpenJudge={props.canOpenJudge !== false}
            onOpenSettings={props.onOpenSettings}
          />
        ))}
      </div>
    </div>
  );
}

interface ApprovalRowProps {
  readonly approval: ChatApprovalState;
  readonly canAct: boolean;
  readonly onDecision: (approvalId: string, approved: boolean) => void;
  readonly navigationHighlighted: boolean;
  readonly highlightGeneration: number;
  /** The card's header already shows this row's judge stage. */
  readonly stageInHeader: boolean;
  /** "Approve all" is showing and skips this row (`cautious`). */
  readonly leftOutOfApproveAll: boolean;
  readonly ruleDraftWorkspace: AutoModeRuleDraftWorkspace;
  readonly canDraftRule: boolean;
  readonly canOpenJudge: boolean;
  readonly onOpenSettings: (opts: TabHostSettingsOpts) => void;
}

function approvalContext(
  props: ApprovalRowProps,
  derivedSummary: string | null,
  browser: BrowserApproval | null,
) {
  const { approval } = props;
  const displayFacts = browser?.facts ?? approval.displayFacts;
  const facts =
    displayFacts !== undefined && displayFacts.length > 0 ? (
      <ApprovalDisplayFacts facts={displayFacts} />
    ) : null;
  const judge =
    approval.reason !== null ? (
      <JudgeReason
        reason={approval.reason}
        hideDefaultRule={browser?.hideDefaultRule === true}
        ruleDraftAction={autoModeRuleDraftAction({
          inputSummary: derivedSummary,
          toolName: approval.toolName,
        })}
        ruleDraftWorkspace={props.ruleDraftWorkspace}
        canDraftRule={props.canDraftRule}
        canOpenJudge={props.canOpenJudge}
        onOpenSettings={props.onOpenSettings}
      />
    ) : null;
  return { facts, judge, defaultAction: browser ? "Allow" : "Approve" };
}

/**
 * The call as its card shows it. Codex's own question about a Traycer tool
 * reads like one the host asks (`askedPost`), so a command in it goes first:
 * the card shows what will run. `derivedSummary` is the action a rule draft
 * narrows to; what the card SHOWS is a display choice (`approvalCardText` drops
 * the cut summary when the headline is the whole command), so the two are kept
 * apart.
 */
function shownCall(approval: ChatApprovalState, input: ToolInputDetail | null) {
  const { toolName, description } = approval;
  const traycer = codexTraycerCommand(toolName, description, approval.input);
  if (traycer !== null) {
    return {
      toolName: traycer.toolName,
      derivedSummary: deriveToolInputSummary(traycer.toolName, {
        command: traycer.command,
      }),
      text: {
        inputSummary: traycer.command,
        headline: null,
        inputDetail: traycer.detail,
      },
      post: null,
    };
  }
  const derivedSummary = deriveToolInputSummary(toolName, approval.input);
  return {
    toolName,
    derivedSummary,
    text: approvalCardText(toolName, derivedSummary, description, input),
    post: askedPost(toolName, description),
  };
}

function ApprovalRow(props: ApprovalRowProps) {
  const { approval, canAct, onDecision } = props;
  const rowRef = useRef<HTMLDivElement | null>(null);
  useRestartHighlightPulse(
    props.navigationHighlighted,
    props.highlightGeneration,
    rowRef,
  );
  const input = deriveToolInputDetail(approval.toolName, approval.input);
  const call = shownCall(approval, input);
  const { post } = call;
  const connector = connectorApproval(approval);
  const reviewing = approval.reviewing;
  const askedIn = useRunningTurnMessage(approval.approvalId);
  // The stage line this row shows itself: none while the card's header is
  // already showing it, and none once the judge has handed the row over.
  const rowStage = props.stageInHeader ? null : reviewing;
  const browser = browserApproval(approval);
  const { facts, judge, defaultAction } = approvalContext(
    props,
    call.derivedSummary,
    browser,
  );
  const ordinary =
    browser === null ? (
      regularCall()
    ) : (
      <BrowserApprovalBody browser={browser} detail={input} />
    );
  function regularCall() {
    return post === null ? (
      <ApprovalCallDetails toolName={call.toolName} text={call.text} />
    ) : (
      <>
        <p className="m-0 min-w-0 break-words text-foreground/85">
          {post.question}
        </p>
        <PostApprovalDetails post={post} input={input} />
      </>
    );
  }
  return (
    <div
      ref={rowRef}
      data-testid="approval-row"
      data-approval-id={approval.approvalId}
      data-navigation-highlighted={
        props.navigationHighlighted ? "true" : undefined
      }
      data-navigation-highlight-generation={
        props.navigationHighlighted
          ? String(props.highlightGeneration)
          : undefined
      }
      className={cn(
        "flex min-w-0 flex-col gap-1.5 rounded-sm py-2 first:pt-0 last:pb-0 transition-[background-color,box-shadow] duration-300",
        props.navigationHighlighted && PENDING_CARD_HIGHLIGHT_CLASSNAME,
      )}
    >
      {reviewing === null ? (
        <ApprovalWaitLine requestedAt={approval.requestedAt} />
      ) : null}
      {connector !== null ? (
        <ConnectorApprovalBody
          key={approval.approvalId}
          card={approval}
          call={connector}
        >
          {facts}
          {judge}
        </ConnectorApprovalBody>
      ) : (
        ordinary
      )}
      {connector === null ? facts : null}
      <RequestAsker messageId={askedIn} />
      {props.leftOutOfApproveAll ? (
        <p
          className="m-0 text-ui-xs text-muted-foreground"
          data-testid="approval-individual-marker"
        >
          {INDIVIDUAL_APPROVAL_MARKER}
        </p>
      ) : null}
      {connector === null ? judge : null}
      {rowStage !== null ? (
        // No buttons and no override while a judge is deciding (plan decision
        // 19). The state rides the subscribe frame only, and the host retires
        // the row with its own resolution frame on every exit that announced
        // one - the allow, a Stop during stage 2, a failed journal write and
        // the agents-only denial alike.
        <JudgeReviewingLine
          stage={rowStage}
          startedAt={approval.requestedAt}
          placement="row"
        />
      ) : null}
      {reviewing === null ? (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button
            type="button"
            size="sm"
            className={REQUEST_TARGET}
            variant="outline"
            disabled={!canAct}
            onClick={() => {
              onDecision(approval.approvalId, false);
            }}
          >
            <X className="size-3.5" aria-hidden />
            {connector === null ? "Deny" : denial(connector.action)}
          </Button>
          <Button
            type="button"
            size="sm"
            className={REQUEST_TARGET}
            variant="default"
            disabled={!canAct}
            onClick={() => {
              onDecision(approval.approvalId, true);
            }}
          >
            <Check className="size-3.5" aria-hidden />
            {connector?.action ?? defaultAction}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function BrowserApprovalBody(props: {
  readonly browser: BrowserApproval;
  readonly detail: ToolInputDetail | null;
}) {
  const { browser, detail } = props;
  return (
    <>
      <RequestAsk>{browser.question}</RequestAsk>
      {browser.title || browser.message ? (
        <div className="flex min-w-0 flex-col gap-1 border-l-2 border-border pl-3 whitespace-pre-wrap wrap-anywhere">
          {browser.bot ? (
            <span className="text-ui-xs text-muted-foreground">
              From the bot
            </span>
          ) : null}
          {browser.title ? (
            <p className="m-0" dir="auto">
              {browser.title}
            </p>
          ) : null}
          {browser.message ? (
            <p className="m-0" dir="auto">
              {browser.message}
            </p>
          ) : null}
        </div>
      ) : null}
      {detail ? <ApprovalInput detail={detail} /> : null}
    </>
  );
}

/**
 * The call an approval asks about: its name and one-line input, the
 * description under it, and the whole input behind a disclosure. `toolName`
 * is `null` where the card already shows the name as its title.
 */
export function ApprovalCallDetails(props: {
  readonly toolName: string | null;
  readonly text: ApprovalCardText;
}) {
  const { toolName } = props;
  const { inputSummary, headline, inputDetail } = props.text;
  return (
    <>
      {toolName === null && inputSummary === null ? null : (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 font-mono text-code-sm text-foreground/80">
          {/* An ACP harness names the call by its title, which can carry the
              whole command, so the name wraps like the summary beside it. */}
          {toolName === null ? null : (
            <span className="min-w-0 break-words">
              {bareToolName(toolName)}
            </span>
          )}
          {toolName !== null && inputSummary !== null ? (
            <span aria-hidden className="shrink-0 text-muted-foreground/40">
              ·
            </span>
          ) : null}
          {inputSummary !== null ? (
            // A permission card puts a whole multi-line command here.
            <span className="min-w-0 whitespace-pre-wrap break-words text-muted-foreground">
              {inputSummary}
            </span>
          ) : null}
        </div>
      )}
      {headline === null ? null : (
        // The headline can be the whole command in place of the cut summary,
        // so it wraps a long unbroken token and keeps the command's lines.
        <p className="m-0 min-w-0 whitespace-pre-wrap break-words text-foreground/85">
          {headline}
        </p>
      )}
      {inputDetail === null ? null : <ApprovalInput detail={inputDetail} />}
    </>
  );
}

/** What a post would send, whole, under its question. */
export function PostApprovalDetails(props: {
  readonly post: AskedPost;
  readonly input: ToolInputDetail | null;
}) {
  const { post, input } = props;
  return (
    <>
      {post.sends === null ? null : <RequestCommand command={post.sends} />}
      {input === null ? null : <ApprovalInput detail={input} />}
    </>
  );
}

/**
 * What the provider said about the ask beside the request itself - its own
 * reason for asking, the path it blocked on, where an MCP server came from,
 * that a rule forced the prompt (`chat.subscribe@1.20`).
 *
 * Its own list rather than more `input` keys, and that is why it shows on a
 * Bash or grep card at all: the input panel renders those tools as a single
 * `$ …` command line and never lists their fields. Producer text, rendered as
 * plain text; the producer bounds its length.
 *
 * The file-edit card renders the same list for its one rule line.
 */
export function ApprovalDisplayFacts(props: {
  readonly facts: NonNullable<ChatApprovalState["displayFacts"]>;
}) {
  return (
    <dl
      className="m-0 flex min-w-0 flex-col gap-0.5 text-ui-xs"
      data-testid="approval-display-facts"
    >
      {props.facts.map((fact) => (
        <div
          key={`${fact.label}|${fact.value}`}
          className="flex min-w-0 gap-2"
          data-testid="approval-display-fact"
        >
          <dt className="shrink-0 text-muted-foreground">{fact.label}</dt>
          <dd className="m-0 min-w-0 break-words text-foreground/85">
            {fact.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * The whole input behind a disclosure, in the same panel a tool row and a
 * resolved approval open: collapsed, since the card sits above the composer
 * and a long script would push it down.
 */
function ApprovalInput(props: { readonly detail: ToolInputDetail }) {
  return (
    <Collapsible data-find-skip="" className="min-w-0">
      <CollapsibleTrigger
        variant="quiet"
        className="group/approval-input flex w-fit items-center text-ui-xs"
        data-testid="approval-input-toggle"
      >
        <ChevronRight
          className="size-3 shrink-0 transition-transform group-data-[state=open]/approval-input:rotate-90"
          aria-hidden
        />
        {props.detail.kind === "command" ? "Full command" : "Full input"}
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-1">
        <ToolInputPanel detail={props.detail} />
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * How long this card has been waiting on a human, once that is long enough to
 * be worth saying.
 *
 * A card waits for a person whether or not anyone has the chat open, including
 * in a chat another agent created. That is the right answer and is not free -
 * the turn is now blocked on somebody who is not there. This is what tells
 * them so when they get back.
 *
 * Its own leaf so the shared 60s clock repaints this line rather than the row
 * around it.
 */
function ApprovalWaitLine(props: { readonly requestedAt: number }) {
  const nowMs = useSampledNow();
  const waited = approvalWaitLine({
    requestedAt: props.requestedAt,
    nowMs,
  });
  if (waited === null) return null;
  return (
    <p
      className="m-0 text-ui-xs text-muted-foreground"
      data-testid="approval-wait-line"
    >
      {waited}. {APPROVAL_PAUSED_LINE}
    </p>
  );
}

/**
 * The judging row's stage label and its disclosure ladder.
 *
 * Its own leaf for the same reason as the wait line, and for one more: the
 * per-second tick lives only while a judge is actually running, because this
 * component is mounted only then.
 *
 * **What is inside a live region here is a deliberate, narrow choice.**
 * `role="status"` is implicitly `aria-atomic`, so a status region re-announces
 * its WHOLE subtree on every change to any part of it - and from 15 s up this
 * row changes once a second, forever. A region wrapping the column would
 * therefore read the stage label and the cap sentence aloud on every tick,
 * which is the one thing a waiting user does not need repeated.
 *
 * So the regions are the two things worth announcing exactly when they change:
 * the stage label (the judge moved from `checking` to the next stage) and the
 * cap notice (it appeared). The elapsed counter is left OUT of both - out of
 * the live tree, not out of the a11y tree, so a screen-reader user can still
 * navigate to it and read the seconds on demand. The spinner is outside too:
 * it is `aria-hidden`, but it also rewrites its own text every 80 ms, and a
 * live region has no reason to sit on top of that.
 */
function JudgeReviewingLine(props: {
  readonly stage: NonNullable<ChatApprovalState["reviewing"]>;
  readonly startedAt: number;
  /**
   * `header` is the quiet card's own header: the Auto mode shield leads it.
   * `row` is a row still with the judge on a card that is otherwise asking.
   */
  readonly placement: "header" | "row";
}) {
  const elapsedSeconds = useElapsedSeconds(props.startedAt, 0, null);
  const disclosure = judgeWaitDisclosure(elapsedSeconds);
  return (
    <div
      className="flex min-w-0 flex-col gap-1"
      data-testid="approval-reviewing"
      data-placement={props.placement}
    >
      <div className="flex items-center gap-2 text-ui-xs text-muted-foreground">
        {props.placement === "header" ? (
          <ShieldCheck
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden
            data-testid="approval-reviewing-shield"
          />
        ) : null}
        <span role="status" data-testid="approval-reviewing-stage">
          {JUDGE_REVIEWING_LABEL[props.stage]}
        </span>
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
          tone="muted"
        />
        {disclosure.elapsedLabel !== null ? (
          <>
            <span aria-hidden className="text-muted-foreground/40">
              ·
            </span>
            <span data-testid="approval-reviewing-elapsed">
              {disclosure.elapsedLabel}
            </span>
          </>
        ) : null}
      </div>
      {disclosure.capNotice !== null ? (
        <p
          className="m-0 text-ui-xs text-muted-foreground"
          data-testid="approval-reviewing-cap"
          role="status"
        >
          {disclosure.capNotice}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The judge's verdict on a call it escalated: the rule it matched as a chip,
 * its own reasoning underneath, and one line saying why that sent it to a
 * person.
 *
 * A card that said only "approve this?" after a judge already refused it is
 * strictly worse than one that never ran a judge, because the user cannot tell
 * why they are being asked - so this renders wherever the reason is present,
 * including on a row that is no longer reviewing.
 *
 * The rule is shown in sentence case; the wire keeps the host's exact name.
 * The line under the reason is keyed by the `tier` the host sends, never by a
 * client copy of the rule lists, so a rule that changes tier on a newer host
 * reads correctly here. An older host sends no tier and gets no line.
 *
 * When the reason is an UNAVAILABILITY string rather than the judge's prose,
 * the card shows a human sentence in its place: the person decides on what
 * happened, not on the host's constant. Which sentence is the string's own failure
 * family (`judgeUnavailableHumanLine`): a judge that ran and could not decide
 * leaves its reasoning right above this line, so the "couldn't run" sentence
 * would contradict the paragraph the user is reading.
 */
export function JudgeReason(props: {
  readonly reason: ChatApprovalReason;
  readonly hideDefaultRule?: boolean;
  /**
   * What a drafted "allow" rule is narrowed to, or `null` when the approval
   * names no action at all - and then no rule is offered, since one naming
   * only the category would allow everything in it.
   */
  readonly ruleDraftAction: string | null;
  readonly ruleDraftWorkspace: AutoModeRuleDraftWorkspace;
  readonly canDraftRule: boolean;
  readonly canOpenJudge: boolean;
  readonly onOpenSettings: (opts: TabHostSettingsOpts) => void;
}) {
  const { reason, onOpenSettings, ruleDraftAction } = props;
  const unavailable = isJudgeUnavailableReason(reason.text);
  const ruleName = autoModeRuleDisplayName(reason.rule);
  const tierLine = autoJudgeTierLine(reason.tier);
  const showRule = ruleName.length > 0 && !props.hideDefaultRule;
  if (!showRule && !tierLine && !hasJudgeReason(reason.text)) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {showRule ? (
        <span className="inline-flex w-fit max-w-full items-center rounded-full border border-border/60 bg-foreground/5 px-2 py-0.5 text-ui-xs text-foreground/85">
          <span className="min-w-0 truncate">{ruleName}</span>
        </span>
      ) : null}
      {/* A judge that did not decide is said in plain words, never by the
          host's `auto: …` string. */}
      {unavailable ? (
        <JudgeUnavailableLine
          text={reason.text}
          canOpenJudge={props.canOpenJudge}
          onOpenSettings={onOpenSettings}
        />
      ) : null}
      {!unavailable && hasJudgeReason(reason.text) ? (
        <p className="m-0 whitespace-pre-wrap text-ui-xs text-muted-foreground">
          {reason.text}
        </p>
      ) : null}
      {tierLine !== null ? (
        <p
          className="m-0 text-ui-xs text-muted-foreground"
          data-testid="approval-judge-tier-line"
        >
          {tierLine}
          {reason.tier === "soft" &&
          ruleDraftAction !== null &&
          props.canDraftRule ? (
            <>
              {" "}
              <Button
                type="button"
                variant="link"
                size="inline-xs"
                data-testid="approval-allow-from-now-on"
                onClick={() => {
                  onOpenSettings(
                    allowRuleDraftSettings({
                      ruleName,
                      action: ruleDraftAction,
                      workspace: props.ruleDraftWorkspace,
                    }),
                  );
                }}
              >
                {AUTO_JUDGE_ALLOW_FROM_NOW_ON_LABEL}
              </Button>
            </>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The human sentence for a machine string, with the Judge tab link when a
 * setting is what fixes it.
 */
export function JudgeUnavailableLine(props: {
  readonly text: string;
  readonly canOpenJudge: boolean;
  readonly onOpenSettings: (opts: TabHostSettingsOpts) => void;
}) {
  const line = judgeUnavailableHumanLine(props.text);
  return (
    <p
      className="m-0 text-ui-xs text-muted-foreground"
      data-testid="approval-judge-unavailable-line"
    >
      {line.sentence}
      {line.fixInJudgeSettings ? (
        <>
          {" "}
          <Button
            type="button"
            variant="link"
            size="inline-xs"
            data-testid="approval-fix-in-judge-settings"
            onClick={() => {
              props.onOpenSettings({
                section: "permissions",
                tab: props.canOpenJudge ? "judge" : null,
                draft: null,
                resetToGeneral: false,
              });
            }}
          >
            {props.canOpenJudge
              ? JUDGE_FIX_IN_SETTINGS_LABEL
              : "Open Permissions"}
          </Button>
          .
        </>
      ) : null}
    </p>
  );
}
