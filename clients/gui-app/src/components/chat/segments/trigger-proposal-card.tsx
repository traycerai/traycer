import type { ReactNode } from "react";
import type { RenderProposalRequest } from "./request-shell";
import { Zap } from "lucide-react";
import { connectorCatalogueName } from "@traycer/protocol/environment/connector-catalogue";
import type {
  DeferredTriggerProposalStamp,
  TriggerProposalStamp,
} from "@traycer/protocol/persistence/epic/connector-proposal";
import { ConnectorMark } from "@/components/settings/environment/connector-mark";
import { Button } from "@/components/ui/button";
import { REQUEST_END_TARGET } from "./request-look";

function filterName(key: string): string {
  const words = key === "levels" ? "level" : key.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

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

function proposalDetails(
  proposal: TriggerProposalStamp | DeferredTriggerProposalStamp,
  actions: ReactNode,
) {
  return "state" in proposal
    ? {
        dismissed: proposal.state === "dismissed",
        scope: proposal.scopeKey,
        readOnly: proposal.state === "waiting" || actions === null,
      }
    : {
        dismissed: proposal.dismissed,
        scope: proposal.scopeLabel,
        readOnly: actions === null,
      };
}

export function TriggerProposalCard(props: {
  readonly verdict?: string | null;
  readonly renderRequest?: RenderProposalRequest | undefined;
  readonly proposal: TriggerProposalStamp | DeferredTriggerProposalStamp;
  readonly eventLabel: string;
  readonly disconnected: boolean;
  readonly status: string | null;
  readonly actions: ReactNode;
}) {
  const { proposal, eventLabel, disconnected, status, actions } = props;
  const { dismissed, scope, readOnly } = proposalDetails(proposal, actions);
  if (dismissed && props.renderRequest === undefined) return null;
  const name =
    connectorCatalogueName(proposal.catalogueId) ?? proposal.catalogueId;
  const details = (
    <>
      <div className="flex min-w-0 items-center gap-2.5">
        <ConnectorMark name={name} catalogueId={proposal.catalogueId} />
        <div className="min-w-0 flex-1 wrap-anywhere">
          <div className="font-medium">{name}</div>
          <div className="text-ui-xs text-muted-foreground">{scope}</div>
        </div>
        {disconnected ? (
          <span className="text-ui-xs text-muted-foreground">
            Not connected
          </span>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-2 text-ui-xs wrap-anywhere">
        <span className="rounded bg-foreground/6 px-2 py-1">{eventLabel}</span>
        {Object.entries(proposal.filters).map(([key, value]) => (
          <span key={key} className="min-w-0 rounded bg-foreground/6 px-2 py-1">
            {filterName(key)} ·{" "}
            {Array.isArray(value) ? value.join(", ") : String(value)}
          </span>
        ))}
      </div>
    </>
  );
  const statusLine = renderTriggerStatus(status, name);
  if (props.renderRequest !== undefined) {
    const verdict = dismissed ? "Dismissed" : (props.verdict ?? null);
    return props.renderRequest({
      kind: "Trigger",
      readOnly,
      subject: [name, scope, eventLabel].join(" · "),
      verdict,
      verdictNotice: verdict === "Disconnected" ? statusLine : null,
      body: (
        <div
          data-testid="trigger-proposal"
          className="flex min-w-0 flex-col gap-2"
        >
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
      data-find-skip=""
      data-mobile-shell-touch-scope=""
      className="flex w-full min-w-0 flex-col gap-3.5 rounded-lg border border-input bg-foreground/3 p-4 text-ui-sm"
    >
      <div className="flex items-center gap-1.5 text-ui-xs font-semibold tracking-wide text-muted-foreground uppercase">
        <Zap aria-hidden className="size-3.5" /> Add trigger
      </div>
      {details}
      {status !== null || actions !== null ? (
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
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
      {props.focused ? "Dismiss" : "Not now"}
    </Button>
  );
}
