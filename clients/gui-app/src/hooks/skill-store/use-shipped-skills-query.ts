import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { EnvironmentBuiltInSkillsListResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import {
  useHostQuery,
  type SingleHostQueryResult,
} from "@/hooks/host/use-host-query";
import type { HostRpcRegistry } from "@/lib/host";

/**
 * The built-ins the app ships, as `client`, a computer of the environment,
 * reads them: the one read the Skills list and Add skill's name check share.
 */
export function useShippedSkillsQuery(
  environmentId: string,
  client: HostClient<HostRpcRegistry> | null,
): SingleHostQueryResult<EnvironmentBuiltInSkillsListResponse> {
  return useHostQuery<HostRpcRegistry, "environment.builtInSkills.list">({
    client,
    method: "environment.builtInSkills.list",
    params: { environmentId },
    cacheKeyIdentity: undefined,
    options: { enabled: client !== null },
  });
}
