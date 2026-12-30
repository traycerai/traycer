import type { ReactNode } from "react";
import { useClaimPlacement } from "@/hooks/auth/use-team-computers";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";

export function ClaimPlacementRow(props: {
  readonly hostId: string;
  readonly children: ReactNode;
}): ReactNode {
  const { placement, keep } = useClaimPlacement(props.hostId);
  if (placement?.state === "personal") return <ClaimJoining />;
  if (placement?.state === "wanted")
    return (
      <>
        <span>Joins Personal when it's back online</span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={keep.isPending}
          onClick={() => keep.mutate(placement.generation)}
        >
          {keep.isPending ? (
            <AgentSpinningDots
              className={undefined}
              testId="keep-local-progress"
              variant={undefined}
            />
          ) : null}
          Keep it local
        </Button>
        {keep.isError ? (
          <span role="alert">Couldn't confirm this change. Try again.</span>
        ) : null}
      </>
    );
  return (
    <>
      {placement?.state === "refused" ? (
        <span role="status">
          This computer is yours, but it couldn't join Personal. It's local for
          now.
        </span>
      ) : null}
      {props.children}
    </>
  );
}

export function ClaimJoining(): ReactNode {
  return (
    <span>
      Moving to Personal
      <span className="block text-ui-sm text-muted-foreground">
        Getting your accounts, connectors and variables.
      </span>
    </span>
  );
}
