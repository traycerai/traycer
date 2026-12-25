import type { ReactNode } from "react";
import type { RenderProposalRequest } from "./request-shell";
import { Zap } from "lucide-react";
import type {
  DeferredTriggerProposalStamp,
  TriggerProposalStamp,
} from "@traycer/protocol/persistence/epic/connector-proposal";
import { ConnectorMark } from "@/components/settings/environment/connector-mark";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  isEventFound,
  proposalFindUnitId,
  triggerProposalText,
} from "./proposal-card-text";
import { REQUEST_END_TARGET } from "./request-look";
import { resumesTrigger } from "./trigger-proposal-policy";

function renderTriggerStatus(status: string | null, name: string) {
  if (status === null) return null;
  return (
    <span
      role="status"
      className="mr-auto text-ui-xs text-muted-foreground wrap-anywhere"
    >
      {status === "Disconnected"
        ? `${name} is disconnected. Reconnect it in Connectors.`
        : status}
    </span>
  );
}

function proposalState(
  proposal: TriggerProposalStamp | DeferredTriggerProposalStamp,
  actions: ReactNode,
) {
  return "state" in proposal
    ? {
        dismissed: proposal.state === "dismissed",
        readOnly: proposal.state === "waiting" || actions === null,
      }
    : { dismissed: proposal.dismissed, readOnly: actions === null };
}

/**
 * What the bot proposes: a new trigger's event and filters as chips, one to
 * turn on again as its row in the bot's trigger list reads.
 */
function TriggerDetails(props: {
  readonly proposal: TriggerProposalStamp | DeferredTriggerProposalStamp;
  readonly eventLabel: string;
  readonly disconnected: boolean;
  readonly retry: ReactNode;
}): ReactNode {
  const { proposal, eventLabel, disconnected } = props;
  const { filters, name, scope } = triggerProposalText(proposal);
  const resumes = resumesTrigger(proposal);
  const eventSkipped = isEventFound(proposal) ? undefined : "";
  return (
    <>
      <div className="flex min-w-0 items-center gap-2.5">
        <ConnectorMark name={name} catalogueId={proposal.catalogueId} />
        <div className="min-w-0 flex-1 wrap-anywhere">
          <div className="font-medium">{name}</div>
          <div className="text-ui-xs text-muted-foreground">
            {scope}
            {resumes ? (
              <span data-find-skip={eventSkipped}> · {eventLabel}</span>
            ) : null}
          </div>
          {resumes
            ? filters.map((filter) => (
                <div key={filter} className="text-ui-xs text-muted-foreground">
                  {filter}
                </div>
              ))
            : null}
        </div>
        {disconnected ? (
          <span data-find-skip="" className="text-ui-xs text-muted-foreground">
            Not connected
          </span>
        ) : null}
        {props.retry === null ? null : (
          <div data-find-skip="" className="shrink-0">
            {props.retry}
          </div>
        )}
      </div>
      {resumes ? null : (
        <div className="flex flex-wrap gap-2 text-ui-xs wrap-anywhere">
          <span
            data-find-skip={eventSkipped}
            className="rounded bg-foreground/6 px-2 py-1"
          >
            {eventLabel}
          </span>
          {filters.map((filter) => (
            <span
              key={filter}
              className="min-w-0 rounded bg-foreground/6 px-2 py-1"
            >
              {filter}
            </span>
          ))}
        </div>
      )}
    </>
  );
}

export function TriggerProposalCard(props: {
  readonly blockId: string;
  readonly verdict?: string | null;
  readonly renderRequest?: RenderProposalRequest | undefined;
  readonly proposal: TriggerProposalStamp | DeferredTriggerProposalStamp;
  readonly eventLabel: string;
  readonly disconnected: boolean;
  readonly status: string | null;
  /**
   * Reads again what could not be read. It stands beside the service, where
   * no answer comes once the read is in: a second press on it finds none.
   */
  readonly retry?: ReactNode;
  readonly actions: ReactNode;
}) {
  const { proposal, eventLabel, disconnected, status, actions } = props;
  const { dismissed, readOnly } = proposalState(proposal, actions);
  if (dismissed && props.renderRequest === undefined) return null;
  const { filters, name, scope } = triggerProposalText(proposal);
  const resumes = resumesTrigger(proposal);
  const details = (
    <div
      data-chat-find-unit={proposalFindUnitId(props.blockId)}
      className={cn(
        "flex min-w-0 flex-col",
        props.renderRequest === undefined ? "gap-3.5" : "gap-2",
      )}
    >
      <TriggerDetails
        proposal={proposal}
        eventLabel={eventLabel}
        disconnected={disconnected}
        retry={props.retry ?? null}
      />
    </div>
  );
  const statusLine = renderTriggerStatus(status, name);
  if (props.renderRequest !== undefined) {
    const verdict = dismissed ? "Dismissed" : (props.verdict ?? null);
    return props.renderRequest({
      kind: resumes ? "Resume trigger" : "Trigger",
      readOnly,
      subject: [name, scope, eventLabel, ...filters].join(" · "),
      verdict,
      verdictNotice: verdict === "Disconnected" ? statusLine : null,
      body: (
        <div data-testid="trigger-proposal" className="min-w-0">
          {details}
        </div>
      ),
      footer:
        verdict === null && statusLine !== null ? (
          <>
            {statusLine}
            {actions}
          </>
        ) : (
          actions
        ),
    });
  }
  return (
    <div
      role="group"
      aria-label="Proposed trigger"
      data-testid="trigger-proposal"
      data-mobile-shell-touch-scope=""
      className="flex w-full min-w-0 flex-col gap-3.5 rounded-lg border border-input bg-foreground/3 p-4 text-ui-sm"
    >
      <div
        data-find-skip=""
        className="flex items-center gap-1.5 text-ui-xs font-semibold tracking-wide text-muted-foreground uppercase"
      >
        <Zap aria-hidden className="size-3.5" />{" "}
        {resumes ? "Resume trigger" : "Add trigger"}
      </div>
      {details}
      {status !== null || actions !== null ? (
        <div
          data-find-skip=""
          className="flex min-w-0 flex-wrap items-center justify-end gap-2"
        >
          {statusLine}
          {actions}
        </div>
      ) : null}
    </div>
  );
}

export function DeclineProposal(props: {
  readonly focused: boolean;
  readonly canPress: boolean;
  readonly decline: () => void;
}) {
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      className={props.focused ? REQUEST_END_TARGET : undefined}
      disabled={!props.canPress}
      onClick={props.decline}
    >
      Not now
    </Button>
  );
}
