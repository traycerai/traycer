import type { ReactNode } from "react";
import { Plug, X } from "lucide-react";
import { REQUEST_END_TARGET, REQUEST_PRIMARY_TARGET } from "./request-look";
import { proposalFindUnitId } from "./proposal-card-text";
import type { RenderProposalRequest } from "./request-shell";
import { Button } from "@/components/ui/button";

const COPY = {
  connect: "Connect",
  reconnect: "Reconnect",
  connected: "Connected",
  added: "Added",
  dismiss: "Dismiss",
} as const;

interface ConnectorProposalCardProps {
  readonly blockId: string;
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
  readonly returnControls: ReactNode;
  readonly waiting: boolean;
  readonly workspace: string | null | undefined;
  readonly connected: boolean;
  readonly dismissed: boolean;
  readonly showConnect: boolean;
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

function proposalTitle(
  props: ConnectorProposalCardProps,
  name: ReactNode,
): ReactNode {
  if (props.readOnly) return name;
  if (props.addedBot !== undefined)
    return (
      <>
        Add {props.addedBot} to {name}
      </>
    );
  if (!props.environmentLabel) return name;
  return (
    <>
      {connectVerb(props)} {name} to {props.environmentLabel}
    </>
  );
}

function connectorCardPresentation(props: ConnectorProposalCardProps) {
  const name = (
    <span data-chat-find-unit={proposalFindUnitId(props.blockId)}>
      {props.name}
    </span>
  );
  const title = proposalTitle(props, name);
  const workspace = !props.readOnly && props.connected ? props.workspace : null;
  const returnControls = props.readOnly ? null : props.returnControls;
  const showActions = !props.waiting && !props.connected && !props.readOnly;
  const done = props.place === undefined ? COPY.connected : COPY.added;
  return { title, workspace, returnControls, showActions, done };
}

export function ConnectorProposalCard(props: ConnectorProposalCardProps) {
  if (props.dismissed) return null;
  const { title, workspace, returnControls, showActions, done } =
    connectorCardPresentation(props);
  const actions = showActions ? <ConnectorActions {...props} /> : null;
  if (props.renderRequest !== undefined) {
    return props.renderRequest({
      kind: props.place?.service ?? "Connector",
      readOnly: props.readOnly,
      subject: props.name,
      verdict: props.connected ? done : null,
      body: (
        <>
          <span
            data-testid="connector-proposal"
            className="wrap-anywhere font-medium"
          >
            {title}
          </span>
          {workspace ? (
            <span className="text-muted-foreground">{workspace}</span>
          ) : null}
          {returnControls}
        </>
      ),
      footer: actions,
    });
  }
  return (
    <div
      data-testid="connector-proposal"
      data-mobile-shell-touch-scope=""
      className="flex w-full min-w-0 flex-col overflow-hidden rounded-lg border border-input bg-card text-ui-sm"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2.5 px-3 py-2.5">
        <Plug
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
        />
        <span className="min-w-0 flex-[1_1_6ch] truncate font-medium">
          {title}
        </span>
        {props.connected ? (
          <span className="text-muted-foreground">
            {done}
            {workspace ? ` · ${workspace}` : null}
          </span>
        ) : (
          actions
        )}
      </div>
      {returnControls ? (
        <div className="min-w-0 px-3 pb-2.5">{returnControls}</div>
      ) : null}
    </div>
  );
}

/** A bot's conversation keeps one line of a proposal the person dismissed. */
export function DismissedConnectorProposal(props: {
  readonly blockId: string;
  readonly kind: "Connector" | "Telegram";
  readonly name: string;
  readonly renderRequest: RenderProposalRequest | undefined;
}): ReactNode {
  if (props.renderRequest === undefined) return null;
  return props.renderRequest({
    kind: props.kind,
    readOnly: true,
    subject: props.name,
    verdict: "Dismissed",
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

function ConnectorActions(props: ConnectorProposalCardProps) {
  const focused = props.renderRequest !== undefined;
  return (
    <>
      {props.showConnect ? (
        <Button
          type="button"
          variant={focused ? "default" : "outline"}
          className={focused ? REQUEST_PRIMARY_TARGET : undefined}
          size="sm"
          disabled={props.connectDisabled}
          onClick={(event) => {
            if (props.connectDisabled) return;
            props.onConnect(event.currentTarget);
          }}
        >
          {connectVerb(props)}
        </Button>
      ) : null}
      <Button
        type="button"
        variant={focused ? "ghost" : "muted"}
        className={focused ? REQUEST_END_TARGET : undefined}
        size={focused ? "sm" : "icon-sm"}
        aria-label={COPY.dismiss}
        disabled={props.dismissDisabled}
        onClick={() => {
          if (props.dismissDisabled) return;
          props.onDismiss();
        }}
      >
        {focused ? COPY.dismiss : <X aria-hidden="true" />}
      </Button>
    </>
  );
}
