import type { QueryKey } from "@tanstack/react-query";
import { listSecretHoldings } from "@traycer-clients/shared/environment/configuration-secrets-broker";
import {
  environmentCloudQuery,
  useEnvironmentCloudOwnRead,
} from "@/hooks/environment/use-environment-cloud";

const HOLDINGS_IDENTITY = "holdings";

/** Where {@link useSecretHoldingsQuery} of the environment keeps its answer. */
export function secretHoldingsKey(
  environmentId: string | null,
  viewerId: string,
): QueryKey {
  return environmentCloudQuery(
    "environment.secrets.list",
    { environmentId },
    viewerId,
    [HOLDINGS_IDENTITY],
  ).queryKey;
}

/** Every live secret of an environment with who holds it, polled while `enabled`. */
export function useSecretHoldingsQuery(
  environmentId: string | null,
  enabled: boolean,
) {
  const named = environmentId ?? "";
  return useEnvironmentCloudOwnRead({
    method: "environment.secrets.list",
    params: { environmentId: named },
    cacheKeyIdentity: [HOLDINGS_IDENTITY],
    read: (cloud) => listSecretHoldings(cloud, named),
    enabled: enabled && environmentId !== null,
    poll: true,
  });
}
