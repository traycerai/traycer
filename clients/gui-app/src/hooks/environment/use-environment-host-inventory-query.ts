import type { UseQueryResult } from "@tanstack/react-query";
import {
  readEnvironmentHostInventory,
  type EnvironmentHostInventoryRow,
} from "@traycer-clients/shared/environment/environment-host-inventory";
import {
  answerAsIs,
  useHostOverrideCloudRead,
} from "@/hooks/environment/use-host-overrides-query";
import { hostOverrideQueryKeys } from "@/lib/query-keys/host-override-keys";

/**
 * Each host's versions, update policy, sandbox state and difference count, as
 * authn holds them: the Hosts list learns which hosts can update without
 * dialing one.
 */
export function useEnvironmentHostInventoryQuery(args: {
  readonly environmentId: string | null;
  readonly enabled: boolean;
}): UseQueryResult<readonly EnvironmentHostInventoryRow[]> {
  const { environmentId } = args;
  return useHostOverrideCloudRead({
    queryKey: (viewerId) =>
      hostOverrideQueryKeys.inventory(environmentId ?? "", viewerId),
    read:
      environmentId === null
        ? null
        : (cloud) => readEnvironmentHostInventory(cloud, environmentId),
    select: answerAsIs,
    enabled: args.enabled,
  });
}
