import type { QueryKey } from "@tanstack/react-query";
import { readConnectorSecrets } from "@traycer-clients/shared/environment/configuration-settings";
import {
  environmentCloudQuery,
  useEnvironmentCloudOwnRead,
} from "@/hooks/environment/use-environment-cloud";

const LIVE_SECRETS_IDENTITY = "connector";

/** Where every {@link useLiveSecretsQuery} of the environment keeps its answer. */
export function liveSecretsKey(
  environmentId: string | null,
  viewerId: string,
): QueryKey {
  return environmentCloudQuery(
    "environment.secrets.list",
    { environmentId },
    viewerId,
    [LIVE_SECRETS_IDENTITY],
  ).queryKey;
}

/**
 * An environment's live secrets by name, kind and allowed sites, for a page
 * that needs no more of the whole list. It is asked again whenever the whole
 * list is: its key carries the same method and environment.
 */
export function useLiveSecretsQuery(args: {
  readonly environmentId: string | null;
  /** One secret alone; null for them all. */
  readonly secretId: string | null;
  readonly enabled: boolean;
}) {
  const { secretId } = args;
  const environmentId = args.environmentId ?? "";
  return useEnvironmentCloudOwnRead({
    method: "environment.secrets.list",
    params: { environmentId },
    cacheKeyIdentity: [LIVE_SECRETS_IDENTITY, secretId],
    enabled: args.enabled && args.environmentId !== null,
    read: (cloud) => readConnectorSecrets(cloud, environmentId, secretId),
  });
}
