import { useCallback, useEffect, useRef } from "react";
import {
  queryOptions,
  useQuery,
  useQueryClient,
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
  SandboxSecretAccessConflict,
  SandboxSecretAccessMode,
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
import { ignoreError } from "@/lib/browser-view/ignore-error";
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
  readonly accessMode: SandboxSecretAccessMode;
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
      /** Only an environment key is identified, so only it can be replaced here. */
      readonly kind: "taken";
      readonly environmentKey: {
        readonly secretId: string;
        readonly versionId: string;
      } | null;
    }
  | SecretRefused;

export interface SecretAccessSaveInput {
  readonly secretId: string;
  readonly accessRevision: number;
  readonly destinationPatterns: readonly string[];
}

export type SecretAccessSaveOutcome =
  | { readonly kind: "saved"; readonly delivery: SandboxSecretDelivery }
  | {
      readonly kind: "conflict";
      readonly conflict: SandboxSecretAccessConflict;
    }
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

/**
 * Only a row with all three access fields is covered. An older server that
 * ignores `include=access` answers bare rows, whose mode stays unknown.
 */
async function readAccessFields(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<ReadonlyMap<string, SecretAccessFields>> {
  const list = await listSecrets(cloud, environmentId);
  const covered = new Map<string, SecretAccessFields>();
  for (const row of list.secrets) {
    if (
      row.accessMode === undefined ||
      row.destinationPatterns === undefined ||
      row.accessRevision === undefined
    ) {
      continue;
    }
    covered.set(row.id, {
      accessMode: row.accessMode,
      destinationPatterns: row.destinationPatterns,
      accessRevision: row.accessRevision,
    });
  }
  return covered;
}

interface SecretsCloudRead<T> {
  readonly query: UseQueryResult<T, HostRpcError>;
  /** The environment the read names, `null` until one is named. */
  readonly environmentId: string | null;
  /** The environment is still being named, so the read may yet be asked. */
  readonly naming: boolean;
  /**
   * This session can ask: a sign-in to ask through, a viewer and an
   * authorized session.
   */
  readonly canAsk: boolean;
}

function useSecretsCloudQuery<T>(input: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly keyOf: (
    environmentId: string,
    viewerId: string,
  ) => readonly unknown[];
  readonly read: (cloud: EnvironmentCloud, environmentId: string) => Promise<T>;
  readonly enabled: boolean;
}): SecretsCloudRead<T> {
  const { environmentId, resolved } = useSecretsEnvironment(
    usePoolTierHostClient(input.client),
  );
  const auth = useHostBinding()?.auth ?? null;
  const viewerId = useCloudChatViewerId();
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const canAsk = auth !== null && viewerId.length > 0 && authorized;
  const query = useQuery<T, HostRpcError>(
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
      enabled: input.enabled && resolved && environmentId !== null && canAsk,
    }),
  );
  return { query, environmentId, naming: !resolved, canAsk };
}

export interface EnvironmentSecretsWriter {
  /**
   * The environment takes keys by name and value, by a read this session can
   * still ask: a session that cannot ask takes no cached answer.
   */
  readonly environmentKeys: boolean;
  /** The environment takes keys by name and value, and this viewer may add them. */
  readonly enabled: boolean;
  /**
   * No answer has arrived for this viewer and environment, and this session
   * can ask for one: the environment is still being named, or the first read
   * is in flight.
   */
  readonly waiting: boolean;
  /** From the last answer that succeeded. */
  readonly networkPolicy: EnvironmentSecretsNetworkPolicyView | null;
}

/**
 * Only a capabilities read that succeeded turns the form on: a failed read,
 * or a failed refresh of a cached answer, keeps the released form, as does a
 * server with no capabilities read.
 */
export function useEnvironmentSecretsWriter(
  client: HostClient<HostRpcRegistry>,
  canEdit: boolean,
): EnvironmentSecretsWriter {
  const capabilities = useSecretsCloudQuery({
    client,
    keyOf: settingsDetailsQueryKeys.secretCapabilities,
    read: readSecretsCapabilities,
    enabled: true,
  });
  const { query, canAsk } = capabilities;
  const environmentKeys =
    canAsk &&
    query.status === "success" &&
    query.data?.environmentSecretsWrite === true;
  return {
    environmentKeys,
    enabled: canEdit && environmentKeys,
    waiting:
      canAsk &&
      query.status === "pending" &&
      (query.fetchStatus !== "idle" || capabilities.naming),
    networkPolicy: query.data?.networkPolicy ?? null,
  };
}

export interface EnvironmentSecretsForm {
  /**
   * Each key's access from the last read that succeeded, kept through a later
   * failure because a key's mode never changes; `null` until a read succeeds.
   * A key with no entry has no known mode.
   */
  readonly accessById: ReadonlyMap<string, SecretAccessFields> | null;
  readonly accessFailed: boolean;
  /**
   * A read is in flight or the latest one failed: limits and revisions may be
   * stale, so Domain limits cannot be saved or retried until a read succeeds.
   */
  readonly accessStale: boolean;
  /** Asks nothing while the read is off. Its identity never changes. */
  readonly refreshAccess: () => void;
}

/**
 * `listStamp` names the released list's ids and update stamps. When it moves
 * (a create through either form, a limits edit, a replace or a removal, here
 * or by another editor) the access read is asked again. A read remembers the
 * stamp it started under: one the list overtook while it ran (TanStack joins
 * a first read that has no data yet) is followed by one more read. The read
 * runs while `enabled`: the page chose this form and the viewer may edit.
 */
export function useEnvironmentSecretsForm(
  client: HostClient<HostRpcRegistry>,
  enabled: boolean,
  listStamp: string,
): EnvironmentSecretsForm {
  const queryClient = useQueryClient();
  const latestStamp = useRef(listStamp);
  const readStamp = useRef<string | null>(null);
  const accessList = useSecretsCloudQuery({
    client,
    keyOf: settingsDetailsQueryKeys.secretAccessList,
    read: (cloud, environmentId) => {
      readStamp.current = latestStamp.current;
      return readAccessFields(cloud, environmentId);
    },
    enabled,
  });
  const { environmentId, query: access } = accessList;
  // A manual refetch overrides a disabled query, so the stamp effect checks
  // `isEnabled` first.
  const { refetch, isFetching, isEnabled } = access;
  // Through the cache, which skips a read that is off, so that turning the
  // read on does not move the page's Retry.
  const refreshAccess = useCallback((): void => {
    if (environmentId === null) return;
    void queryClient.refetchQueries({
      queryKey: settingsDetailsQueryKeys.secretAccessListsOf(environmentId),
      type: "active",
    });
  }, [queryClient, environmentId]);
  useEffect(() => {
    latestStamp.current = listStamp;
    if (!isEnabled || isFetching || readStamp.current === listStamp) return;
    // Recorded before asking, so an attempt that fails before its read
    // starts cannot ask again for the same stamp.
    readStamp.current = listStamp;
    void refetch();
  }, [isEnabled, isFetching, listStamp, refetch]);
  return {
    accessById: access.data ?? null,
    accessFailed: enabled && access.isError,
    accessStale: access.isFetching || access.isError,
    refreshAccess,
  };
}

/**
 * A Secrets press: its own sign-in and an `invalid` refusal as an outcome. The
 * answer settles the press; the computers and the list catch up after it, so
 * a slow or failed refresh never holds Applying or touches the answer.
 */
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
          try {
            return await refusedWhenInvalid(() =>
              input.write(cloud, envId, variables),
            );
          } catch (error) {
            throw environmentCloudHostError(
              "environment.secrets.create",
              error,
            );
          } finally {
            // The fresh access read starts with the answer, so limits and
            // Retry wait for it rather than send what the write replaced.
            void queryClient
              .invalidateQueries({
                queryKey: settingsDetailsQueryKeys.secretAccessListsOf(envId),
              })
              .catch(ignoreError);
            void handOver(envId)
              .catch(ignoreError)
              .then(() => invalidateEnvironmentReads(queryClient, SECRET_READS))
              .catch(ignoreError);
          }
        },
      ),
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
      if (result.outcome === "created") {
        return {
          kind: "created",
          secretId: result.body.secretId,
          delivery: result.body.delivery,
        };
      }
      const taken = result.body;
      return {
        kind: "taken",
        environmentKey:
          taken.accessMode === "environment"
            ? { secretId: taken.secretId, versionId: taken.versionId }
            : null,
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
        accessRevision: input.accessRevision,
        destinationPatterns: [...input.destinationPatterns],
      });
      return result.outcome === "stale"
        ? { kind: "conflict", conflict: result.body }
        : { kind: "saved", delivery: result.body.delivery };
    },
  });
}
