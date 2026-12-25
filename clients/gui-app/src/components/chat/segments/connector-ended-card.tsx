import type { ReactNode } from "react";
import { ConnectorMark } from "@/components/settings/environment/connector-mark";
import { Button } from "@/components/ui/button";
import { useSampledNow } from "@/lib/relative-time";
import {
  connectedAgainDetail,
  endedLines,
  type EndedConnection,
} from "./connector-ended";
import { SERVICE_CARD_TARGET } from "./service-card";

/**
 * Stands under a bot's word that it hears nothing of a service any more. It
 * follows the connection: once somebody connects the service again, it says so.
 */
export function ConnectorEndedCard(props: {
  readonly name: string;
  readonly catalogueId: string;
  readonly ended: EndedConnection;
  readonly connected: boolean;
  readonly account: string | null;
  /** Who connected it again, when that is somebody else than the reader. */
  readonly connectedBy: string | null;
  /** How connecting stands, with what can be done about it. */
  readonly standing: ReactNode;
  /** Null where the reader can't connect it, or `standing` has the buttons. */
  readonly onConnect: (() => void) | null;
  readonly connectDisabled: boolean;
}): ReactNode {
  const { name, ended, connected, onConnect } = props;
  const now = useSampledNow();
  const { title, detail } = connected
    ? {
        title: `${name} connected`,
        detail: connectedAgainDetail(props.account, props.connectedBy),
      }
    : endedLines(name, ended, now);
  return (
    <div
      role="group"
      aria-label={title}
      data-testid="connector-ended"
      // It changes with the connection, so Find doesn't count it.
      data-find-skip=""
      className="@container w-full max-w-140 min-w-0 rounded-lg border border-input p-3.5 text-ui-sm"
    >
      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3.5 gap-y-3">
          <ConnectorMark name={name} catalogueId={props.catalogueId} />
          <div
            role={connected ? "status" : undefined}
            className="flex min-w-0 flex-1 basis-45 flex-col gap-0.5"
          >
            <span className="font-medium wrap-anywhere">{title}</span>
            {detail === "" ? null : (
              <span className="text-ui-xs wrap-anywhere text-muted-foreground">
                {detail}
              </span>
            )}
          </div>
          {connected || onConnect === null ? null : (
            <div className="ml-auto flex justify-end @max-md:w-full">
              <Button
                type="button"
                size="sm"
                className={SERVICE_CARD_TARGET}
                disabled={props.connectDisabled}
                onClick={onConnect}
              >
                {ended.reason === "access_ended" ? "Reconnect" : "Connect"}
              </Button>
            </div>
          )}
        </div>
        {connected ? null : props.standing}
      </div>
    </div>
  );
}
