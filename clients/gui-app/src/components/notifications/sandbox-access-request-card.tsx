import type { ReactNode } from "react";
import type { SandboxAccessDecision } from "@traycer/protocol/host/sandbox-secrets";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  useSandboxAccessDecide,
  type SandboxAccessDecideOutcome,
} from "@/hooks/sandboxes/use-sandbox-access-mutations";
import {
  AZURE_INDEPENDENT_TERMS,
  azureAccessStatusLine,
  azureIndependentEndpoint,
  secretGrantRequestReason,
  secretRequestDecidedByLine,
  type SecretsNotificationDetail,
} from "@/lib/notifications/secrets-notification-detail";

type GrantRequestDetail = Extract<
  SecretsNotificationDetail,
  { kind: "grant-request" }
>;

const ANSWER_BUTTON_CLASS =
  "h-auto max-w-full min-w-0 shrink justify-start text-start whitespace-normal break-words";

/**
 * An agent's request for access that needs no stored secret, on its
 * notification row. Today that is an Azure storage endpoint the sandbox
 * reaches with the person's own key: the card names the account, the
 * service and the sandbox, states the terms, and offers **Approve access
 * again** for that one sandbox, or **Decline**. There is no wider approval.
 *
 * A request this build cannot read the terms of (an unknown `access`, or a
 * destination that is not an Azure storage host) offers only Decline.
 */
export function SandboxAccessRequestCard(props: {
  readonly detail: GrantRequestDetail;
  readonly resolved: boolean;
}): ReactNode {
  const { detail } = props;
  const decide = useSandboxAccessDecide(detail.environmentId, detail.requestId);
  const endpoint = azureIndependentEndpoint(detail);
  const reason = secretGrantRequestReason(detail.reason);
  const outcome = decide.data ?? null;
  // A refused verification leaves the request open: the answers stay.
  const answerable =
    !props.resolved && (outcome === null || outcome.kind === "unverified");
  const answers: readonly {
    readonly decision: SandboxAccessDecision;
    readonly label: string;
  }[] =
    endpoint === null
      ? [{ decision: "decline", label: "Decline" }]
      : [
          { decision: "approve", label: "Approve access again" },
          { decision: "decline", label: "Decline" },
        ];
  return (
    <div
      data-testid="sandbox-access-request-card"
      className="flex w-full min-w-0 flex-col gap-1.5 text-ui-xs"
    >
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
        {endpoint === null ? (
          <>
            <dt className="text-muted-foreground">Destination</dt>
            <dd className="break-words">{detail.destination ?? "Not named"}</dd>
          </>
        ) : (
          <>
            <dt className="text-muted-foreground">Azure account</dt>
            <dd
              className="break-words"
              data-testid="sandbox-access-request-account"
            >
              {endpoint.account}
            </dd>
            <dt className="text-muted-foreground">Service</dt>
            <dd className="break-words">{endpoint.service}</dd>
          </>
        )}
        {detail.sandboxName === null ? null : (
          <>
            <dt className="text-muted-foreground">Sandbox</dt>
            <dd className="break-words">{detail.sandboxName}</dd>
          </>
        )}
        {reason === null ? null : (
          <>
            <dt className="text-muted-foreground">Why</dt>
            <dd className="break-words whitespace-pre-wrap">{reason}</dd>
          </>
        )}
      </dl>
      {endpoint === null ? (
        <p data-testid="sandbox-access-request-unknown">
          Update Traycer to approve this request.
        </p>
      ) : (
        <p data-testid="sandbox-access-request-terms">
          {AZURE_INDEPENDENT_TERMS}
        </p>
      )}
      {props.resolved ? <ResolvedLine detail={detail} /> : null}
      <OutcomeLine outcome={outcome} />
      {answerable ? (
        <div className="flex w-full min-w-0 flex-wrap items-start gap-1.5">
          {answers.map(({ decision, label }) => (
            <Button
              key={decision}
              type="button"
              size="sm"
              variant={decision === "approve" ? "default" : "ghost"}
              disabled={decide.isPending}
              className={ANSWER_BUTTON_CLASS}
              data-testid={`sandbox-access-request-${decision}`}
              onClick={() => decide.mutate(decision)}
            >
              {decide.isPending && decide.variables === decision ? (
                <AgentSpinningDots
                  className={undefined}
                  testId={`sandbox-access-request-${decision}-spinner`}
                  variant={undefined}
                />
              ) : null}
              {label}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function OutcomeLine(props: {
  readonly outcome: SandboxAccessDecideOutcome | null;
}): ReactNode {
  const { outcome } = props;
  if (outcome === null) return null;
  return (
    <p
      data-testid="sandbox-access-request-outcome"
      data-outcome={outcome.kind}
      className="text-muted-foreground"
    >
      {outcomeText(outcome)}
    </p>
  );
}

function outcomeText(outcome: SandboxAccessDecideOutcome): string {
  switch (outcome.kind) {
    case "decided":
      return azureAccessStatusLine(outcome.status);
    case "already":
      return `Already answered. ${
        secretRequestDecidedByLine(outcome.status, outcome.decidedBy) ??
        azureAccessStatusLine(outcome.status)
      }`;
    case "unverified":
      return "Azure couldn't verify this access. Nothing was approved; try again.";
    case "gone":
      return "This request is no longer open.";
  }
}

function ResolvedLine(props: {
  readonly detail: GrantRequestDetail;
}): ReactNode {
  const { decision, decidedBy } = props.detail;
  if (decision === null) return null;
  return (
    <p className="text-muted-foreground">
      {secretRequestDecidedByLine(decision, decidedBy) ??
        azureAccessStatusLine(decision)}
    </p>
  );
}
