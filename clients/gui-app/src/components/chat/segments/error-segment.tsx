import type { ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { visibleErrorMessage } from "@/stores/chats/hidden-transcript-notices";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type { AgentFailure } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  failureWords,
  codexSignOutHistory,
  errorRowPresentation,
  isSandboxRefusal,
  turnRefusalCopyFor,
} from "@/components/chat/segments/error-row-words";
import { FallbackManualRungActions } from "@/components/chat/fallback/fallback-manual-rungs";
import {
  RoutingSettledCard,
  type RoutingSettledNotice,
} from "@/components/chat/fallback/routing-settled-card";
import {
  isSandboxFrozenRefusal,
  type SandboxRefusalCopy,
} from "@traycer/protocol/host/agent/gui/sandbox-refusal-copy";
import {
  buyerFrozenRefusalCopy,
  teamFrozenRefusalCopy,
  unknownPayerFrozenRefusalCopy,
  ownSandboxFrozenRefusalCopy,
} from "@/components/chat/segments/sandbox-refusal-copy";
import { useMaybeChatTranscript } from "@/components/chat/chat-transcript-context";
import { useBuyingOffer } from "@/hooks/buying/use-buying-offer";
import { useSandboxHostPayer } from "@/hooks/sandboxes/use-on-team-sandbox";
import { useTeamBillingAdmin } from "@/hooks/sandboxes/use-team-billing-admin";
import { ErrorReportAction } from "@/components/chat/segments/error-report-action";
import { FailureCard } from "@/components/chat/segments/failure-card";
import { FailureRemedies } from "@/components/chat/segments/failure-remedies";
import { FailureTime } from "@/components/chat/segments/failure-time";
import type { CourierFailure } from "@/components/courier/courier-failures";
import { withinOffer } from "@/lib/buying/purchase-sentences";
import { cn } from "@/lib/utils";

interface ErrorSegmentProps {
  message: string;
  code: string | null;
  recoverable: boolean;
  findUnitId: string | null;
  /** Harness that ran the turn, so a provider-scoped remedy can deep-link to
   *  the right provider. `null` on legacy rows with no turn metadata. */
  harnessId: GuiHarnessId | null;
  /**
   * The host's typed description of why the turn died, or `null` on a row from
   * before the payload existed (or one no turn produced).
   *
   * What it decides here is how the row presents, and which action leads on
   * the failed-turn card: Switch after a rate limit or billing stop, Retry
   * after anything else, a sign-out included.
   */
  failure: AgentFailure | null;
  /**
   * The host turn this row belongs to, or `null` where the row has no turn
   * identity. The manual-rung affordances render only on the row whose turn id
   * matches the one the host named, so a transcript holding three failed
   * attempts offers them once rather than three times.
   */
  turnId: string | null;
  /**
   * When the failure happened, in the Host's clock (the segment's
   * `hostTimestamp`), or `null` where the row has no Host time of its own.
   */
  hostTimestamp: number | null;
  /**
   * The Host turn this row belongs to, for a report filed from it - set on
   * every row of the turn, unlike {@link turnId}, which only the manual-rung
   * anchor gets. `null` where the row has no turn identity.
   */
  reportTurnId: string | null;
  /**
   * The settled routing notice this row absorbs, or `null` - set only on the
   * anchor error of a row the projection paired with a receipt-carrying notice
   * (`ChatMessage.routingSettledNoticeId`). The row then renders the settled
   * card instead of the plain failed-turn card.
   */
  settledNotice: RoutingSettledNotice | null;
  /** The absorbed notice's own find unit, painted by the settled card. */
  settledNoticeFindUnitId: string | null;
  /**
   * In a bot's conversation, the failed turns this row stands for, itself the
   * last of them; absent in the full transcript, where it stands for one.
   */
  failures?: ReadonlyArray<CourierFailure>;
}

/**
 * The row's first line: either the failure's own name, or the ERROR overline.
 *
 * `headline` non-null is the INTERRUPTED row and carries the reason in the same
 * words every other routing surface uses for it - "Rate limit reached" is what
 * the countdown card's chip says, what the per-error settings row is called,
 * and what the transcript notice says afterwards. Sentence case, in the warning
 * foreground, because nothing is broken.
 *
 * `null` keeps what the row always had. The uppercase overline and the raw code
 * chip belong to a turn that genuinely died, where the code is the most useful
 * thing on screen for whoever ends up reading the bug report. On the
 * interrupted row that same chip put `rate_limit` in red monospace as the
 * loudest element on a card about an account being out of quota - a raw reason
 * code in front of a user, which the routing vocabulary bans everywhere else.
 * The report-issue action still captures the code either way.
 */
function ErrorSegmentHeading({
  headline,
  harnessId,
  code,
}: {
  readonly headline: string | null;
  readonly harnessId: GuiHarnessId | null;
  readonly code: string | null;
}) {
  if (headline !== null) {
    return (
      <div className="flex items-center gap-2">
        <span className="font-medium text-warning-foreground">{headline}</span>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2">
      <span
        data-find-skip=""
        className="text-overline font-semibold uppercase text-destructive"
      >
        {harnessId === "codex" ? "Codex turn failed" : "Error"}
      </span>
      {code !== null && code.length > 0 ? (
        <span className="rounded border border-destructive/30 bg-destructive/10 px-1 font-mono text-code-xs text-destructive">
          {code}
        </span>
      ) : null}
    </div>
  );
}

// Static error row. Auth errors (`code: "auth"`) render here like any other
// error - the durable transcript row is what keeps a headless (A2A-triggered)
// auth failure visible after the composer's re-auth banner clears.
//
// Draws whatever error it is handed, the queue-pause notice included. Whether
// the transcript hands that notice over is the transcript's call
// (`hidden-transcript-notices.ts`): only the chat's session knows whether its
// host publishes the pause reason the notice would repeat.
export function ErrorSegment({
  code,
  findUnitId,
  message,
  recoverable,
  harnessId,
  failure,
  turnId,
  hostTimestamp,
  reportTurnId,
  settledNotice,
  settledNoticeFindUnitId,
  failures,
}: ErrorSegmentProps) {
  const offer = useBuyingOffer();
  const reportAction = (
    <ErrorReportAction
      error={{ code, message, recoverable, hostTimestamp }}
      turnId={reportTurnId}
      settledNotice={settledNotice}
      className="-mt-1 -mr-1 shrink-0"
    />
  );
  const actions =
    turnId === null ? null : <FallbackManualRungActions turnId={turnId} />;
  // Routing tried everything on this turn and settled: ONE card carrying the
  // routing account and this row's actions, where this error was. The notice
  // itself renders nothing beside it (`AssistantMessageBody`).
  if (settledNotice !== null && !standsForSeveral(failures)) {
    return (
      <RoutingSettledCard
        notice={settledNotice}
        noticeFindUnitId={settledNoticeFindUnitId}
        time={
          failures === undefined ? null : <FailureTime failures={failures} />
        }
        reportAction={reportAction}
        actions={actions}
      />
    );
  }
  // Which of the two rows this is. A provider refusing a turn is not a crash,
  // and rendering it as one - red rule, uppercase ERROR, the raw reason code in
  // a red monospace chip - made the commonest thing that happens to a working
  // setup look like something broke. See `agent-failure-presentation.ts` for
  // why this classification is its own question rather than routing eligibility
  // reused for colour.
  //
  // Refusals show the remedy directly. The report keeps the original code
  // and message even when a sandbox supplies different words for the row.
  const refusal = turnRefusalCopyFor(code, message);
  const row = {
    findUnitId,
    message: withinOffer(visibleErrorMessage(code, message), offer),
    harnessId,
    failure,
    code,
    actions,
    reportAction,
    failures,
  };
  if (refusal !== null && isSandboxFrozenRefusal(code, message)) {
    return <FrozenErrorSegmentRow {...row} copy={refusal} />;
  }
  return <ErrorSegmentRow {...row} refusal={refusal} />;
}

function standsForSeveral(
  failures: ReadonlyArray<CourierFailure> | undefined,
): boolean {
  return failures !== undefined && failures.length > 1;
}

interface ErrorSegmentRowProps {
  readonly findUnitId: string | null;
  readonly message: string;
  readonly harnessId: GuiHarnessId | null;
  readonly failure: AgentFailure | null;
  readonly code: string | null;
  readonly actions: ReactNode;
  readonly reportAction: ReactNode;
  readonly failures: ReadonlyArray<CourierFailure> | undefined;
}

/** Only this row reads who pays, so no other error row mounts that read. */
function FrozenErrorSegmentRow(
  props: ErrorSegmentRowProps & { readonly copy: SandboxRefusalCopy },
): ReactNode {
  const { copy: hostCopy, ...row } = props;
  const copy = buyerFrozenRefusalCopy(hostCopy, useBuyingOffer());
  const payer = useSandboxHostPayer(
    useMaybeChatTranscript()?.payerHostId ?? null,
  );
  // While who pays is unknown, no remedy is told as the reader's.
  if (payer === null) {
    return (
      <ErrorSegmentRow {...row} refusal={unknownPayerFrozenRefusalCopy(copy)} />
    );
  }
  if (payer.kind === "team" && payer.teamName.length > 0) {
    if (payer.paysForOwn) {
      return (
        <ErrorSegmentRow
          {...row}
          refusal={ownSandboxFrozenRefusalCopy(copy, payer.teamName)}
        />
      );
    }
    return (
      <TeamFrozenErrorSegmentRow
        {...row}
        copy={copy}
        teamId={payer.teamId}
        teamName={payer.teamName}
      />
    );
  }
  return <ErrorSegmentRow {...row} refusal={copy} />;
}

function TeamFrozenErrorSegmentRow(
  props: ErrorSegmentRowProps & {
    readonly copy: SandboxRefusalCopy;
    readonly teamId: string;
    readonly teamName: string;
  },
): ReactNode {
  const { copy, teamId, teamName, ...row } = props;
  const buysTeamCredits = useTeamBillingAdmin(teamId);
  return (
    <ErrorSegmentRow
      {...row}
      refusal={teamFrozenRefusalCopy(copy, teamName, buysTeamCredits)}
    />
  );
}

type ResolvedErrorRowProps = ErrorSegmentRowProps & {
  readonly refusal: SandboxRefusalCopy | null;
};

function ErrorSegmentRow(props: ResolvedErrorRowProps): ReactNode {
  const {
    findUnitId,
    message,
    harnessId,
    failure,
    code,
    actions,
    reportAction,
    failures,
    refusal,
  } = props;
  const offer = useBuyingOffer();
  const history = codexSignOutHistory(failure?.reason ?? null, message);
  if (history !== null && failures === undefined) {
    return (
      <div className="flex w-full items-start gap-2 text-ui-sm">
        <div className="min-w-0 flex-1">
          <span
            data-chat-find-unit={findUnitId ?? undefined}
            className="text-muted-foreground"
          >
            {history.detail}
          </span>
          {actions}
        </div>
        {reportAction}
      </div>
    );
  }
  if (failures !== undefined) {
    const words = failureWords(failures[failures.length - 1].error);
    return (
      <FailureCard
        failures={failures}
        refusal={refusal}
        message={refusal === null ? withinOffer(words.detail, offer) : message}
        title={refusal?.headline ?? words.title}
        reportAction={reportAction}
        remedies={<FailureRemedies code={code} harnessId={harnessId} />}
        actions={actions}
      />
    );
  }
  return <TranscriptErrorCard {...props} />;
}

function TranscriptErrorCard({
  findUnitId,
  message,
  harnessId,
  failure,
  code,
  actions,
  reportAction,
  refusal,
}: ResolvedErrorRowProps): ReactNode {
  const { presentation, headline } =
    refusal === null
      ? errorRowPresentation(failure?.reason ?? null, code, message)
      : {
          presentation: "interrupted" as const,
          headline: refusal.headline,
        };
  const interrupted = presentation === "interrupted";
  return (
    <div
      data-failure-presentation={presentation}
      data-sandbox-refusal={isSandboxRefusal(refusal) ? "true" : undefined}
      className={cn(
        "flex w-full flex-col gap-2 rounded-md border px-3 py-2 text-ui-sm",
        // The status recipe (AGENTS.md "Status colors"), one class per role.
        interrupted
          ? "border-warning/30 bg-warning/10"
          : "border-destructive/30 bg-destructive/5",
      )}
    >
      <div className="flex items-start gap-2">
        <AlertTriangle
          className={cn(
            "mt-0.5 size-3.5 shrink-0",
            interrupted ? "text-warning-foreground" : "text-destructive",
          )}
          aria-hidden
        />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div
            data-chat-find-unit={findUnitId ?? undefined}
            className="flex min-w-0 flex-col gap-1"
          >
            <ErrorSegmentHeading
              headline={interrupted ? headline : null}
              harnessId={harnessId}
              code={code}
            />
            <span className="whitespace-pre-wrap break-words text-foreground/90">
              {refusal === null ? message : refusal.description}
            </span>
            {refusal === null || refusal.hostDetail === null ? null : (
              <span
                data-testid="sandbox-refusal-host-detail"
                className="whitespace-pre-wrap break-words text-muted-foreground"
              >
                <span data-find-skip="">Last setup status: </span>
                {refusal.hostDetail}
              </span>
            )}
          </div>
          <FailureRemedies code={code} harnessId={harnessId} />
          {actions}
        </div>
        {reportAction}
      </div>
    </div>
  );
}
