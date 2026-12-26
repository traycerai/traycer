import { useHostQuery } from "@/hooks/host/use-host-query";
import {
  organizationPreflight,
  type OrganizationContextValue,
} from "@/hooks/organization/organization-context";
import { LIST_CLOUD_TASKS_REQUEST } from "@/lib/cloud-epic-tasks-query";

/**
 * What the account's whole history can be filtered by: one task is asked for,
 * and its counts cover every task, so they hold still while filters change.
 */
export function useOrganizationHistoryFacetsQuery(
  organization: Pick<
    OrganizationContextValue,
    "client" | "userId" | "supported"
  > | null,
) {
  const client = organization?.client ?? null;
  const userId = organization?.userId ?? null;
  return useHostQuery({
    client,
    method: "organization.history",
    params: { ...LIST_CLOUD_TASKS_REQUEST, limit: 1, filters: null },
    cacheKeyIdentity: [userId],
    preflight: organizationPreflight(client, userId, "organization.history"),
    options: { enabled: organization?.supported === true, staleTime: 30_000 },
  });
}
