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
  type SecretsCapabilitiesAnswer,
} from "@traycer-clients/shared/environment/configuration-secrets-broker";
import {
  replaceSecretValue,
  type AuthnSecretsReplaceValueResponse,
  type SecretsList,
} from "@traycer-clients/shared/environment/configuration-secrets";
import type {
  SandboxSecretAccessConflict,
  SandboxSecretAccessMode,
  SandboxSecretDelivery,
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
import {
  useCanEditConfigurationNow,
  useLiveFlag,
} from "@/components/settings/environment/configuration-source";
import {
  isEnvironmentListedSecret,
  isManagedGithubSecret,
} from "@/components/settings/secrets/listed-secrets";
import { useSecretsListNow } from "@/hooks/environment/team/use-secrets-query";
import type { AddressedEnvironment } from "@/hooks/environment/use-addressed-environment";
import { useSecretsEnvironment } from "@/hooks/environment/use-environment-secrets-calls";
import { hostClientUnavailableError } from "@/hooks/host/use-host-query";
import { usePoolTierHostClient } from "@/hooks/host/use-pool-tier";
import type { SecretReplaceTarget } from "@/hooks/environment/team/use-secret-value-mutations";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { SECRET_KEY_REMOVED_LINE } from "@/lib/sandboxes/secret-change-refusal-copy";
import { ignoreError } from "@/lib/browser-view/ignore-error";
import { SECRET_READS } from "@/lib/environment/delta-fed-reads";
import type { SentSecretCreate } from "@/lib/environment/secret-creates-in-doubt";
import { askSecretsList } from "@/lib/environment/secrets-list-asks";
import {
  environmentCloudHostError,
  mayHaveLanded,
} from "@/lib/environment/environment-cloud-calls";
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

/** A row's access as the list's `include=access` read gives it. */
export interface SecretAccessFields {
  readonly accessMode: SandboxSecretAccessMode;
  readonly destinationPatterns: readonly string[];
  readonly accessRevision: number;
}

interface SecretValueCreateInput {
  readonly name: string;
  /** Names the typed value, which is only read at dispatch. */
  readonly valueId: symbol;
  readonly destinationPatterns: readonly string[];
}

function sentCreateOf(input: SecretValueCreateInput): SentSecretCreate {
  return {
    name: input.name,
    draft: input.valueId,
    limits: input.destinationPatterns,
  };
}

interface SecretRefused {
  readonly kind: "refused";
  readonly message: string;
}

export type SecretValueCreateOutcome =
  | {
      readonly kind: "created";
      readonly secretId: string;
      /** Null when its answer was lost and the list named the key. */
      readonly delivery: SandboxSecretDelivery | null;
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

interface SecretAccessSaveInput {
  readonly secretId: string;
  readonly accessRevision: number;
  readonly destinationPatterns: readonly string[];
}

type SecretAccessSaveOutcome =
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

export interface SecretsCloudRead<T> {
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

// `auth` is the sign-in the read goes through; the key hash keys it by instance.
function secretsCloudQueryKey(
  key: readonly unknown[],
  auth: unknown,
): readonly unknown[] {
  return [...key, auth, ENVIRONMENT_CLOUD_QUERY_SCOPE];
}

function useSecretsCloudQuery<T>(input: {
  /** The environment asked about; `resolved` is false while it is not known. */
  readonly environment: AddressedEnvironment;
  readonly keyOf: (
    environmentId: string,
    viewerId: string,
  ) => readonly unknown[];
  /** `previous` is this key's last answer, kept through failures. */
  readonly read: (
    cloud: EnvironmentCloud,
    environmentId: string,
    previous: T | undefined,
  ) => Promise<T>;
  readonly enabled: boolean;
}): SecretsCloudRead<T> {
  const queryClient = useQueryClient();
  const { environmentId, resolved } = input.environment;
  const auth = useHostBinding()?.auth ?? null;
  const viewerId = useCloudChatViewerId();
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const canAsk = auth !== null && viewerId.length > 0 && authorized;
  const query = useQuery<T, HostRpcError>(
    queryOptions<T, HostRpcError>({
      queryKey: secretsCloudQueryKey(
        input.keyOf(environmentId ?? "", viewerId),
        auth,
      ),
      meta: {
        ...stampHostRpcMethod(undefined, SECRETS_READ_METHOD),
        ...signInReadMeta(viewerId, null),
      },
      queryFn: (context) =>
        withHostQueryErrorBoundary(SECRETS_READ_METHOD, async () => {
          cloudVerdictPreflight(SECRETS_READ_METHOD)();
          if (auth === null)
            throw hostClientUnavailableError(SECRETS_READ_METHOD);
          try {
            return await input.read(
              auth.environmentCloud(),
              requireEnvironmentId(environmentId),
              queryClient.getQueryData<T>(context.queryKey),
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
   * still ask: a session that cannot ask takes no cached answer. A viewer
   * learns it only from a server that says so whoever asks.
   */
  readonly environmentKeys: boolean;
  /**
   * This viewer may change keys: the live role allows it and the server's
   * last answer did not refuse this viewer. A stale role that still reads as
   * an editor gets nothing the server refused.
   */
  readonly enabled: boolean;
  /**
   * No answer has arrived for this viewer and environment, and this session
   * can ask for one: the environment is still being named, or the first read
   * is in flight.
   */
  readonly waiting: boolean;
  /**
   * How many secrets one request may remove, by the last capabilities answer,
   * kept through a failed refresh; `null` where a server removes them one at
   * a time.
   */
  readonly bulkRemoveMax: number | null;
}

export interface SecretsCapabilities {
  /** This read's answer; `null` from a server with no capabilities read. */
  readonly answer: SecretsCapabilitiesAnswer | null;
  /**
   * The server's last explicit word for this sign-in, viewer and environment
   * refused this viewer the right to change keys.
   */
  readonly refused: boolean;
}

/**
 * Only a server that takes keys speaks to this viewer: it grants, or it
 * refuses on an environment that takes keys. Keys turned off for everyone,
 * a server that does not say, or no capabilities read at all keeps the last
 * explicit word: a writer's chosen form keeps its draft, and a refused
 * viewer stays refused.
 */
async function readCapabilities(
  cloud: EnvironmentCloud,
  environmentId: string,
  previous: SecretsCapabilities | undefined,
): Promise<SecretsCapabilities> {
  const answer = await readSecretsCapabilities(cloud, environmentId);
  if (answer?.environmentSecretsWrite === true) {
    return { answer, refused: false };
  }
  if (answer?.environmentSecretsEnabled === true) {
    return { answer, refused: true };
  }
  return { answer, refused: previous?.refused === true };
}

/** What this person may save in the environment, by its own answer. */
export function useSecretsCapabilitiesOf(
  environment: AddressedEnvironment,
): SecretsCloudRead<SecretsCapabilities> {
  return useSecretsCloudQuery({
    environment,
    keyOf: settingsDetailsQueryKeys.secretCapabilities,
    read: readCapabilities,
    enabled: true,
  });
}

function useSecretsCapabilitiesRead(
  client: HostClient<HostRpcRegistry>,
): SecretsCloudRead<SecretsCapabilities> {
  return useSecretsCapabilitiesOf(
    useSecretsEnvironment(usePoolTierHostClient(client)),
  );
}

function bulkRemoveMaxOf(
  capabilities: SecretsCapabilities | undefined,
): number | null {
  return capabilities?.answer?.bulkRemove?.max ?? null;
}

/**
 * Only a capabilities read that succeeded turns the form on: a failed read,
 * or a failed refresh of a cached answer, keeps the released form, as does a
 * server with no capabilities read. The write gate is the server's last
 * explicit word on this viewer, whichever form was chosen.
 */
export function useEnvironmentSecretsWriter(
  client: HostClient<HostRpcRegistry>,
  canEdit: boolean,
): EnvironmentSecretsWriter {
  const { query, canAsk, naming } = useSecretsCapabilitiesRead(client);
  const answer =
    canAsk && query.status === "success" ? query.data.answer : null;
  return {
    environmentKeys:
      answer?.environmentSecretsWrite === true ||
      answer?.environmentSecretsEnabled === true,
    enabled: canEdit && !(canAsk && query.data?.refused === true),
    waiting:
      canAsk &&
      query.status === "pending" &&
      (query.fetchStatus !== "idle" || naming),
    bulkRemoveMax: canAsk ? bulkRemoveMaxOf(query.data) : null,
  };
}

/**
 * A promotion to editor asks for capabilities again: the last answer was read
 * under the old role, and its refusal holds until the new one arrives. One
 * caller per page owns this, so a promotion sends one read. A first read
 * still out was asked under the old role, and a refetch would only join it:
 * the new read follows its answer, for a promotion still in force on a page
 * still open.
 */
export function useSecretsCapabilitiesAfterPromotion(
  client: HostClient<HostRpcRegistry>,
  canEdit: boolean,
): void {
  const { query, canAsk, naming } = useSecretsCapabilitiesRead(client);
  const { refetch } = query;
  const firstReadOut =
    query.data === undefined && query.fetchStatus === "fetching";
  const editorBefore = useRef(canEdit);
  // Each role change ends the promotion before it; unmounting reads false.
  const roleChanges = useRef(0);
  const editorNow = useLiveFlag(canEdit);
  useEffect(() => {
    if (canEdit !== editorBefore.current) roleChanges.current += 1;
    const promoted = canEdit && !editorBefore.current;
    editorBefore.current = canEdit;
    if (!promoted || !canAsk || naming) return;
    if (!firstReadOut) {
      void refetch();
      return;
    }
    const promotion = roleChanges.current;
    void refetch().then(() => {
      if (editorNow() && roleChanges.current === promotion) void refetch();
    });
  }, [canEdit, canAsk, naming, refetch, firstReadOut, editorNow]);
}

/**
 * The writer's `enabled` as it is at dispatch, for the environment a write
 * names then: the live role, and the server's last explicit word on this
 * viewer. A write that names no environment has no answer to consult.
 * False once unmounted.
 */
export function useSecretsMayWriteNow(): (
  environmentId: string | null,
) => boolean {
  const queryClient = useQueryClient();
  const auth = useHostBinding()?.auth ?? null;
  const viewerId = useCloudChatViewerId();
  const mayEditNow = useCanEditConfigurationNow();
  return useCallback(
    (environmentId: string | null) =>
      mayEditNow() &&
      (environmentId === null ||
        queryClient.getQueryData<SecretsCapabilities>(
          secretsCloudQueryKey(
            settingsDetailsQueryKeys.secretCapabilities(
              environmentId,
              viewerId,
            ),
            auth,
          ),
        )?.refused !== true),
    [queryClient, auth, viewerId, mayEditNow],
  );
}

interface EnvironmentSecretsForm {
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
 * runs while `enabled`: the page chose this form.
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
    environment: useSecretsEnvironment(usePoolTierHostClient(client)),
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
 * What an answer leaves to catch up on: a write, which the computers and the
 * list follow; a lost answer the list was already asked about, which the
 * computers and the access read follow; a conflict, which only the access
 * read follows; or nothing, when the answer proves nothing was written.
 */
type SecretWriteEffect = "wrote" | "listed" | "conflict" | "nothing";

/**
 * A Secrets press: its own sign-in and an `invalid` refusal as an outcome. The
 * answer settles the press; the computers and the list catch up after it, each
 * on its own, so a slow or failed refresh never holds Applying or touches the
 * answer. A failure that may have landed is followed as a write; with a
 * `settle`, the list is asked first and may say what it did. Nothing is
 * sent once the press's owner has unmounted or lost the right to change keys,
 * by role or by the server's answer, however soon after the press.
 */
function useSecretsCloudWrite<TInput, TOutcome>(input: {
  /** The environment the save goes to; with `null` it is refused, unsent. */
  readonly environmentId: string | null;
  readonly mutationKey: readonly unknown[];
  readonly failedText: string;
  readonly write: (
    cloud: EnvironmentCloud,
    environmentId: string,
    variables: TInput,
  ) => Promise<TOutcome | SecretRefused>;
  readonly effect: (outcome: TOutcome | SecretRefused) => SecretWriteEffect;
  /**
   * The outcome of a write whose answer was lost, from the list read after it
   * and the one its press was made on; null when they don't say. Null for a
   * write the list can't settle.
   */
  readonly settle:
    | ((
        environmentId: string,
        variables: TInput,
        before: SecretsList | null,
        now: SecretsList,
      ) => TOutcome | null)
    | null;
}): UseMutationResult<TOutcome | SecretRefused, HostRpcError, TInput> {
  const press = useCloudSavePress();
  const handOver = useEnvironmentHandOver();
  const queryClient = useQueryClient();
  const listNow = useSecretsListNow();
  const mayWriteNow = useSecretsMayWriteNow();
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
          const envId = requireEnvironmentId(input.environmentId);
          if (!mayWriteNow(envId)) throw new Error(input.failedText);
          const before = listNow.lastRead(envId);
          let effect: SecretWriteEffect = "wrote";
          try {
            const outcome = await refusedWhenInvalid(() =>
              input.write(cloud, envId, variables),
            );
            effect = input.effect(outcome);
            return outcome;
          } catch (error) {
            const unconfirmed = mayHaveLanded(error);
            if (!unconfirmed) effect = "nothing";
            if (input.settle !== null && unconfirmed) {
              const answer = await listNow.readNow(envId, () =>
                askSecretsList(cloud, envId),
              );
              if (answer !== null) effect = "listed";
              const now = answer ?? listNow.lastRead(envId);
              if (now !== null) {
                const settled = input.settle(envId, variables, before, now);
                if (settled !== null) return settled;
              }
            }
            throw environmentCloudHostError(
              "environment.secrets.create",
              error,
            );
          } finally {
            // The fresh reads start with the answer, so limits and Retry wait
            // for the access read rather than send what the write replaced.
            if (effect !== "nothing") {
              void queryClient
                .invalidateQueries({
                  queryKey: settingsDetailsQueryKeys.secretAccessListsOf(envId),
                })
                .catch(ignoreError);
            }
            if (effect === "wrote") {
              void invalidateEnvironmentReads(queryClient, SECRET_READS).catch(
                ignoreError,
              );
            }
            if (effect === "wrote" || effect === "listed") {
              void handOver(envId).catch(ignoreError);
            }
          }
        },
      ),
  });
}

/** The value is read at dispatch, never held in the mutation's variables. */
export function useEnvironmentSecretValueCreateMutation(
  environmentId: string | null,
  readValue: () => string,
): UseMutationResult<
  SecretValueCreateOutcome,
  HostRpcError,
  SecretValueCreateInput
> {
  const listNow = useSecretsListNow();
  return useSecretsCloudWrite({
    environmentId,
    mutationKey: settingsDetailsMutationKeys.secretValueCreate(),
    failedText: "Couldn't save this secret.",
    effect: (outcome) => (outcome.kind === "created" ? "wrote" : "nothing"),
    settle: (envId, input, before, now) => {
      const saved = listNow.savedBy(envId, sentCreateOf(input), before, now);
      return saved === null
        ? null
        : { kind: "created", secretId: saved.secretId, delivery: null };
    },
    write: async (
      cloud,
      envId,
      input: SecretValueCreateInput,
    ): Promise<SecretValueCreateOutcome> => {
      const result = await listNow.sendCreate(envId, sentCreateOf(input), () =>
        createSecretValue(cloud, envId, {
          name: input.name,
          value: readValue(),
          destinationPatterns: [...input.destinationPatterns],
        }),
      );
      if (result.outcome === "created") {
        return {
          kind: "created",
          secretId: result.body.secretId,
          delivery: result.body.delivery,
        };
      }
      const taken = result.body;
      if (taken.accessMode !== "environment" || !cloud.onOriginSignIn())
        return { kind: "taken", environmentKey: null };

      // A conflict has no kind. Confirm ownership after the conflict before
      // offering Replace, keeping the version the write actually encountered.
      const list = await listNow.readNow(envId, () =>
        askSecretsList(cloud, envId),
      );
      const target = list?.secrets.find(
        (row) => row.secretId === taken.secretId,
      );
      if (
        !target ||
        target.name !== input.name ||
        !isEnvironmentListedSecret(target) ||
        isManagedGithubSecret(target) ||
        !cloud.onOriginSignIn()
      )
        return { kind: "taken", environmentKey: null };
      return {
        kind: "taken",
        environmentKey: {
          secretId: taken.secretId,
          versionId: taken.versionId,
        },
      };
    },
  });
}

export function useEnvironmentSecretAccessSaveMutation(
  environmentId: string | null,
): UseMutationResult<
  SecretAccessSaveOutcome,
  HostRpcError,
  SecretAccessSaveInput
> {
  return useSecretsCloudWrite({
    environmentId,
    mutationKey: settingsDetailsMutationKeys.secretAccessSave(),
    failedText: "Couldn't save domain limits.",
    effect: (outcome) => {
      if (outcome.kind === "saved") return "wrote";
      return outcome.kind === "conflict" ? "conflict" : "nothing";
    },
    settle: null,
    write: async (
      cloud,
      envId,
      input: SecretAccessSaveInput,
    ): Promise<SecretAccessSaveOutcome> => {
      const result = await putSecretAccess(cloud, envId, input.secretId, {
        accessRevision: input.accessRevision,
        destinationPatterns: [...input.destinationPatterns],
      });
      switch (result.outcome) {
        case "stale":
          return { kind: "conflict", conflict: result.body };
        case "refused":
          return { kind: "refused", message: SECRET_KEY_REMOVED_LINE };
        case "saved":
          return { kind: "saved", delivery: result.body.delivery };
      }
    },
  });
}

/**
 * A replacement from an inline form: answered as authn answers, so the form
 * closes on an accepted value while the computers and the list catch up. The
 * value is read at dispatch, never held in the mutation's variables.
 */
export function useEnvironmentSecretReplaceMutation(
  environmentId: string | null,
  readValue: () => string,
): UseMutationResult<
  AuthnSecretsReplaceValueResponse | SecretRefused,
  HostRpcError,
  SecretReplaceTarget
> {
  return useSecretsCloudWrite({
    environmentId,
    mutationKey: settingsDetailsMutationKeys.secretReplaceValue(),
    failedText: "Couldn't replace the value.",
    effect: (outcome) =>
      "outcome" in outcome && outcome.outcome === "accepted"
        ? "wrote"
        : "nothing",
    settle: null,
    write: async (cloud, envId, target: SecretReplaceTarget) => {
      const answer = await replaceSecretValue(cloud, envId, {
        ...target,
        value: readValue(),
        environmentId: envId,
      });
      return answer.outcome === "refused"
        ? { kind: "refused" as const, message: SECRET_KEY_REMOVED_LINE }
        : answer;
    },
  });
}
