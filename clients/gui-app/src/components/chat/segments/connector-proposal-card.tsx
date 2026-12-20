import type { ReactNode } from "react";
import { Plug, X } from "lucide-react";
import { REQUEST_END_TARGET, REQUEST_PRIMARY_TARGET } from "./request-look";
import type { RenderProposalRequest } from "./request-shell";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";

const COPY = {
  connect: "Connect",
  connected: "Connected",
  dismiss: "Dismiss",
} as const;

interface ConnectorProposalCardProps {
  readonly readOnly?: boolean;
  readonly renderRequest?: RenderProposalRequest | undefined;
  readonly name: string;
  readonly children?: ReactNode;
  readonly connected: boolean;
  readonly dismissed: boolean;
  readonly showConnect: boolean;
  readonly connectDisabled: boolean;
  readonly connectPending?: boolean;
  readonly dismissDisabled: boolean;
  readonly onConnect: () => void;
  readonly onDismiss: () => void;
}

export function ConnectorProposalCard(props: ConnectorProposalCardProps) {
  if (props.dismissed) return null;
  const actions =
    props.connected || props.readOnly ? null : <ConnectorActions {...props} />;
  if (props.renderRequest !== undefined) {
    return props.renderRequest({
      kind: "Connector",
      readOnly: props.readOnly === true,
      subject: props.name,
      verdict: props.connected ? "Connected" : null,
      body: (
        <>
          <span
            data-testid="connector-proposal"
            className="wrap-anywhere font-medium"
          >
            {props.name}
          </span>
          {props.children}
        </>
      ),
      footer: actions,
    });
  }
  return (
    <div
      data-testid="connector-proposal"
      data-find-skip=""
      data-mobile-shell-touch-scope=""
      className="flex w-full min-w-0 flex-col overflow-hidden rounded-lg border border-input bg-card text-ui-sm"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2.5 px-3 py-2.5">
        <Plug
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
        />
        <span className="min-w-0 flex-[1_1_6ch] truncate font-medium">
          {props.name}
        </span>
        {props.connected ? (
          <span className="text-muted-foreground">{COPY.connected}</span>
        ) : (
          actions
        )}
      </div>
      {props.children}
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
          disabled={props.connectDisabled || props.connectPending}
          onClick={props.onConnect}
        >
          {props.connectPending ? <MutedAgentSpinner /> : null}
          {COPY.connect}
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
