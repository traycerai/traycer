import { useMemo } from "react";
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
  environmentSecretsWriteEnabled,
  isSandboxSecretsCapabilitiesV2,
  listSecretsWithScopedMetadataIfPresent,
  putSecretAccess,
  readSecretAccess,
  readSecretsCapabilitiesIfPresent,
} from "@traycer-clients/shared/environment/configuration-secrets-broker";
import {
  type SandboxSecretAccessResponse,
  type SandboxSecretAccessStatus,
  type SandboxSecretEnvironmentRule,
  type SandboxSecretScopedRow,
  type SandboxSecretValueCreateRequest,
  type SandboxSecretValueCreateResponse,
  type SandboxSecretsCapabilitiesResponse,
} from "@traycer/protocol/host/sandbox-secrets-human-routes";
import {
  EnvironmentCloudError,
  SETTINGS_REFUSED_MESSAGE,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { EnvironmentHostRecordV12 } from "@traycer/protocol/host/environment/contracts";
import { hostNameFromLabel } from "@/hooks/agent/use-host-reachability";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { environmentReadData } from "@/hooks/environment/environment-read-data";
import { useConfigurationHostListQuery } from "@/hooks/environment/use-configuration-host-list-query";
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
import type { AuthService } from "@/lib/auth/auth-service";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { SECRET_READS } from "@/lib/environment/delta-fed-reads";
import { environmentCloudHostError } from "@/lib/environment/environment-cloud-calls";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { stampHostRpcMethod } from "@/lib/host-rpc-policy/host-method-policy-table";
import { getConditionPollEpisodeCoordinator } from "@/lib/query/condition-poll-episode-coordinator";
import { withHostQueryErrorBoundary } from "@/lib/query/host-query-error-boundary";
import {
  settingsDetailsMutationKeys,
  settingsDetailsQueryKeys,
} from "@/lib/query-keys/settings-details-query-keys";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";

export type SecretAccessMode = SandboxSecretAccessResponse["accessMode"];

export type SecretAccessStatus = SandboxSecretAccessStatus;

export interface SecretApprovedCoverageRule {
  readonly templateId: string;
  readonly templateRevision: number;
  readonly name: string;
  readonly hostId: string;
  readonly sandboxLabel: string;
  readonly destinations: readonly string[];
}

export interface EnvironmentSecretsNetworkPolicyView {
  readonly mode: "warn" | "enforce";
  readonly allow: readonly string[];
}

export interface SecretsCapabilitiesView {
  readonly supported: boolean;
  /** Legacy name/value create and inline replace. */
  readonly twoFieldValues: boolean;
  readonly scopedAccess: boolean;
  readonly domainPatterns: boolean;
  readonly environmentSecrets: boolean;
  /** Inline add and scoped rows when legacy values or environment create are enabled. */
  readonly inlineEditorUx: boolean;
  readonly networkPolicy: EnvironmentSecretsNetworkPolicyView | null;
  readonly approvedRules: readonly SecretApprovedCoverageRule[];
}

export interface SecretScopedHolder {
  readonly hostId: string;
  readonly name: string | null;
}

export interface SecretScopedRowMetadata {
  readonly secretId: string;
  readonly accessMode: SecretAccessMode;
  readonly accessRevision: number;
  readonly destinationPatterns: readonly string[];
  readonly heldBy: readonly SecretScopedHolder[];
  /** Primary scoped binding when the wire names one host; never the only holder. */
  readonly hostId: string | null;
  readonly hostName: string | null;
  /** Null when the list omits projection (fixed rows) or status is not yet known. */
  readonly status: SecretAccessStatus | null;
}

export interface SecretAccessView {
  readonly secretId: string;
  readonly versionId: string;
  readonly accessMode: SecretAccessMode;
  readonly accessRevision: number;
  readonly editable: boolean;
  readonly status: SecretAccessStatus;
  readonly heldBy: readonly SecretScopedHolder[];
  readonly hostId: string | null;
  readonly hostName: string | null;
  readonly patterns: readonly string[];
}

export interface EnvironmentSandboxOption {
  readonly hostId: string;
  readonly label: string;
}

export type SecretValueCreateMode = "environment" | "legacy";

export interface SecretValueCreateDispatchInput {
  readonly name: string;
  readonly value: string;
  readonly operationId: string;
  readonly templateId: string | null;
  readonly templateRevision: number | null;
  readonly patterns: readonly string[];
  readonly createMode: SecretValueCreateMode;
}

export type SecretValueCreateOutcome =
  | {
      readonly kind: "created";
      readonly secretId: string;
      readonly versionId: string;
      readonly accessRevision: number;
      readonly accessMode: SecretAccessMode;
      readonly status: SecretAccessStatus;
      readonly hostId: string | null;
      readonly hostName: string | null;
      readonly patterns: readonly string[];
    }
  | {
      readonly kind: "duplicate";
      readonly message: string;
      readonly existingSecretId: string | null;
      readonly existingVersionId: string | null;
    }
  | {
      readonly kind: "refused";
      readonly code: string;
      readonly message: string;
    };

export interface SecretAccessSaveInput {
  readonly secretId: string;
  readonly versionId: string;
  readonly accessRevision: number;
  readonly hostId: string | null;
  readonly patterns: readonly string[];
  readonly operationId: string;
  readonly environmentPolicy: boolean;
}

export type SecretAccessSaveOutcome =
  | {
      readonly kind: "saved";
      readonly access: SecretAccessView;
    }
  | {
      readonly kind: "conflict";
      readonly code: string;
      readonly message: string;
      readonly current: SecretAccessView | null;
    }
  | {
      readonly kind: "refused";
      readonly code: string;
      readonly message: string;
    };

export const UNSUPPORTED_SECRETS_CAPABILITIES: SecretsCapabilitiesView = {
  supported: false,
  twoFieldValues: false,
  scopedAccess: false,
  domainPatterns: false,
  environmentSecrets: false,
  inlineEditorUx: false,
  networkPolicy: null,
  approvedRules: [],
};

const EMPTY_HOST_ROWS: readonly EnvironmentHostRecordV12[] = [];

function requireEnvironmentId(environmentId: string | null): string {
  if (environmentId === null || environmentId.length === 0) {
    throw new EnvironmentCloudError("invalid", SETTINGS_REFUSED_MESSAGE);
  }
  return environmentId;
}

function cloudInvalidMessage(error: unknown): string | null {
  if (error instanceof EnvironmentCloudError && error.kind === "invalid") {
    return error.message;
  }
  return null;
}

function approvedRuleOf(
  rule: SandboxSecretEnvironmentRule,
): SecretApprovedCoverageRule {
  return {
    templateId: rule.templateId,
    templateRevision: rule.revision,
    name: rule.name,
    hostId: rule.hostId,
    sandboxLabel: rule.hostName ?? rule.hostId,
    destinations: rule.patterns,
  };
}

function capabilitiesViewOf(
  caps: SandboxSecretsCapabilitiesResponse,
): SecretsCapabilitiesView {
  const environmentSecrets = environmentSecretsWriteEnabled(caps);
  if (!caps.values && !environmentSecrets) {
    return UNSUPPORTED_SECRETS_CAPABILITIES;
  }
  const networkPolicy =
    isSandboxSecretsCapabilitiesV2(caps) && caps.networkPolicy !== null
      ? {
          mode: caps.networkPolicy.mode,
          allow: caps.networkPolicy.allow,
        }
      : null;
  return {
    supported: true,
    twoFieldValues: caps.values,
    scopedAccess: caps.scopedAccess,
    domainPatterns: caps.domainPatterns,
    environmentSecrets,
    inlineEditorUx: caps.values || environmentSecrets,
    networkPolicy,
    approvedRules: caps.rules.map(approvedRuleOf),
  };
}

export function secretsCapabilitiesViewOf(
  caps: SandboxSecretsCapabilitiesResponse,
): SecretsCapabilitiesView {
  return capabilitiesViewOf(caps);
}

function holdersOf(
  heldBy: SandboxSecretScopedRow["heldBy"],
): readonly SecretScopedHolder[] {
  return heldBy.map((holder): SecretScopedHolder => ({
    hostId: holder.hostId,
    name: holder.name,
  }));
}

/**
 * The one sandbox a scoped binding names. An environment secret reaches every
 * sandbox in its environment, so no holder of it is its primary sandbox.
 */
function primaryHolderOf(
  accessMode: SecretAccessMode,
  heldBy: readonly SecretScopedHolder[],
  hostId: string | null,
  hostName: string | null,
): { readonly hostId: string | null; readonly hostName: string | null } {
  if (accessMode === "environment") {
    return { hostId: null, hostName: null };
  }
  if (hostId !== null) {
    const named = heldBy.find((holder) => holder.hostId === hostId);
    return {
      hostId,
      hostName: hostName ?? named?.name ?? null,
    };
  }
  const first = heldBy.at(0);
  if (first === undefined) {
    return { hostId: null, hostName: null };
  }
  return { hostId: first.hostId, hostName: first.name };
}

function listScopedStatusOf(
  row: SandboxSecretScopedRow,
): SecretAccessStatus | null {
  if (row.scopedStatus !== null) {
    return row.scopedStatus;
  }
  if (row.accessMode === "fixed" || row.accessMode === "environment") {
    return row.scopedStatus;
  }
  if (row.accessMode === "deferred" || row.destinationPatterns.length === 0) {
    return "saved_only";
  }
  return null;
}

function accessViewOf(access: SandboxSecretAccessResponse): SecretAccessView {
  const heldBy = holdersOf(access.heldBy);
  const primary = primaryHolderOf(
    access.accessMode,
    heldBy,
    access.hostId,
    access.hostName,
  );
  return {
    secretId: access.secretId,
    versionId: access.versionId,
    accessMode: access.accessMode,
    accessRevision: access.accessRevision,
    editable: access.editable,
    status: access.status,
    heldBy,
    hostId: primary.hostId,
    hostName: primary.hostName,
    patterns: access.patterns,
  };
}

function scopedRowOf(row: SandboxSecretScopedRow): SecretScopedRowMetadata {
  const heldBy = holdersOf(row.heldBy);
  const primary = primaryHolderOf(row.accessMode, heldBy, null, null);
  return {
    secretId: row.id,
    accessMode: row.accessMode,
    accessRevision: row.accessRevision,
    destinationPatterns: row.destinationPatterns,
    heldBy,
    hostId: primary.hostId,
    hostName: primary.hostName,
    status: listScopedStatusOf(row),
  };
}

function valueCreateRequestOf(
  caps: SandboxSecretsCapabilitiesResponse,
  input: SecretValueCreateDispatchInput,
): SandboxSecretValueCreateRequest | null {
  if (input.createMode === "environment") {
    if (!environmentSecretsWriteEnabled(caps)) {
      return null;
    }
    return {
      accessMode: "environment",
      name: input.name,
      value: input.value,
      operationId: input.operationId,
      patterns: [...input.patterns],
    };
  }
  if (!caps.values) {
    return null;
  }
  return {
    name: input.name,
    value: input.value,
    operationId: input.operationId,
    templateId: input.templateId ?? undefined,
    templateRevision: input.templateRevision ?? undefined,
  };
}

function createdOutcomeOf(
  body: SandboxSecretValueCreateResponse,
): SecretValueCreateOutcome {
  return {
    kind: "created",
    secretId: body.secretId,
    versionId: body.versionId,
    accessRevision: body.accessRevision,
    accessMode: body.accessMode,
    status: body.status,
    hostId: body.hostId,
    hostName: body.hostName,
    patterns: body.patterns,
  };
}

async function fetchSecretsCapabilities(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<SecretsCapabilitiesView> {
  const caps = await readSecretsCapabilitiesIfPresent(cloud, environmentId);
  if (caps === null) {
    return UNSUPPORTED_SECRETS_CAPABILITIES;
  }
  return capabilitiesViewOf(caps);
}

async function fetchScopedMetadataList(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<ReadonlyMap<string, SecretScopedRowMetadata>> {
  const list = await listSecretsWithScopedMetadataIfPresent(
    cloud,
    environmentId,
  );
  const map = new Map<string, SecretScopedRowMetadata>();
  if (list === null) {
    return map;
  }
  for (const row of list.secrets) {
    const metadata = scopedRowOf(row);
    map.set(metadata.secretId, metadata);
  }
  return map;
}

async function fetchSecretAccess(
  cloud: EnvironmentCloud,
  environmentId: string,
  secretId: string,
): Promise<SecretAccessView> {
  const access = await readSecretAccess(cloud, environmentId, secretId);
  return accessViewOf(access);
}

async function postSecretValue(
  cloud: EnvironmentCloud,
  environmentId: string,
  input: SecretValueCreateDispatchInput,
): Promise<SecretValueCreateOutcome> {
  try {
    const caps = await readSecretsCapabilitiesIfPresent(cloud, environmentId);
    if (caps === null) {
      return {
        kind: "refused",
        code: "unavailable",
        message: SETTINGS_REFUSED_MESSAGE,
      };
    }
    const request = valueCreateRequestOf(caps, input);
    if (request === null) {
      return {
        kind: "refused",
        code: "capability_mismatch",
        message: SETTINGS_REFUSED_MESSAGE,
      };
    }
    const result = await createSecretValue(cloud, environmentId, request);
    if (result.outcome === "name_taken") {
      return {
        kind: "duplicate",
        message: result.body.message,
        existingSecretId: result.body.secretId,
        existingVersionId: result.body.versionId,
      };
    }
    return createdOutcomeOf(result.body);
  } catch (error) {
    const message = cloudInvalidMessage(error);
    if (message !== null) {
      return {
        kind: "refused",
        code: "invalid",
        message,
      };
    }
    throw error;
  }
}

async function saveSecretAccess(
  cloud: EnvironmentCloud,
  environmentId: string,
  input: SecretAccessSaveInput,
): Promise<SecretAccessSaveOutcome> {
  try {
    const putBody = input.environmentPolicy
      ? {
          accessMode: "environment" as const,
          operationId: input.operationId,
          versionId: input.versionId,
          accessRevision: input.accessRevision,
          hostId: null,
          patterns: [...input.patterns],
        }
      : {
          operationId: input.operationId,
          versionId: input.versionId,
          accessRevision: input.accessRevision,
          hostId: input.hostId,
          patterns: [...input.patterns],
        };
    const result = await putSecretAccess(
      cloud,
      environmentId,
      input.secretId,
      putBody,
    );
    if (result.outcome === "stale") {
      return {
        kind: "conflict",
        code: result.body.code,
        message: result.body.message,
        current: accessViewOf(result.body.access),
      };
    }
    return {
      kind: "saved",
      access: accessViewOf(result.body.access),
    };
  } catch (error) {
    const message = cloudInvalidMessage(error);
    if (message !== null) {
      return {
        kind: "refused",
        code: "invalid",
        message,
      };
    }
    throw error;
  }
}

/**
 * One secret's access read, shared by the query and the save's cache write.
 * `auth` is the sign-in the read goes through; the app's key hash keys it by
 * instance.
 */
function secretAccessQueryKey(
  auth: AuthService | null,
  environmentId: string | null,
  secretId: string,
  viewerId: string,
) {
  return [
    ...settingsDetailsQueryKeys.secretAccess(
      environmentId ?? "",
      secretId,
      viewerId,
    ),
    auth,
    ENVIRONMENT_CLOUD_QUERY_SCOPE,
  ] as const;
}

async function invalidateScopedSecretQueries(
  queryClient: QueryClient,
): Promise<void> {
  await Promise.all([
    invalidateEnvironmentReads(queryClient, SECRET_READS),
    queryClient.invalidateQueries({
      predicate: (query) => {
        const first = query.queryKey[0];
        return (
          first === "settings-secrets-scoped-list" ||
          first === "settings-secrets-access" ||
          first === "settings-secrets-capabilities"
        );
      },
    }),
  ]);
}

export function useEnvironmentSecretsCapabilitiesQuery(
  client: HostClient<HostRpcRegistry>,
): UseQueryResult<SecretsCapabilitiesView, HostRpcError> {
  const poolClient = usePoolTierHostClient(client);
  const { environmentId, resolved } = useSecretsEnvironment(poolClient);
  const auth = useHostBinding()?.auth ?? null;
  const viewerId = useCloudChatViewerId();
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  return useQuery<SecretsCapabilitiesView, HostRpcError>(
    queryOptions<SecretsCapabilitiesView, HostRpcError>({
      queryKey: [
        ...settingsDetailsQueryKeys.secretCapabilities(
          environmentId ?? "",
          viewerId,
        ),
        auth,
        ENVIRONMENT_CLOUD_QUERY_SCOPE,
      ],
      meta: {
        ...stampHostRpcMethod(undefined, "environment.secrets.list"),
        ...signInReadMeta(viewerId, null),
      },
      queryFn: () =>
        withHostQueryErrorBoundary("environment.secrets.list", async () => {
          cloudVerdictPreflight("environment.secrets.list")();
          if (auth === null) {
            throw hostClientUnavailableError("environment.secrets.list");
          }
          try {
            return await fetchSecretsCapabilities(
              auth.environmentCloud(),
              requireEnvironmentId(environmentId),
            );
          } catch (error) {
            throw environmentCloudHostError("environment.secrets.list", error);
          }
        }),
      enabled:
        resolved &&
        environmentId !== null &&
        auth !== null &&
        viewerId.length > 0 &&
        authorized,
    }),
  );
}

export function useEnvironmentSecretsScopedMetadataQuery(
  client: HostClient<HostRpcRegistry>,
  enabled: boolean,
): UseQueryResult<ReadonlyMap<string, SecretScopedRowMetadata>, HostRpcError> {
  const poolClient = usePoolTierHostClient(client);
  const { environmentId, resolved } = useSecretsEnvironment(poolClient);
  const auth = useHostBinding()?.auth ?? null;
  const viewerId = useCloudChatViewerId();
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const queryClient = useQueryClient();
  const polling = getConditionPollEpisodeCoordinator(
    queryClient,
  ).pollOptionsFor("environment.secrets.list", true);
  return useQuery<ReadonlyMap<string, SecretScopedRowMetadata>, HostRpcError>(
    queryOptions<ReadonlyMap<string, SecretScopedRowMetadata>, HostRpcError>({
      ...polling,
      queryKey: [
        ...settingsDetailsQueryKeys.secretScopedList(
          environmentId ?? "",
          viewerId,
        ),
        auth,
        ENVIRONMENT_CLOUD_QUERY_SCOPE,
      ],
      meta: {
        ...stampHostRpcMethod(undefined, "environment.secrets.list"),
        ...signInReadMeta(viewerId, null),
      },
      queryFn: () =>
        withHostQueryErrorBoundary("environment.secrets.list", async () => {
          cloudVerdictPreflight("environment.secrets.list")();
          if (auth === null) {
            throw hostClientUnavailableError("environment.secrets.list");
          }
          try {
            return await fetchScopedMetadataList(
              auth.environmentCloud(),
              requireEnvironmentId(environmentId),
            );
          } catch (error) {
            throw environmentCloudHostError("environment.secrets.list", error);
          }
        }),
      enabled:
        enabled &&
        resolved &&
        environmentId !== null &&
        auth !== null &&
        viewerId.length > 0 &&
        authorized,
    }),
  );
}

export function useEnvironmentSecretAccessQuery(args: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly secretId: string;
  readonly enabled: boolean;
  readonly poll: boolean;
}): UseQueryResult<SecretAccessView, HostRpcError> {
  const poolClient = usePoolTierHostClient(args.client);
  const { environmentId, resolved } = useSecretsEnvironment(poolClient);
  const auth = useHostBinding()?.auth ?? null;
  const viewerId = useCloudChatViewerId();
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const queryClient = useQueryClient();
  const polling = getConditionPollEpisodeCoordinator(
    queryClient,
  ).pollOptionsFor("environment.secrets.rotation", args.poll);
  return useQuery<SecretAccessView, HostRpcError>(
    queryOptions<SecretAccessView, HostRpcError>({
      ...polling,
      queryKey: secretAccessQueryKey(
        auth,
        environmentId,
        args.secretId,
        viewerId,
      ),
      meta: {
        ...stampHostRpcMethod(undefined, "environment.secrets.rotation"),
        ...signInReadMeta(viewerId, null),
      },
      queryFn: () =>
        withHostQueryErrorBoundary("environment.secrets.rotation", async () => {
          cloudVerdictPreflight("environment.secrets.rotation")();
          if (auth === null) {
            throw hostClientUnavailableError("environment.secrets.rotation");
          }
          try {
            return await fetchSecretAccess(
              auth.environmentCloud(),
              requireEnvironmentId(environmentId),
              args.secretId,
            );
          } catch (error) {
            throw environmentCloudHostError(
              "environment.secrets.rotation",
              error,
            );
          }
        }),
      enabled:
        args.enabled &&
        resolved &&
        environmentId !== null &&
        auth !== null &&
        viewerId.length > 0 &&
        authorized,
    }),
  );
}

export function useEnvironmentSandboxes(
  client: HostClient<HostRpcRegistry>,
  enabled: boolean,
): {
  readonly sandboxes: readonly EnvironmentSandboxOption[];
  readonly sandboxLabelById: (hostId: string | null) => string | null;
  readonly isPending: boolean;
} {
  const poolClient = usePoolTierHostClient(client);
  const { environmentId, resolved } = useSecretsEnvironment(poolClient);
  const hostsQuery = useConfigurationHostListQuery({
    environmentId: environmentId ?? "",
    enabled: enabled && resolved && environmentId !== null,
    poll: false,
  });
  const rows = environmentReadData(hostsQuery)?.hosts ?? EMPTY_HOST_ROWS;
  const sandboxes = useMemo((): readonly EnvironmentSandboxOption[] => {
    return rows
      .filter((row) => row.kind === "sandbox")
      .map((row) => ({
        hostId: row.hostId,
        label: hostNameFromLabel(row.hostLabel, row.hostId),
      }));
  }, [rows]);
  const labelMap = useMemo((): ReadonlyMap<string, string> => {
    return new Map(
      rows.map((row) => [
        row.hostId,
        hostNameFromLabel(row.hostLabel, row.hostId),
      ]),
    );
  }, [rows]);
  return {
    sandboxes,
    sandboxLabelById: (hostId: string | null): string | null =>
      hostId === null ? null : (labelMap.get(hostId) ?? null),
    isPending: hostsQuery.isPending,
  };
}

export function useEnvironmentSecretValueCreateMutation(
  client: HostClient<HostRpcRegistry>,
  readInput: () => SecretValueCreateDispatchInput,
): UseMutationResult<SecretValueCreateOutcome, HostRpcError, void> {
  const poolClient = usePoolTierHostClient(client);
  const { environmentId } = useSecretsEnvironment(poolClient);
  const press = useCloudSavePress();
  const handOver = useEnvironmentHandOver();
  const queryClient = useQueryClient();
  return usePressCapturedMutation<
    SecretValueCreateOutcome,
    HostRpcError,
    void,
    PressedCloudSave
  >(() => press(null), {
    mutationKey: settingsDetailsMutationKeys.secretValueCreate(),
    mutationFn: (_variables, pressed) =>
      onPressedSignIn(
        pressed,
        "environment.secrets",
        "Couldn't save this secret.",
        async (cloud) => {
          cloudVerdictPreflight("environment.secrets.create")();
          if (cloud === null) {
            throw hostClientUnavailableError("environment.secrets.create");
          }
          const envId = requireEnvironmentId(environmentId);
          let outcome: SecretValueCreateOutcome;
          try {
            outcome = await postSecretValue(cloud, envId, readInput());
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
    onSuccess: (outcome) => {
      if (outcome.kind === "created") {
        void invalidateScopedSecretQueries(queryClient);
      }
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
  const poolClient = usePoolTierHostClient(client);
  const { environmentId } = useSecretsEnvironment(poolClient);
  const press = useCloudSavePress();
  const handOver = useEnvironmentHandOver();
  const queryClient = useQueryClient();
  const viewerId = useCloudChatViewerId();
  const auth = useHostBinding()?.auth ?? null;
  return usePressCapturedMutation<
    SecretAccessSaveOutcome,
    HostRpcError,
    SecretAccessSaveInput,
    PressedCloudSave
  >(() => press(null), {
    mutationKey: settingsDetailsMutationKeys.secretAccessSave(),
    mutationFn: (input, pressed) =>
      onPressedSignIn(
        pressed,
        "environment.secrets",
        "Couldn't save access.",
        async (cloud) => {
          cloudVerdictPreflight("environment.secrets.create")();
          if (cloud === null) {
            throw hostClientUnavailableError("environment.secrets.create");
          }
          const envId = requireEnvironmentId(environmentId);
          let outcome: SecretAccessSaveOutcome;
          try {
            outcome = await saveSecretAccess(cloud, envId, input);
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
    onSuccess: (outcome, variables) => {
      const cacheKey = secretAccessQueryKey(
        auth,
        environmentId,
        variables.secretId,
        viewerId,
      );
      if (outcome.kind === "saved") {
        queryClient.setQueryData<SecretAccessView>(cacheKey, outcome.access);
      } else if (outcome.kind === "conflict" && outcome.current !== null) {
        queryClient.setQueryData<SecretAccessView>(cacheKey, outcome.current);
      }
      void invalidateScopedSecretQueries(queryClient);
    },
  });
}
