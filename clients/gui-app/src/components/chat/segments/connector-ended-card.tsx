import type { ReactNode } from "react";
import { ConnectorMark } from "@/components/settings/environment/connector-mark";
import { Button } from "@/components/ui/button";
import { useSampledNow } from "@/lib/relative-time";
import { endedLines, type EndedConnection } from "./connector-ended";
import { SERVICE_CARD_TARGET } from "./service-card";

/**
 * Stands under a bot's word that it hears nothing of a service any more. It
 * follows the connection: once the service is back, it says so.
 */
export function ConnectorEndedCard(props: {
  readonly name: string;
  readonly catalogueId: string;
  readonly ended: EndedConnection;
  /** What it says once the service is back; null until then. */
  readonly over: { readonly title: string; readonly detail: string } | null;
  /** How the way back stands, with what can be done about it. */
  readonly standing: ReactNode;
  /** Null where the reader can't do it, or `standing` has the buttons. */
  readonly action: {
    readonly label: string;
    readonly disabled: boolean;
    readonly onPress: () => void;
  } | null;
}): ReactNode {
  const { name, over, action } = props;
  const now = useSampledNow();
  const { title, detail } = over ?? endedLines(name, props.ended, now);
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
            role={over === null ? undefined : "status"}
            className="flex min-w-0 flex-1 basis-45 flex-col gap-0.5"
          >
            <span className="font-medium wrap-anywhere">{title}</span>
            {detail === "" ? null : (
              <span className="text-ui-xs wrap-anywhere text-muted-foreground">
                {detail}
              </span>
            )}
          </div>
          {over !== null || action === null ? null : (
            <div className="ml-auto flex justify-end @max-md:w-full">
              <Button
                type="button"
                size="sm"
                className={SERVICE_CARD_TARGET}
                disabled={action.disabled}
                onClick={action.onPress}
              >
                {action.label}
              </Button>
            </div>
          )}
        </div>
        {over === null ? props.standing : null}
      </div>
    </div>
  );
}
