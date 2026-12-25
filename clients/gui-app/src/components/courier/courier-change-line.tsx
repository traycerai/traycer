import type { ReactNode } from "react";
import { ArrowUpRight, Plug } from "lucide-react";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import type { ConnectorLine } from "@traycer/protocol/persistence/epic/outside-conversation";
import { ConnectorMarkImage } from "@/components/settings/environment/connector-mark";
import { BOT_CONNECTION_COPY } from "@/components/task-bots/bot-connections-copy";
import { Button } from "@/components/ui/button";
import { useOpenLink } from "@/lib/links/open-link";
import { cn } from "@/lib/utils";

type ConnectorChangedLine = Extract<ConnectorLine, { kind: "changed" }>;

/**
 * A change the bot made in a service without asking, since it may: one quiet
 * activity row, as its documents and "Messaged" rows are, in the server's
 * words beside the service's mark. The row is itself a button, behind its
 * words, opening what was changed; its arrow says so, on hover and focus as
 * every activity row's caret does, and always on touch. A PagerDuty note's row
 * says it in words instead, and wraps rather than cut them on a phone. A change
 * that asked first draws its line in the question's card instead.
 */
export function CourierChangeLine(props: {
  readonly change: ConnectorChangedLine;
  readonly findUnitId: string;
}): ReactNode {
  const { line, outcome, provider, url } = props.change;
  const openLink = useOpenLink();
  const opens =
    url !== null && provider === "pagerduty"
      ? BOT_CONNECTION_COPY.openIn(connectorProviderLabel(provider))
      : null;
  return (
    <div
      data-courier-change-line={outcome}
      className="relative flex w-full justify-start py-0.5"
    >
      <div className="group/change relative flex max-w-full min-w-0">
        {url === null ? null : (
          <Button
            type="button"
            variant="muted"
            size="activity-row"
            aria-label={opens === null ? `${line}, open` : `${line} · ${opens}`}
            onClick={(event) => void openLink(url, "markdown", event)}
            className="absolute inset-0"
          />
        )}
        <p
          className={cn(
            "m-0 flex max-w-full min-w-0 items-center gap-x-1.5 px-1 py-1 text-left text-ui-sm text-muted-foreground",
            url !== null && "pointer-events-none",
          )}
        >
          <ConnectorMarkImage
            id={provider}
            className="size-3.5 shrink-0"
            fallback={<Plug className="size-3.5 shrink-0" aria-hidden />}
          />
          <span className={cn("min-w-0", opens === null && "truncate")}>
            <span
              data-chat-find-unit={props.findUnitId}
              className={cn(outcome === "failed" && "text-destructive")}
            >
              {line}
            </span>
            {opens === null ? null : (
              <>
                {" · "}
                <span className="text-foreground group-hover/change:underline">
                  {opens}
                </span>
              </>
            )}
          </span>
          {url === null || opens !== null ? null : (
            <ArrowUpRight
              className="size-3.5 shrink-0 -translate-x-1 opacity-0 transition-[opacity,transform] group-hover/change:translate-x-0 group-hover/change:opacity-100 group-has-focus-visible/change:translate-x-0 group-has-focus-visible/change:opacity-100 pointer-coarse:translate-x-0 pointer-coarse:opacity-100"
              aria-hidden
            />
          )}
        </p>
      </div>
    </div>
  );
}
