import type { ReactNode } from "react";
import { Check, X } from "lucide-react";
import { CONNECTOR_LIST_COPY } from "@traycer/protocol/environment/connector-list";
import { proposalFindUnitId } from "./proposal-card-text";
import { REQUEST_END_TARGET } from "./request-look";
import type { Offer } from "./answer-offer";
import { OfferedButton } from "./offered-button";
import type { RenderProposalRequest } from "./request-shell";
import {
  SERVICE_CARD_TARGET,
  ServiceCardActions,
  ServiceCardFrame,
  ServiceCardHead,
} from "./service-card";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const COPY = {
  connect: "Connect",
  reconnect: "Reconnect",
  connected: "Connected",
  dismiss: "Not now",
} as const;

interface ConnectorProposalCardProps {
  readonly blockId: string;
  readonly catalogueId: string;
  readonly readOnly: boolean;
  readonly environmentLabel: string | undefined;
  readonly renderRequest: RenderProposalRequest | undefined;
  readonly name: string;
  /** How connecting stands, with what can be done about it. */
  readonly standing: ReactNode;
  /** `standing` has the card's buttons, in place of Connect and "Not now". */
  readonly waiting: boolean;
  readonly workspace: string | null | undefined;
  readonly connected: boolean;
  readonly dismissed: boolean;
  /** Whether there is something to connect, which its reads may still say. */
  readonly connectOffer: Offer;
  /** The person may answer the bot's request, so "Not now" is theirs too. */
  readonly showDismiss: boolean;
  /** Connect is for a service that is partly connected. */
  readonly reconnect: boolean;
  readonly connectDisabled: boolean;
  readonly dismissDisabled: boolean;
  readonly onConnect: () => void;
  readonly onDismiss: () => void;
}

function connectVerb(props: ConnectorProposalCardProps): string {
  return props.reconnect ? COPY.reconnect : COPY.connect;
}

function ConnectorCardTitle(props: ConnectorProposalCardProps): ReactNode {
  const name = (
    <span data-chat-find-unit={proposalFindUnitId(props.blockId)}>
      {props.name}
    </span>
  );
  return props.readOnly || !props.environmentLabel ? (
    name
  ) : (
    <>
      {connectVerb(props)} {name} to {props.environmentLabel}
    </>
  );
}

export function ConnectorProposalCard(
  props: ConnectorProposalCardProps,
): ReactNode {
  if (props.dismissed) return null;
  const { readOnly, connected } = props;
  const focused = props.renderRequest !== undefined;
  const content = (
    <>
      <ServiceCardHead name={props.name} catalogueId={props.catalogueId}>
        <span
          data-testid={focused ? "connector-proposal" : undefined}
          className="font-medium wrap-anywhere"
        >
          <ConnectorCardTitle {...props} />
        </span>
      </ServiceCardHead>
      {connected ? (
        <ServiceCardActions>
          <span
            role="status"
            className="flex min-w-0 items-center gap-2 wrap-anywhere text-success-foreground"
          >
            <Check className="size-3.5 shrink-0" aria-hidden />
            {CONNECTOR_LIST_COPY.connected(
              readOnly ? null : (props.workspace ?? null),
            )}
          </span>
        </ServiceCardActions>
      ) : null}
      {readOnly ? null : props.standing}
    </>
  );
  const actions =
    props.waiting || connected || readOnly ? null : (
      <ConnectorActions {...props} />
    );
  if (props.renderRequest !== undefined) {
    return props.renderRequest({
      kind: "Connector",
      readOnly,
      subject: props.name,
      verdict: connected ? COPY.connected : null,
      body: <div className="flex min-w-0 flex-col gap-3.5">{content}</div>,
      footer: actions,
    });
  }
  return (
    <div
      data-testid="connector-proposal"
      className="@container w-full min-w-0 text-ui-sm"
    >
      <ServiceCardFrame>
        {content}
        {actions}
      </ServiceCardFrame>
    </div>
  );
}

function ConnectorActions(props: ConnectorProposalCardProps): ReactNode {
  const { connectOffer, showDismiss } = props;
  if (!showDismiss && connectOffer !== "ready") return null;
  return (
    <ServiceCardActions>
      {showDismiss ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className={SERVICE_CARD_TARGET}
          disabled={props.dismissDisabled}
          onClick={props.onDismiss}
        >
          {COPY.dismiss}
        </Button>
      ) : null}
      {/* As wide for either verb: the read that picks one moves nothing. */}
      <OfferedButton
        offer={connectOffer}
        size="sm"
        className={cn(SERVICE_CARD_TARGET, "min-w-24")}
        disabled={props.connectDisabled}
        onClick={props.onConnect}
      >
        {connectVerb(props)}
      </OfferedButton>
    </ServiceCardActions>
  );
}

/** `focused`: the card is a request in the bot's conversation. */
export function ProposalDismissButton(props: {
  readonly focused: boolean;
  readonly disabled: boolean;
  readonly onDismiss: () => void;
}) {
  const { focused, disabled } = props;
  return (
    <Button
      type="button"
      variant={focused ? "ghost" : "muted"}
      className={focused ? REQUEST_END_TARGET : undefined}
      size={focused ? "sm" : "icon-sm"}
      aria-label={COPY.dismiss}
      disabled={disabled}
      onClick={() => {
        if (disabled) return;
        props.onDismiss();
      }}
    >
      {focused ? COPY.dismiss : <X aria-hidden="true" />}
    </Button>
  );
}
