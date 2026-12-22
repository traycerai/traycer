import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";

// An unclassified row and a failed refresh cannot attest Personal ownership.
export function usePersonalReviewEnvironment(owner: string) {
  const list = useEnvironmentListQuery("personal");
  const rows = list.data?.environments;
  const personal = rows?.length === 1 ? rows[0] : null;
  if (list.isPending && !list.isFetched) {
    return {
      id: null,
      status: <span role="status">Checking Personal environment…</span>,
    };
  }
  if (
    list.isError ||
    personal?.ownerKind !== "user" ||
    personal.ownerId !== owner ||
    !personal.environmentId
  ) {
    const retrying = list.isFetching || list.isPaused;
    return {
      id: null,
      status: (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={retrying}
          onClick={() => void list.refetch({ cancelRefetch: false })}
        >
          {retrying ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : null}
          Retry Personal environment
        </Button>
      ),
    };
  }
  return { id: personal.environmentId, status: null };
}
