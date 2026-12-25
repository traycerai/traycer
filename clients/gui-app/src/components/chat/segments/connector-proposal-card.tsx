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
  dismiss: "Dismiss",
} as const;

interface ConnectorProposalCardProps {
  readonly blockId: string;
  readonly readOnly: boolean;
  readonly environmentLabel: string | undefined;
  readonly renderRequest: RenderProposalRequest | undefined;
  readonly name: string;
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
  readonly onConnect: () => void;
  readonly onDismiss: () => void;
}

function connectVerb(props: ConnectorProposalCardProps): string {
  return props.reconnect ? COPY.reconnect : COPY.connect;
}

function connectorCardPresentation(props: ConnectorProposalCardProps) {
  const name = (
    <span data-chat-find-unit={proposalFindUnitId(props.blockId)}>
      {props.name}
    </span>
  );
  const title =
    !props.readOnly && props.environmentLabel ? (
      <>
        {connectVerb(props)} {name} to {props.environmentLabel}
      </>
    ) : (
      name
    );
  const workspace = !props.readOnly && props.connected ? props.workspace : null;
  const returnControls = props.readOnly ? null : props.returnControls;
  const showActions = !props.waiting && !props.connected && !props.readOnly;
  return { title, workspace, returnControls, showActions };
}

export function ConnectorProposalCard(props: ConnectorProposalCardProps) {
  if (props.dismissed) return null;
  const { title, workspace, returnControls, showActions } =
    connectorCardPresentation(props);
  const actions = showActions ? <ConnectorActions {...props} /> : null;
  if (props.renderRequest !== undefined) {
    return props.renderRequest({
      kind: "Connector",
      readOnly: props.readOnly,
      subject: props.name,
      verdict: props.connected ? COPY.connected : null,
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
            {COPY.connected}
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
          onClick={() => {
            if (props.connectDisabled) return;
            props.onConnect();
          }}
        >
          {connectVerb(props)}
        </Button>
      ) : null}
      <ProposalDismissButton
        focused={focused}
        disabled={props.dismissDisabled}
        onDismiss={props.onDismiss}
      />
    </>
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
