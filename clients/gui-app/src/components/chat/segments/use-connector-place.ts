import { teamConnectorsUrl } from "@/components/settings/members/dashboard-urls";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import type { ConnectorPlace } from "./connector-proposal-words";

export function useConnectorPlace(environmentId: string): ConnectorPlace {
  const host = useRunnerHostOrNull();
  const environments = useEnvironmentListQuery(true);
  const entry = environments.data?.environments.find(
    (item) => item.environmentId === environmentId,
  );
  if (entry === undefined) return { environment: null, connectorsUrl: null };
  return {
    environment: entry.label,
    connectorsUrl:
      host === null || entry.ownerKind !== "organization"
        ? null
        : teamConnectorsUrl(host.signInUrl, entry.label),
  };
}
