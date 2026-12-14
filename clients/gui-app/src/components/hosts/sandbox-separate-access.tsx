import type { ReactNode } from "react";
import type { SandboxGrantsSummary } from "@traycer/protocol/host/sandbox-secrets";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useSandboxAccessRevoke } from "@/hooks/sandboxes/use-sandbox-access-mutations";
import {
  useSnowflakeSessionEnd,
  useSnowflakeSessionOpen,
  type SnowflakeSessionOpenOutcome,
} from "@/hooks/sandboxes/use-snowflake-session-mutations";
import { AZURE_INDEPENDENT_TERMS } from "@/lib/notifications/secrets-notification-detail";
import {
  SNOWFLAKE_SEPARATE_SESSION_HINT,
  SNOWFLAKE_SEPARATE_SESSION_TERMS,
  azureAccessViews,
  snowflakeConnectionViews,
  snowflakeRefusalLine,
  snowflakeSessionLine,
  type AzureAccessView,
  type SnowflakeConnectionView,
} from "@/lib/sandboxes/sandbox-separate-access-view";

function formatTime(epochMs: number): string {
  return new Date(epochMs).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * The sandbox card's access approved for this sandbox alone: each Azure
 * endpoint it reaches with the person's own key, with **Withdraw**, and each
 * Snowflake connection, with **Separate browser session** or, while one is
 * open, **End separate session**. Renders nothing when there is neither.
 */
export function SandboxSeparateAccess(props: {
  readonly environmentId: string | null;
  readonly hostId: string;
  readonly summary: SandboxGrantsSummary;
}): ReactNode {
  const azure = azureAccessViews(props.summary);
  const snowflake = snowflakeConnectionViews(props.summary);
  if (azure.length === 0 && snowflake.length === 0) return null;
  return (
    <div
      className="flex min-w-0 flex-col gap-2"
      data-testid="sandbox-card-separate-access"
    >
      {azure.length === 0 ? null : (
        <ul className="flex min-w-0 flex-col gap-1.5">
          {azure.map((view) => (
            <AzureAccessRow
              key={view.id}
              environmentId={props.environmentId}
              view={view}
            />
          ))}
        </ul>
      )}
      {snowflake.length === 0 ? null : (
        <div className="flex min-w-0 flex-col gap-1.5">
          <p data-testid="sandbox-card-snowflake-terms">
            {SNOWFLAKE_SEPARATE_SESSION_TERMS}
          </p>
          <ul className="flex min-w-0 flex-col gap-1.5">
            {snowflake.map((view) => (
              <SnowflakeConnectionRow
                key={view.route}
                environmentId={props.environmentId}
                hostId={props.hostId}
                view={view}
              />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function AzureAccessRow(props: {
  readonly environmentId: string | null;
  readonly view: AzureAccessView;
}): ReactNode {
  const revoke = useSandboxAccessRevoke(props.environmentId, props.view.id);
  return (
    <li
      className="flex min-w-0 flex-wrap items-center justify-between gap-2 break-words"
      data-testid="sandbox-card-azure-access"
    >
      <p className="min-w-0">
        <span className="font-medium">{props.view.label}</span>
        <span className="text-muted-foreground">
          {" · "}
          {AZURE_INDEPENDENT_TERMS}
        </span>
      </p>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={revoke.isPending}
        data-testid="sandbox-card-azure-access-withdraw"
        onClick={() => revoke.mutate()}
      >
        {revoke.isPending ? (
          <AgentSpinningDots
            className={undefined}
            testId="sandbox-card-azure-access-withdraw-spinner"
            variant={undefined}
          />
        ) : null}
        Withdraw
      </Button>
    </li>
  );
}

function SnowflakeConnectionRow(props: {
  readonly environmentId: string | null;
  readonly hostId: string;
  readonly view: SnowflakeConnectionView;
}): ReactNode {
  const target = {
    environmentId: props.environmentId,
    hostId: props.hostId,
    route: props.view.route,
  };
  const open = useSnowflakeSessionOpen(target);
  const end = useSnowflakeSessionEnd(target);
  const busy = open.isPending || end.isPending;
  const { session } = props.view;
  return (
    <li
      className="flex min-w-0 flex-col gap-1 break-words"
      data-testid="sandbox-card-snowflake-connection"
      data-session={session === null ? "none" : "open"}
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 font-medium">{props.view.accountHost}</span>
        {session === null ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            data-testid="sandbox-card-snowflake-open"
            onClick={() => open.mutate()}
          >
            {open.isPending ? (
              <AgentSpinningDots
                className={undefined}
                testId="sandbox-card-snowflake-open-spinner"
                variant={undefined}
              />
            ) : null}
            Separate browser session
          </Button>
        ) : (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            data-testid="sandbox-card-snowflake-end"
            onClick={() => end.mutate()}
          >
            End separate session
          </Button>
        )}
      </div>
      {open.isPending ? (
        <p className="text-muted-foreground" role="status">
          Finish signing in to Snowflake in your browser.
        </p>
      ) : null}
      {session === null ? null : (
        <>
          <p
            className="text-success-foreground"
            data-testid="sandbox-card-snowflake-session"
          >
            {snowflakeSessionLine(session, formatTime)}
          </p>
          <p className="text-muted-foreground">
            {SNOWFLAKE_SEPARATE_SESSION_HINT}
          </p>
        </>
      )}
      {session === null && open.data !== undefined ? (
        <SnowflakeOutcomeLine outcome={open.data} />
      ) : null}
    </li>
  );
}

function SnowflakeOutcomeLine(props: {
  readonly outcome: SnowflakeSessionOpenOutcome;
}): ReactNode {
  const { outcome } = props;
  // An opened session shows from the summary, which the attempt refreshed.
  if (outcome.kind === "opened") return null;
  return (
    <p
      className="text-warning-foreground"
      data-testid="sandbox-card-snowflake-outcome"
      data-outcome={outcome.kind}
    >
      {snowflakeOutcomeText(outcome)}
    </p>
  );
}

function snowflakeOutcomeText(
  outcome: Exclude<SnowflakeSessionOpenOutcome, { kind: "opened" }>,
): string {
  switch (outcome.kind) {
    case "unsupported":
      return "Approve this in Traycer on your computer, where it can open your browser.";
    case "cancelled":
      return "Nothing came back from your browser. Nothing was approved.";
    case "refused":
      return snowflakeRefusalLine(outcome.code);
  }
}
