import { useCallback } from "react";
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  createSecretValue,
  listSecrets,
  putSecretAccess,
  readSecretsCapabilities,
} from "@traycer-clients/shared/environment/configuration-secrets-broker";
import type {
  SandboxSecretAccessResponse,
  SandboxSecretDelivery,
  SandboxSecretsCapabilitiesResponse,
} from "@traycer/protocol/host/sandbox-secrets-human-routes";
import {
  EnvironmentCloudError,
  SETTINGS_REFUSED_MESSAGE,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  ENVIRONMENT_CLOUD_QUERY_SCOPE,
  invalidateEnvironmentReads,
  onPressedSignIn,
  useCloudSavePress,
  useEnvironmentHandOver,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import { useSecretsEnvironment } from "@/hooks/environment/use-environment-secrets-calls";
import { hostClientUnavailableError } from "@/hooks/host/use-host-query";
import { usePoolTierHostClient } from "@/hooks/host/use-pool-tier";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { SECRET_READS } from "@/lib/environment/delta-fed-reads";
import { environmentCloudHostError } from "@/lib/environment/environment-cloud-calls";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { stampHostRpcMethod } from "@/lib/host-rpc-policy/host-method-policy-table";
import { withHostQueryErrorBoundary } from "@/lib/query/host-query-error-boundary";
import {
  settingsDetailsMutationKeys,
  settingsDetailsQueryKeys,
} from "@/lib/query-keys/settings-details-query-keys";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

export type EnvironmentSecretsNetworkPolicyView = NonNullable<
  SandboxSecretsCapabilitiesResponse["networkPolicy"]
>;

/** A row's access as the list's `include=access` read gives it. */
export interface SecretAccessFields {
  readonly accessMode: SandboxSecretAccessResponse["accessMode"];
  readonly destinationPatterns: readonly string[];
  readonly accessRevision: number;
}

export interface SecretValueCreateInput {
  readonly name: string;
  readonly destinationPatterns: readonly string[];
}

interface SecretRefused {
  readonly kind: "refused";
  readonly message: string;
}

export type SecretValueCreateOutcome =
  | {
      readonly kind: "created";
      readonly secretId: string;
      readonly delivery: SandboxSecretDelivery;
    }
  | {
      readonly kind: "duplicate";
      readonly message: string;
      readonly existingSecretId: string;
      readonly existingVersionId: string;
    }
  | SecretRefused;

export interface SecretAccessSaveInput {
  readonly secretId: string;
  readonly versionId: string;
  readonly accessRevision: number;
  readonly destinationPatterns: readonly string[];
}

export type SecretAccessSaveOutcome =
  | { readonly kind: "saved"; readonly delivery: SandboxSecretDelivery }
  | { readonly kind: "conflict"; readonly message: string }
  | SecretRefused;

const SECRETS_READ_METHOD = "environment.secrets.list";

function requireEnvironmentId(environmentId: string | null): string {
  if (environmentId === null || environmentId.length === 0) {
    throw new EnvironmentCloudError("invalid", SETTINGS_REFUSED_MESSAGE);
  }
  return environmentId;
}

/** An `invalid` refusal is the person's to read beside the form; the rest throw. */
async function refusedWhenInvalid<T>(
  run: () => Promise<T>,
): Promise<T | SecretRefused> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof EnvironmentCloudError && error.kind === "invalid") {
      return { kind: "refused", message: error.message };
    }
    throw error;
  }
}

async function readAccessFields(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<ReadonlyMap<string, SecretAccessFields>> {
  const list = await listSecrets(cloud, environmentId);
  return new Map(
    list.secrets.map((row): [string, SecretAccessFields] => [
      row.id,
      {
        accessMode: row.accessMode ?? "fixed",
        destinationPatterns: row.destinationPatterns ?? [],
        accessRevision: row.accessRevision ?? 0,
      },
    ]),
  );
}

function useSecretsCloudQuery<T>(input: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly keyOf: (
    environmentId: string,
    viewerId: string,
  ) => readonly unknown[];
  readonly read: (cloud: EnvironmentCloud, environmentId: string) => Promise<T>;
  readonly enabled: boolean;
}): UseQueryResult<T, HostRpcError> {
  const { environmentId, resolved } = useSecretsEnvironment(
    usePoolTierHostClient(input.client),
  );
  const auth = useHostBinding()?.auth ?? null;
  const viewerId = useCloudChatViewerId();
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  return useQuery<T, HostRpcError>(
    queryOptions<T, HostRpcError>({
      // `auth` is the sign-in the read goes through; the key hash keys it by instance.
      queryKey: [
        ...input.keyOf(environmentId ?? "", viewerId),
        auth,
        ENVIRONMENT_CLOUD_QUERY_SCOPE,
      ],
      meta: {
        ...stampHostRpcMethod(undefined, SECRETS_READ_METHOD),
        ...signInReadMeta(viewerId, null),
      },
      queryFn: () =>
        withHostQueryErrorBoundary(SECRETS_READ_METHOD, async () => {
          cloudVerdictPreflight(SECRETS_READ_METHOD)();
          if (auth === null)
            throw hostClientUnavailableError(SECRETS_READ_METHOD);
          try {
            return await input.read(
              auth.environmentCloud(),
              requireEnvironmentId(environmentId),
            );
          } catch (error) {
            throw environmentCloudHostError(SECRETS_READ_METHOD, error);
          }
        }),
      enabled:
        input.enabled &&
        resolved &&
        environmentId !== null &&
        auth !== null &&
        viewerId.length > 0 &&
        authorized,
    }),
  );
}

async function invalidateSecretAccessReads(
  queryClient: QueryClient,
): Promise<void> {
  await Promise.all([
    invalidateEnvironmentReads(queryClient, SECRET_READS),
    queryClient.invalidateQueries({
      predicate: (query) =>
        query.queryKey[0] === "settings-secrets-access-list",
    }),
  ]);
}

function useEnvironmentSecretsCapabilitiesQuery(
  client: HostClient<HostRpcRegistry>,
): UseQueryResult<SandboxSecretsCapabilitiesResponse | null, HostRpcError> {
  return useSecretsCloudQuery({
    client,
    keyOf: settingsDetailsQueryKeys.secretCapabilities,
    read: readSecretsCapabilities,
    enabled: true,
  });
}

function useEnvironmentSecretAccessListQuery(
  client: HostClient<HostRpcRegistry>,
  enabled: boolean,
): UseQueryResult<ReadonlyMap<string, SecretAccessFields>, HostRpcError> {
  return useSecretsCloudQuery({
    client,
    keyOf: settingsDetailsQueryKeys.secretAccessList,
    read: readAccessFields,
    enabled,
  });
}

export interface EnvironmentSecretsForm {
  /** The environment takes keys by name and value, and this viewer may add them. */
  readonly enabled: boolean;
  readonly networkPolicy: EnvironmentSecretsNetworkPolicyView | null;
  readonly accessById: ReadonlyMap<string, SecretAccessFields> | undefined;
  readonly accessFailed: boolean;
  /** Domain limits stays disabled while this is true, so it never drafts stale limits. */
  readonly accessFetching: boolean;
  /** Keeps its identity across renders: effects and rows may depend on it. */
  readonly refreshAccess: () => void;
}

/** An older server has no capabilities read, so it keeps the released form. */
export function useEnvironmentSecretsForm(
  client: HostClient<HostRpcRegistry>,
  canEdit: boolean,
): EnvironmentSecretsForm {
  const capabilities = useEnvironmentSecretsCapabilitiesQuery(client).data;
  const enabled = canEdit && capabilities?.environmentSecretsWrite === true;
  const accessList = useEnvironmentSecretAccessListQuery(client, enabled);
  // TanStack binds `refetch` once per observer, so this never changes.
  const { refetch } = accessList;
  const refreshAccess = useCallback((): void => {
    void refetch();
  }, [refetch]);
  return {
    enabled,
    networkPolicy: capabilities?.networkPolicy ?? null,
    accessById: accessList.data,
    accessFailed: enabled && accessList.isError,
    accessFetching: accessList.isFetching,
    refreshAccess,
  };
}

/** A Secrets press: its own sign-in, an `invalid` refusal as an outcome, then reads settle. */
function useSecretsCloudWrite<TInput, TOutcome>(input: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly mutationKey: readonly unknown[];
  readonly failedText: string;
  readonly write: (
    cloud: EnvironmentCloud,
    environmentId: string,
    variables: TInput,
  ) => Promise<TOutcome>;
}): UseMutationResult<TOutcome | SecretRefused, HostRpcError, TInput> {
  const { environmentId } = useSecretsEnvironment(
    usePoolTierHostClient(input.client),
  );
  const press = useCloudSavePress();
  const handOver = useEnvironmentHandOver();
  const queryClient = useQueryClient();
  return usePressCapturedMutation<
    TOutcome | SecretRefused,
    HostRpcError,
    TInput,
    PressedCloudSave
  >(() => press(null), {
    mutationKey: input.mutationKey,
    mutationFn: (variables, pressed) =>
      onPressedSignIn(
        pressed,
        "environment.secrets",
        input.failedText,
        async (cloud) => {
          cloudVerdictPreflight("environment.secrets.create")();
          if (cloud === null) {
            throw hostClientUnavailableError("environment.secrets.create");
          }
          const envId = requireEnvironmentId(environmentId);
          let outcome: TOutcome | SecretRefused;
          try {
            outcome = await refusedWhenInvalid(() =>
              input.write(cloud, envId, variables),
            );
          } catch (error) {
            throw environmentCloudHostError(
              "environment.secrets.create",
              error,
            );
          }
          await handOver(envId);
          return outcome;
        },
      ),
    onSettled: () => invalidateSecretAccessReads(queryClient),
  });
}

/** The value is read at dispatch, never held in the mutation's variables. */
export function useEnvironmentSecretValueCreateMutation(
  client: HostClient<HostRpcRegistry>,
  readValue: () => string,
): UseMutationResult<
  SecretValueCreateOutcome,
  HostRpcError,
  SecretValueCreateInput
> {
  return useSecretsCloudWrite({
    client,
    mutationKey: settingsDetailsMutationKeys.secretValueCreate(),
    failedText: "Couldn't save this secret.",
    write: async (
      cloud,
      environmentId,
      input: SecretValueCreateInput,
    ): Promise<SecretValueCreateOutcome> => {
      const result = await createSecretValue(cloud, environmentId, {
        name: input.name,
        value: readValue(),
        destinationPatterns: [...input.destinationPatterns],
      });
      if (result.outcome === "name_taken") {
        return {
          kind: "duplicate",
          message: result.body.message,
          existingSecretId: result.body.secretId,
          existingVersionId: result.body.versionId,
        };
      }
      return {
        kind: "created",
        secretId: result.body.secretId,
        delivery: result.body.delivery,
      };
    },
  });
}

export function useEnvironmentSecretAccessSaveMutation(
  client: HostClient<HostRpcRegistry>,
): UseMutationResult<
  SecretAccessSaveOutcome,
  HostRpcError,
  SecretAccessSaveInput
> {
  return useSecretsCloudWrite({
    client,
    mutationKey: settingsDetailsMutationKeys.secretAccessSave(),
    failedText: "Couldn't save domain limits.",
    write: async (
      cloud,
      envId,
      input: SecretAccessSaveInput,
    ): Promise<SecretAccessSaveOutcome> => {
      const result = await putSecretAccess(cloud, envId, input.secretId, {
        versionId: input.versionId,
        accessRevision: input.accessRevision,
        destinationPatterns: [...input.destinationPatterns],
      });
      return result.outcome === "stale"
        ? { kind: "conflict", message: result.body.message }
        : { kind: "saved", delivery: result.body.delivery };
    },
  });
}
