import {
  queryOptions,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import { readSecretsCapabilitiesIfPresent } from "@traycer-clients/shared/environment/configuration-secrets-broker";
import type { EnvironmentCloudSource } from "@traycer-clients/shared/environment/environment-cloud";
import {
  UNSUPPORTED_SECRETS_CAPABILITIES,
  secretsCapabilitiesViewOf,
  type SecretsCapabilitiesView,
} from "@/hooks/environment/team/use-secret-scoped-access";
import {
  ENVIRONMENT_CLOUD_QUERY_SCOPE,
  useEnvironmentCloud,
} from "@/hooks/environment/use-environment-cloud";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";

/**
 * Whether the server answers requests through `POST .../requests/:id/resolve`:
 * `supported` when its capabilities say `requestResolve`, `rolled-back` when
 * they say not, `absent` when the server predates the capabilities read and
 * answers only the legacy `decide`.
 */
export type SecretRequestResolveCapability =
  | "supported"
  | "rolled-back"
  | "absent";

export interface SecretRequestEnvironmentCapabilities {
  readonly secrets: SecretsCapabilitiesView;
  readonly requestResolve: SecretRequestResolveCapability;
}

async function fetchSecretRequestEnvironmentCapabilities(
  environmentId: string,
  source: EnvironmentCloudSource | null,
): Promise<SecretRequestEnvironmentCapabilities> {
  if (source === null) {
    throw new Error("Sign in to read this environment's secret settings.");
  }
  const caps = await readSecretsCapabilitiesIfPresent(source(), environmentId);
  if (caps === null) {
    return {
      secrets: UNSUPPORTED_SECRETS_CAPABILITIES,
      requestResolve: "absent",
    };
  }
  return {
    secrets: secretsCapabilitiesViewOf(caps),
    requestResolve: caps.requestResolve ? "supported" : "rolled-back",
  };
}

export function secretRequestEnvironmentCapabilitiesQueryKey(
  environmentId: string,
  userId: string | null,
): readonly unknown[] {
  return ["secret-request-environment-capabilities", environmentId, userId];
}

function secretRequestEnvironmentCapabilitiesQueryOptions(input: {
  readonly environmentId: string;
  readonly userId: string | null;
  readonly enabled: boolean;
  readonly read: () => Promise<SecretRequestEnvironmentCapabilities>;
}) {
  return queryOptions({
    queryKey: [
      ...secretRequestEnvironmentCapabilitiesQueryKey(
        input.environmentId,
        input.userId,
      ),
      ENVIRONMENT_CLOUD_QUERY_SCOPE,
    ],
    queryFn: () => input.read(),
    enabled: input.enabled,
    staleTime: 30_000,
  });
}

function useSecretRequestEnvironmentCapabilitiesOptions(environmentId: string) {
  const cloud = useEnvironmentCloud();
  const userId = useAuthStore(signedInUserId);
  return secretRequestEnvironmentCapabilitiesQueryOptions({
    environmentId,
    userId,
    enabled: environmentId.length > 0 && cloud !== null,
    read: () => fetchSecretRequestEnvironmentCapabilities(environmentId, cloud),
  });
}

function selectSecretsCapabilities(
  data: SecretRequestEnvironmentCapabilities,
): SecretsCapabilitiesView {
  return data.secrets;
}

export function useSecretRequestEnvironmentCapabilitiesQuery(
  environmentId: string,
): UseQueryResult<SecretsCapabilitiesView> {
  return useQuery({
    ...useSecretRequestEnvironmentCapabilitiesOptions(environmentId),
    select: selectSecretsCapabilities,
  });
}

/** The same capabilities read, with the request-resolve negotiation kept. */
export function useSecretRequestServerCapabilitiesQuery(
  environmentId: string,
): UseQueryResult<SecretRequestEnvironmentCapabilities> {
  return useQuery(
    useSecretRequestEnvironmentCapabilitiesOptions(environmentId),
  );
}
