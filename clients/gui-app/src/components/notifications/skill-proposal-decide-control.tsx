import type { ReactNode } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useSkillProposalDecideMutation } from "@/hooks/environment/use-skill-proposal-decide";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import type { SkillProposalNotificationDetail } from "@/lib/notifications/skill-proposal-notification-detail";
import type { EnvironmentConfigurationSkillDecideProposalResponse } from "@traycer/protocol/host/environment/configuration-contracts";

/** What the row says once its proposal is no longer waiting. */
const SETTLED_COPY: Readonly<
  Record<Exclude<SkillProposalNotificationDetail["state"], "pending">, string>
> = {
  applied: "Accepted. The skill now has this change.",
  refused: "Refused. The skill is unchanged.",
  failed: "Accepted, but the change could not be applied.",
  withdrawn: "Replaced by a newer proposal.",
};

/** What the row says once this window's decision is answered. */
function answerCopy(
  answer: EnvironmentConfigurationSkillDecideProposalResponse,
): string {
  switch (answer.outcome) {
    case "applied":
      return SETTLED_COPY.applied;
    case "refused":
      return SETTLED_COPY.refused;
    case "failed":
      return answer.reason === null
        ? SETTLED_COPY.failed
        : `${SETTLED_COPY.failed} ${answer.reason}`;
    case "not_pending":
    case "not_served":
      return "Already decided.";
  }
}

/**
 * Accept and Refuse for an agent's proposed change to a skill, on its
 * notification row: the one place a person decides one. The decision goes
 * to the host that raised the row, which applies it and rewrites the row
 * with the outcome; until that rewrite arrives, the answer to this click is
 * shown instead.
 */
export function SkillProposalDecideControl(props: {
  readonly hostId: string;
  readonly detail: SkillProposalNotificationDetail;
}): ReactNode {
  const client = useHostClientForHostId(props.hostId);
  const decide = useSkillProposalDecideMutation(client);
  if (props.detail.state !== "pending") {
    return (
      <p
        data-testid="notification-skill-proposal-settled"
        className="text-ui-xs text-muted-foreground"
      >
        {SETTLED_COPY[props.detail.state]}
      </p>
    );
  }
  const answer = decide.data ?? null;
  if (answer !== null && answer.outcome !== "not_served") {
    return (
      <p
        data-testid="notification-skill-proposal-answer"
        className="text-ui-xs text-muted-foreground"
      >
        {answerCopy(answer)}
      </p>
    );
  }
  const send = (accept: boolean): void => {
    decide.mutate({
      environmentId: props.detail.environmentId,
      proposalId: props.detail.proposalId,
      accept,
    });
  };
  return (
    <div className="flex min-w-0 flex-col items-start gap-1 text-ui-xs">
      {answer?.outcome === "not_served" ? (
        <p
          data-testid="notification-skill-proposal-not-served"
          className="text-destructive"
        >
          This computer no longer serves the environment, so the change cannot
          be applied from here.
        </p>
      ) : null}
      <div className="flex items-center gap-2">
        <DecisionButton
          label="Accept"
          variant="default"
          testId="notification-skill-proposal-accept"
          disabled={decide.isPending || client === null}
          pending={decide.isPending ? decide.variables.accept : false}
          onClick={() => send(true)}
        />
        <DecisionButton
          label="Refuse"
          variant="outline"
          testId="notification-skill-proposal-refuse"
          disabled={decide.isPending || client === null}
          pending={decide.isPending ? !decide.variables.accept : false}
          onClick={() => send(false)}
        />
      </div>
    </div>
  );
}

function DecisionButton(props: {
  readonly label: string;
  readonly variant: "default" | "outline";
  readonly testId: string;
  readonly disabled: boolean;
  readonly pending: boolean;
  readonly onClick: () => void;
}): ReactNode {
  return (
    <Button
      type="button"
      size="sm"
      variant={props.variant}
      disabled={props.disabled}
      data-testid={props.testId}
      onClick={props.onClick}
    >
      {props.label}
      {props.pending ? (
        <AgentSpinningDots
          className="size-3"
          testId={undefined}
          variant={undefined}
        />
      ) : null}
    </Button>
  );
}
