import { CONNECTOR_ACTION, CONNECTOR_DISMISS } from "./request-look";
import type { ReactNode } from "react";
import { CheckCircle2 } from "lucide-react";
import { JIRA_APP_COPY } from "@traycer/protocol/environment/connector-jira-app";
import { CONNECTOR_LIST_COPY } from "@traycer/protocol/environment/connector-list";
import { proposalFindUnitId } from "./proposal-card-text";
import type { Offer } from "./answer-offer";
import { OfferedButton } from "./offered-button";
import {
  ProposalRequestShell,
  type RenderProposalRequest,
} from "./request-shell";
import { ServiceCardFrame, ConnectorIdentity } from "./service-card";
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
      <span className="sr-only">{connectVerb(props)} </span>
      {name}
      <span className="sr-only"> to </span>
      <span className="block text-ui-sm font-normal text-muted-foreground">
        {props.environmentLabel}
      </span>
    </>
  );
}

function connectedLine(props: ConnectorProposalCardProps): string {
  if (props.connectedBy) return `Connected by ${props.connectedBy}`;
  return CONNECTOR_LIST_COPY.connected(
    props.readOnly ? null : (props.workspace ?? null),
  );
}

function ConnectorHeading(props: ConnectorProposalCardProps): ReactNode {
  const { readOnly, connected } = props;
  const focused = props.renderRequest !== undefined;
  return (
    <ConnectorIdentity
      name={props.place?.service ?? props.name}
      catalogueId={props.catalogueId}
    >
      {props.place && !readOnly ? (
        <span className="block font-semibold">{props.place.service}</span>
      ) : null}
      <span
        data-testid={focused ? "connector-proposal" : undefined}
        className={cn(
          "wrap-anywhere",
          props.place ? "text-muted-foreground" : "text-ui font-semibold",
        )}
      >
        <ConnectorCardTitle {...props} />
      </span>
      {connected ? <ConnectorDone {...props} /> : null}
    </ConnectorIdentity>
  );
}

export function ConnectorProposalCard(
  props: ConnectorProposalCardProps,
): ReactNode {
  if (props.dismissed) return null;
  const { readOnly, connected } = props;
  const done = props.place === undefined ? COPY.connected : COPY.added;
  const content = <ConnectorHeading {...props} />;
  const setup = readOnly ? null : props.standing;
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
      body: content,
      setup,
      footer: actions,
    });
  }
  return (
    <div
      data-testid="connector-proposal"
      className="@container w-full min-w-0 text-ui-sm"
    >
      <ServiceCardFrame
        label="Proposed connector"
        needsAnswer={!readOnly && !connected}
        settled={connected}
        actions={actions}
        details={setup}
      >
        {content}
      </ServiceCardFrame>
    </div>
  );
}

/** Says that nothing is left to do, and which workspace it is. */
function ConnectorDone(props: ConnectorProposalCardProps): ReactNode {
  return (
    <span
      role="status"
      className="flex min-w-0 items-center gap-2 wrap-anywhere text-success-foreground"
    >
      <CheckCircle2 className="size-3.5 shrink-0" aria-hidden />
      {props.place === undefined ? connectedLine(props) : COPY.added}
    </span>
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
    <>
      {showDismiss ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className={
            connectOffer === "gone" ? CONNECTOR_ACTION : CONNECTOR_DISMISS
          }
          disabled={props.dismissDisabled}
          onClick={props.onDismiss}
        >
          {COPY.dismiss}
        </Button>
      ) : null}
      {/* As wide for either verb: the read that picks one moves nothing. */}
      <OfferedButton
        offer={connectOffer}
        size="chip"
        className={cn(CONNECTOR_ACTION, "min-w-24 @max-3xs:min-w-0")}
        disabled={props.connectDisabled}
        onClick={(event) => {
          props.onConnect(event.currentTarget);
        }}
      >
        {connectVerb(props)}
      </OfferedButton>
    </>
  );
}
