import {
  configurationRoleOf,
  mayChangeConfiguration,
} from "@/components/settings/environment/configuration-source";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useHostOwnEnvironment } from "@/hooks/environment/use-host-own-environment";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";

/**
 * Whether this person may change the connectors of the environment a computer
 * is in. False while that isn't known.
 */
export function useMayChangeConnectors(
  hostId: string,
  enabled: boolean,
): boolean {
  const client = useHostClientForHostId(hostId);
  const { environmentId } = useHostOwnEnvironment(
    client,
    hostId,
    enabled ? "at-once" : false,
  );
  const environments = useEnvironmentListQuery(
    enabled && environmentId !== null ? "at-once" : false,
  );
  const environment = environments.data?.environments.find(
    (entry) => entry.environmentId === environmentId,
  );
  return (
    environment !== undefined &&
    mayChangeConfiguration(configurationRoleOf(environment))
  );
}
