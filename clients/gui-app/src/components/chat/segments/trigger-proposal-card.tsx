import type { ReactNode } from "react";
import {
  ProposalRequestShell,
  type RenderProposalRequest,
} from "./request-shell";
import { Zap } from "lucide-react";
import type {
  DeferredTriggerProposalStamp,
  TriggerProposalStamp,
} from "@traycer/protocol/persistence/epic/connector-proposal";
import { ConnectorMark } from "@/components/settings/environment/connector-mark";
import { TriggerInstruction } from "@/components/task-bots/bot-triggers/trigger-instruction";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  proposalFindUnitId,
  triggerProposalText,
  type TriggerCardText,
} from "./proposal-card-text";
import {
  REQUEST_END_TARGET,
  REQUEST_INSET,
  REQUEST_TARGET,
} from "./request-look";
import { resumesTrigger } from "./trigger-proposal-policy";
import { TriggerRow } from "./trigger-row";
import { proposedRowWords, type ProposedRowWords } from "./trigger-row-words";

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

function NotConnected(): ReactNode {
  return (
    <span data-find-skip="" className="text-ui-xs text-muted-foreground">
      Not connected
    </span>
  );
}

/**
 * What the bot proposes: a new trigger's event and filters as chips, one to
 * turn on again as its row in the bot's trigger list reads.
 */
function TriggerDetails(props: {
  readonly proposal: TriggerProposalStamp | DeferredTriggerProposalStamp;
  readonly text: TriggerCardText;
  readonly disconnected: boolean;
  readonly retry: ReactNode;
}): ReactNode {
  const { proposal, text, disconnected } = props;
  const { chips, name, scope } = text;
  const [eventLabel, ...rest] = chips;
  const resumes = resumesTrigger(proposal);
  const eventSkipped = text.findEvent ? undefined : "";
  return (
    <>
      <div className="flex min-w-0 items-center gap-2.5 @max-[8rem]:flex-col @max-[8rem]:items-start @max-[8rem]:gap-1">
        <ConnectorMark name={name} catalogueId={proposal.catalogueId} />
        <div className="min-w-0 flex-1 wrap-anywhere @max-[8rem]:w-full">
          <div className="font-medium">{name}</div>
          <div className="text-ui-xs text-muted-foreground">
            {scope}
            {resumes ? (
              <span data-find-skip={eventSkipped}> · {eventLabel}</span>
            ) : null}
          </div>
          {resumes
            ? rest.map((chip, index) => (
                <div
                  key={`${String(index)}:${chip}`}
                  className="text-ui-xs text-muted-foreground"
                >
                  {chip}
                </div>
              ))
            : null}
        </div>
        {disconnected ? <NotConnected /> : null}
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
          {rest.map((chip, index) => (
            <span
              key={`${String(index)}:${chip}`}
              className="min-w-0 rounded bg-foreground/6 px-2 py-1"
            >
              {chip}
            </span>
          ))}
        </div>
      )}
      <TriggerInstruction text={text.instruction} removed={false} />
    </>
  );
}

function ProposedTrigger(props: {
  readonly proposal: TriggerProposalStamp | DeferredTriggerProposalStamp;
  readonly text: TriggerCardText;
  readonly disconnected: boolean;
  readonly retry: ReactNode;
  /** `null` for a service whose triggers read as an event with its filters. */
  readonly words: ProposedRowWords | null;
  readonly findUnitId: string;
  readonly focused: boolean;
}): ReactNode {
  const { proposal, text, disconnected, retry, words, findUnitId } = props;
  if (words === null)
    return (
      <div
        data-chat-find-unit={findUnitId}
        className={cn(
          "flex min-w-0 flex-col",
          props.focused ? "gap-2" : "gap-3.5",
        )}
      >
        <TriggerDetails
          proposal={proposal}
          text={text}
          disconnected={disconnected}
          retry={retry}
        />
      </div>
    );
  const { name } = text;
  return (
    <TriggerRow
      catalogueId={proposal.catalogueId}
      heading={resumesTrigger(proposal) ? `Resume ${name}` : name}
      name={name}
      words={words}
      replaces={words.replaces}
      findUnitId={findUnitId}
      paused={false}
      end={
        disconnected || retry !== null ? (
          <>
            {disconnected ? <NotConnected /> : null}
            {retry}
          </>
        ) : null
      }
    />
  );
}

/** The frame of a trigger's card in the Detailed view. */
export function TriggerFrame(props: {
  readonly label: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div
      role="group"
      aria-label={props.label}
      data-testid="trigger-proposal"
      data-mobile-shell-touch-scope=""
      className={`@container flex w-full min-w-0 flex-col gap-3.5 rounded-lg border border-input bg-foreground/3 py-4 text-ui-sm ${REQUEST_INSET}`}
    >
      {props.children}
    </div>
  );
}

export interface TriggerProposalCardProps {
  readonly blockId: string;
  readonly verdict?: string | null;
  readonly reopen?: ReactNode;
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
  /** The names and the number a read has for a service that reads as one row. */
  readonly words?: ProposedRowWords | null;
  readonly edited?: TriggerCardText | null;
}

export function TriggerProposalCard(props: TriggerProposalCardProps) {
  const { proposal, eventLabel, disconnected, status, actions } = props;
  const { dismissed, readOnly } = proposalState(proposal, actions);
  const text = triggerProposalText(proposal, eventLabel, props.edited);
  const { chips, name, scope } = text;
  const resumes = resumesTrigger(proposal);
  const words = props.words ?? proposedRowWords(proposal);
  const details = (
    <ProposedTrigger
      proposal={proposal}
      text={text}
      disconnected={disconnected}
      retry={props.retry ?? null}
      words={words}
      findUnitId={proposalFindUnitId(props.blockId)}
      focused={props.renderRequest !== undefined}
    />
  );
  const statusLine = renderTriggerStatus(status, name);
  if (props.renderRequest !== undefined || dismissed) {
    const verdict = dismissed ? "Dismissed" : (props.verdict ?? null);
    const render: RenderProposalRequest =
      props.renderRequest ??
      ((request) => (
        <ProposalRequestShell
          blockId={props.blockId}
          request={request}
          askedAt={null}
        />
      ));
    return render({
      link: props.reopen,
      kind: resumes ? "Resume trigger" : "Trigger",
      readOnly,
      subject: words
        ? `${name} · ${words.line}`
        : [name, scope, ...chips].join(" · "),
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
    <TriggerFrame label="Proposed trigger">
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
    </TriggerFrame>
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
      className={props.focused ? REQUEST_END_TARGET : REQUEST_TARGET}
      disabled={!props.canPress}
      onClick={props.decline}
    >
      Not now
    </Button>
  );
}
