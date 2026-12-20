import type { ReactNode } from "react";
import { Plug, X } from "lucide-react";
import { Button } from "@/components/ui/button";

const COPY = {
  connect: "Connect",
  connected: "Connected",
  dismiss: "Dismiss",
} as const;

export function ConnectorProposalCard(props: {
  readonly name: string;
  readonly returnControls: ReactNode;
  readonly waiting: boolean;
  readonly workspace: string | null | undefined;
  readonly connected: boolean;
  readonly dismissed: boolean;
  readonly showConnect: boolean;
  readonly connectDisabled: boolean;
  readonly dismissDisabled: boolean;
  readonly onConnect: () => void;
  readonly onDismiss: () => void;
}) {
  if (props.dismissed) return null;
  return (
    <div
      data-testid="connector-proposal"
      data-find-skip=""
      data-mobile-shell-touch-scope=""
      className="flex w-full min-w-0 flex-col overflow-hidden rounded-lg border border-input bg-card text-ui-sm"
    >
      <div className="flex min-w-0 items-center gap-2.5 px-3 py-2.5">
        <Plug
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
        />
        <span className="min-w-0 flex-1 truncate font-medium">
          {props.name}
        </span>
        {!props.waiting &&
          (props.connected ? (
            <span className="text-muted-foreground">
              {COPY.connected}
              {props.workspace ? ` · ${props.workspace}` : null}
            </span>
          ) : (
            <>
              {props.showConnect ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={props.connectDisabled}
                  onClick={() => {
                    if (props.connectDisabled) return;
                    props.onConnect();
                  }}
                >
                  {COPY.connect}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="muted"
                size="icon-sm"
                aria-label={COPY.dismiss}
                disabled={props.dismissDisabled}
                onClick={() => {
                  if (props.dismissDisabled) return;
                  props.onDismiss();
                }}
              >
                <X aria-hidden="true" />
              </Button>
            </>
          ))}
      </div>
      {props.returnControls ? (
        <div className="min-w-0 px-3 pb-2.5">{props.returnControls}</div>
      ) : null}
    </div>
  );
}
