import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { Button } from "@/components/ui/button";

// An unclassified row and a failed refresh cannot attest Personal ownership.
export function usePersonalReviewEnvironment(owner: string) {
  const list = useEnvironmentListQuery("personal");
  const rows = list.data?.environments;
  const personal = rows?.length === 1 ? rows[0] : null;
  if (list.isPending) {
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
    return {
      id: null,
      status: (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={list.isFetching}
          onClick={() => void list.refetch()}
        >
          Retry Personal environment
        </Button>
      ),
    };
  }
  return { id: personal.environmentId, status: null };
}
