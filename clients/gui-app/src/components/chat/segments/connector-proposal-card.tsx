import type { ReactNode } from "react";
import { Check, X } from "lucide-react";
import { JIRA_APP_COPY } from "@traycer/protocol/environment/connector-jira-app";
import { CONNECTOR_LIST_COPY } from "@traycer/protocol/environment/connector-list";
import { proposalFindUnitId } from "./proposal-card-text";
import { REQUEST_END_TARGET } from "./request-look";
import type { Offer } from "./answer-offer";
import { OfferedButton } from "./offered-button";
import {
  ProposalRequestShell,
  type RenderProposalRequest,
} from "./request-shell";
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
  added: "Added",
  dismiss: "Not now",
} as const;

interface ConnectorProposalCardProps {
  readonly blockId: string;
  readonly catalogueId: string;
  readonly readOnly: boolean;
  readonly environmentLabel: string | undefined;
  readonly renderRequest: RenderProposalRequest | undefined;
  readonly name: string;
  /** The bot this adds to the service, where each bot has its own place there. */
  readonly addedBot: string | undefined;
  /**
   * `name` is one place in a service the bot is in already, and the press
   * leads the person to where they add it. The card is headed by the service.
   */
  readonly place:
    | { readonly service: "Telegram"; readonly press: ReactNode }
    | undefined;
  /** How connecting stands, with what can be done about it. */
  readonly standing: ReactNode;
  /** `standing` has the card's buttons, in place of Connect and "Not now". */
  readonly waiting: boolean;
  readonly workspace: string | null | undefined;
  /** Who connected it, when that is somebody else than the person reading. */
  readonly connectedBy?: string | null | undefined;
  /** The proposal is to connect it again, so that bots can add notes. */
  readonly forNotes?: boolean | undefined;
  /** Bots are in the service by themselves, so this connects its tools alone. */
  readonly toolsAlone?: boolean | undefined;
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
  readonly onConnect: (button: HTMLButtonElement) => void;
  readonly onDismiss: () => void;
}

function connectVerb(props: ConnectorProposalCardProps): ReactNode {
  if (props.place !== undefined) return props.place.press;
  if (props.addedBot !== undefined) return `Add to ${props.name}`;
  return props.reconnect ? COPY.reconnect : COPY.connect;
}

function ConnectorCardTitle(props: ConnectorProposalCardProps): ReactNode {
  const name = (
    <span data-chat-find-unit={proposalFindUnitId(props.blockId)}>
      {props.name}
    </span>
  );
  if (props.readOnly) return name;
  if (props.addedBot !== undefined)
    return (
      <>
        Add {props.addedBot} to {name}
      </>
    );
  if (!props.environmentLabel) return name;
  if (props.toolsAlone === true && !props.reconnect)
    return (
      <>
        {JIRA_APP_COPY.connectTools} for {name}
      </>
    );
  return props.forNotes === true ? (
    <>
      {COPY.connect} {name} again to add notes
    </>
  ) : (
    <>
      {connectVerb(props)} {name} to {props.environmentLabel}
    </>
  );
}

function connectedLine(props: ConnectorProposalCardProps): string {
  if (props.connectedBy) return `Connected by ${props.connectedBy}`;
  return CONNECTOR_LIST_COPY.connected(
    props.readOnly ? null : (props.workspace ?? null),
  );
}

export function ConnectorProposalCard(
  props: ConnectorProposalCardProps,
): ReactNode {
  if (props.dismissed) return null;
  const { readOnly, connected } = props;
  const focused = props.renderRequest !== undefined;
  const done = props.place === undefined ? COPY.connected : COPY.added;
  const content = (
    <>
      <ServiceCardHead
        name={props.place?.service ?? props.name}
        catalogueId={props.catalogueId}
      >
        <span
          data-testid={focused ? "connector-proposal" : undefined}
          className="font-medium wrap-anywhere"
        >
          <ConnectorCardTitle {...props} />
        </span>
      </ServiceCardHead>
      {connected ? <ConnectorDone {...props} /> : null}
      {readOnly ? null : props.standing}
    </>
  );
  const actions =
    props.waiting || connected || readOnly ? null : (
      <ConnectorActions {...props} />
    );
  if (props.renderRequest !== undefined) {
    return props.renderRequest({
      kind: props.place?.service ?? "Connector",
      readOnly,
      subject: props.name,
      verdict: connected ? done : null,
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

/** Says that nothing is left to do, and which workspace it is. */
function ConnectorDone(props: ConnectorProposalCardProps): ReactNode {
  return (
    <ServiceCardActions>
      <span
        role="status"
        className="flex min-w-0 items-center gap-2 wrap-anywhere text-success-foreground"
      >
        <Check className="size-3.5 shrink-0" aria-hidden />
        {props.place === undefined ? connectedLine(props) : COPY.added}
      </span>
    </ServiceCardActions>
  );
}

/** Keep the original request available in both transcript views. */
export function DismissedConnectorProposal(props: {
  readonly blockId: string;
  readonly kind: "Connector" | "Telegram";
  readonly reopen: ReactNode;
  /** Null for a service that isn't known here, which has no line. */
  readonly name: string | null;
  readonly renderRequest: RenderProposalRequest | undefined;
}): ReactNode {
  if (props.name === null) return null;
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
    kind: props.kind,
    readOnly: true,
    subject: props.name,
    verdict: "Dismissed",
    link: props.reopen,
    body: (
      <span
        data-testid="connector-proposal"
        data-chat-find-unit={proposalFindUnitId(props.blockId)}
      >
        {props.name}
      </span>
    ),
    footer: null,
  });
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
        onClick={(event) => {
          props.onConnect(event.currentTarget);
        }}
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
