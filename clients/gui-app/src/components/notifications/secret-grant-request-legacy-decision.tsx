import { useState, type ReactNode } from "react";
import type { SecretRequestDecision } from "@traycer/protocol/host/sandbox-secrets";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  useSecretRequestDecide,
  type SecretRequestDecideOutcome,
} from "@/hooks/sandboxes/use-secret-request-decide-mutation";
import {
  secretGrantDecisions,
  secretGrantDefaultConfirmation,
  secretRequestDecidedByLine,
  secretRequestStatusLine,
} from "@/lib/notifications/secrets-notification-detail";
import { navigateToSettingsSection } from "@/lib/settings-navigation";

const DECISION_BUTTON_CLASS =
  "h-auto max-w-full min-w-0 shrink justify-start text-start whitespace-normal break-words";

function decisionVariant(
  decision: SecretRequestDecision,
): "default" | "outline" | "ghost" {
  if (decision === "approve") return "default";
  return decision === "approve_default" ? "outline" : "ghost";
}

/**
 * Approvals the legacy `decide` route can actually carry out: a request that
 * names no saved secret can only be declined there.
 */
function eligibleDecisions(
  teamName: string | null,
  secretName: string | null,
): readonly {
  readonly decision: SecretRequestDecision;
  readonly label: string;
}[] {
  const decisions = secretGrantDecisions(teamName);
  if (secretName !== null) return decisions;
  return decisions.filter((entry) => entry.decision === "decline");
}

function outcomeText(
  outcome: Exclude<SecretRequestDecideOutcome, { kind: "secret-required" }>,
): string {
  switch (outcome.kind) {
    case "decided":
      return secretRequestStatusLine(outcome.status);
    case "already":
      return `Already answered. ${
        secretRequestDecidedByLine(outcome.status, outcome.decidedBy) ??
        secretRequestStatusLine(outcome.status)
      }`;
    case "gone":
      return "This request is no longer open.";
  }
}

function LegacyDecisionOutcome(props: {
  readonly outcome: SecretRequestDecideOutcome | null;
}): ReactNode {
  const { outcome } = props;
  if (outcome === null) return null;
  if (outcome.kind === "secret-required") {
    return (
      <div
        data-testid="secret-grant-request-outcome"
        data-outcome="secret-required"
        className="flex flex-wrap items-center gap-x-2 gap-y-1 text-warning-foreground"
      >
        <p className="min-w-0">
          There is no secret stored for this destination yet, so there is
          nothing to grant.
        </p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid="secret-grant-request-open-secrets"
          onClick={(event) => {
            event.stopPropagation();
            navigateToSettingsSection("secrets");
          }}
        >
          Secrets
        </Button>
      </div>
    );
  }
  return (
    <p
      data-testid="secret-grant-request-outcome"
      data-outcome={outcome.kind}
      className="text-muted-foreground"
    >
      {outcomeText(outcome)}
    </p>
  );
}

function LegacyDefaultConfirmation(props: {
  readonly confirmation: string;
  readonly pending: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}): ReactNode {
  return (
    <div
      data-testid="secret-grant-request-confirm-default"
      className="flex flex-col gap-1.5"
    >
      <p>{props.confirmation}</p>
      <div className="flex w-full min-w-0 flex-wrap items-start gap-1.5">
        <Button
          type="button"
          size="sm"
          variant="default"
          disabled={props.pending}
          className={DECISION_BUTTON_CLASS}
          data-testid="secret-grant-request-confirm-default-yes"
          onClick={(event) => {
            event.stopPropagation();
            props.onConfirm();
          }}
        >
          Approve for all
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className={DECISION_BUTTON_CLASS}
          data-testid="secret-grant-request-confirm-default-cancel"
          onClick={(event) => {
            event.stopPropagation();
            props.onCancel();
          }}
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}

/**
 * Decision controls for a server that does not answer requests through
 * `resolve` (its capabilities withhold `requestResolve`, or it predates them):
 * the request is answered through the legacy `decide` route instead.
 */
export function SecretGrantRequestLegacyDecision(props: {
  readonly environmentId: string;
  readonly requestId: string;
  readonly teamName: string | null;
  readonly secretName: string | null;
  readonly canDecide: boolean;
}): ReactNode {
  const decide = useSecretRequestDecide(props.environmentId, props.requestId);
  const [confirmingDefault, setConfirmingDefault] = useState(false);
  if (!props.canDecide) {
    return (
      <p
        data-testid="secret-grant-request-read-only"
        className="text-ui-xs text-muted-foreground"
      >
        Only someone who can change secrets in this environment can answer this
        request.
      </p>
    );
  }
  const confirmation = secretGrantDefaultConfirmation(
    props.teamName,
    props.secretName,
  );
  const outcome = decide.data ?? null;
  const answerable = outcome === null || outcome.kind === "secret-required";
  const answer = (decision: SecretRequestDecision): void => {
    if (
      decision === "approve_default" &&
      confirmation !== null &&
      !confirmingDefault
    ) {
      setConfirmingDefault(true);
      return;
    }
    setConfirmingDefault(false);
    decide.mutate(decision);
  };
  return (
    <div
      data-testid="secret-grant-request-legacy-decision"
      className="flex w-full min-w-0 flex-col gap-1.5"
    >
      <LegacyDecisionOutcome outcome={outcome} />
      {answerable && confirmingDefault && confirmation !== null ? (
        <LegacyDefaultConfirmation
          confirmation={confirmation}
          pending={decide.isPending}
          onConfirm={() => answer("approve_default")}
          onCancel={() => setConfirmingDefault(false)}
        />
      ) : null}
      {answerable && !confirmingDefault ? (
        <div className="flex w-full min-w-0 flex-wrap items-start gap-1.5">
          {eligibleDecisions(props.teamName, props.secretName).map(
            ({ decision, label }) => (
              <Button
                key={decision}
                type="button"
                size="sm"
                variant={decisionVariant(decision)}
                disabled={decide.isPending}
                className={DECISION_BUTTON_CLASS}
                data-testid={`secret-grant-request-${decision}`}
                onClick={(event) => {
                  event.stopPropagation();
                  answer(decision);
                }}
              >
                {decide.isPending && decide.variables === decision ? (
                  <AgentSpinningDots
                    className={undefined}
                    testId={`secret-grant-request-${decision}-spinner`}
                    variant={undefined}
                  />
                ) : null}
                {label}
              </Button>
            ),
          )}
        </div>
      ) : null}
    </div>
  );
}
