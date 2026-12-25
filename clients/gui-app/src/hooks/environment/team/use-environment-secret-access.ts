import { useCallback, useEffect, useRef, useState } from "react";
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
  type SecretsCapabilitiesAnswer,
} from "@traycer-clients/shared/environment/configuration-secrets-broker";
import {
  replaceSecretValue,
  secretAccessOf,
  type AuthnSecretsReplaceValueResponse,
  type ListedSecret,
  type ListedSecretAccess,
} from "@traycer-clients/shared/environment/configuration-secrets";
import type {
  SandboxSecretAccessConflict,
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
  type NamedSecret,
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
import { knownRevision, noteStored } from "@/lib/environment/revision-reads";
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

/** A key's access, as the list or the access read gives it. */
export type SecretAccessFields = ListedSecretAccess;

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

async function readAccessFields(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<ReadonlyMap<string, SecretAccessFields>> {
  const list = await listSecrets(cloud, environmentId);
  const covered = new Map<string, SecretAccessFields>();
  for (const row of list.secrets) {
    const access = secretAccessOf(row);
    if (access !== null) covered.set(row.id, access);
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

/**
 * The Secrets page's two forms. `released` is the one a server without keys by
 * name and value has.
 */
export type SecretsForm = "released" | "environment";

export interface EnvironmentSecretsWriter {
  /**
   * The form the server has, by its last answer, kept through a failed
   * refresh; `null` until it has answered. A computer that keeps its own
   * secrets has no server to ask, and only the released form.
   */
  readonly form: SecretsForm | null;
  /** The read that says which form failed, and no answer came before it. */
  readonly formFailed: boolean;
  /** Asks again which form the server has. Its identity changes with who asks. */
  readonly refreshForm: () => void;
  /**
   * This viewer may change keys: the live role allows it and the server's
   * last answer did not refuse this viewer. A stale role that still reads as
   * an editor gets nothing the server refused.
   */
  readonly enabled: boolean;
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

function formOf(capabilities: SecretsCapabilities): SecretsForm {
  const { answer } = capabilities;
  return answer?.environmentSecretsWrite === true ||
    answer?.environmentSecretsEnabled === true
    ? "environment"
    : "released";
}

/**
 * Only an answer names the form: a failed read says nothing about the server.
 * The write gate is the server's last explicit word on this viewer, whichever
 * form was chosen.
 */
export function useEnvironmentSecretsWriter(
  client: HostClient<HostRpcRegistry>,
  canEdit: boolean,
): EnvironmentSecretsWriter {
  const { query, environmentId, canAsk, naming } =
    useSecretsCapabilitiesRead(client);
  const { data, isError, refetch } = query;
  const askable = canAsk && environmentId !== null;
  const refreshForm = useCallback((): void => {
    if (askable) void refetch();
  }, [askable, refetch]);
  const ownSecrets = environmentId === null && !naming;
  const answered = data === undefined ? null : formOf(data);
  return {
    form: ownSecrets ? "released" : answered,
    formFailed: data === undefined && isError,
    refreshForm,
    enabled: canEdit && data?.refused !== true,
    bulkRemoveMax: canAsk ? bulkRemoveMaxOf(data) : null,
  };
}

/**
 * Whether the server gives this environment's secrets to its computers: only
 * once the capabilities answer says so. An answer that says nothing, as an
 * older server's, a read still out and a failed one all say no. The last answer
 * is kept through a failed refresh.
 */
export function useSecretsReachComputers(
  client: HostClient<HostRpcRegistry>,
): boolean {
  return givesSecretsToComputers(useSecretsCapabilitiesRead(client));
}

/**
 * {@link useSecretsReachComputers} for one environment, whichever the page is
 * on. `null` asks nothing, and says no.
 */
export function useEnvironmentSecretsReachComputers(
  environmentId: string | null,
): boolean {
  return givesSecretsToComputers(
    useSecretsCapabilitiesOf({ environmentId, resolved: true }),
  );
}

/**
 * {@link useEnvironmentSecretsReachComputers} for a screen that must not settle
 * before the answer: `null` while the first read is still out.
 */
export function useEnvironmentSecretsReachComputersOnceRead(
  environmentId: string,
): boolean | null {
  const read = useSecretsCapabilitiesOf({ environmentId, resolved: true });
  return read.query.isLoading ? null : givesSecretsToComputers(read);
}

export function givesSecretsToComputers({
  query,
  canAsk,
}: SecretsCloudRead<SecretsCapabilities>): boolean {
  return (
    canAsk && query.data?.answer?.environmentSecretsReachComputers === true
  );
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

interface EnvironmentSecretsAccess {
  /** Null for a key whose access no read has named. */
  readonly accessOf: (secret: ListedSecret) => SecretAccessFields | null;
  readonly accessFailed: boolean;
  /**
   * The newest limits and revisions are still being read, or that read
   * failed: Domain limits cannot be saved or retried until it succeeds.
   */
  readonly accessStale: boolean;
  /** Reads the newest limits and revisions. */
  readonly refreshAccess: () => void;
}

/**
 * The access of the listed keys. The list carries it, so drawing a row needs
 * no other read. Domain limits and a Retry are saved against the newest
 * revision, which the list may be behind on: `refreshAccess` reads it, and
 * from then on a write reads it again. Where the two differ, the higher
 * revision is the later one.
 */
export function useEnvironmentSecretsAccess(
  client: HostClient<HostRpcRegistry>,
): EnvironmentSecretsAccess {
  const environment = useSecretsEnvironment(usePoolTierHostClient(client));
  const { environmentId } = environment;
  const [wantedIn, setWantedIn] = useState<string | null>(null);
  const wanted = wantedIn !== null && wantedIn === environmentId;
  const { query } = useSecretsCloudQuery({
    environment,
    keyOf: settingsDetailsQueryKeys.secretAccessList,
    read: readAccessFields,
    enabled: wanted,
  });
  const { data, isError, isFetching, refetch } = query;
  const refreshAccess = useCallback((): void => {
    setWantedIn(environmentId);
    // Also for an answer still fresh from an earlier visit. A read under way is
    // joined: a write starts a new one at its answer, so it is never older.
    void refetch({ cancelRefetch: false });
  }, [environmentId, refetch]);
  return {
    accessOf: (secret) => {
      const listed = secret.access ?? null;
      const read = data?.get(secret.secretId) ?? null;
      if (listed === null || read === null) return listed ?? read;
      return read.accessRevision > listed.accessRevision ? read : listed;
    },
    accessFailed: wanted && isError,
    accessStale: wanted && (isFetching || isError),
    refreshAccess,
  };
}

/**
 * What an answer leaves to catch up on: a write, which the computers and the
 * list follow (`stored` when the answer proves this request made it); a lost
 * answer the list was already asked about, which the computers and the access
 * read follow; a conflict, which only the access read follows; or nothing, when
 * the answer proves nothing was written.
 */
type SecretWriteEffect = "stored" | "wrote" | "listed" | "conflict" | "nothing";

/** Starts the fresh reads and computer hand-over a secret write's answer calls for. */
function finishSecretCloudWrite(args: {
  readonly queryClient: QueryClient;
  readonly handOver: (environmentId: string) => void;
  readonly envId: string;
  readonly effect: SecretWriteEffect;
  readonly knownWhenSent: bigint | null;
}): void {
  const { queryClient, handOver, envId, effect, knownWhenSent } = args;
  // The fresh reads start with the answer, so limits and Retry wait
  // for the access read rather than send what the write replaced.
  if (effect !== "nothing") {
    void queryClient
      .invalidateQueries({
        queryKey: settingsDetailsQueryKeys.secretAccessListsOf(envId),
      })
      .catch(ignoreError);
  }
  if (effect === "stored") {
    noteStored(queryClient, envId, knownWhenSent);
  }
  if (effect === "stored" || effect === "wrote") {
    void invalidateEnvironmentReads(queryClient, SECRET_READS).catch(
      ignoreError,
    );
  }
  if (effect !== "nothing" && effect !== "conflict") {
    handOver(envId);
  }
}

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
   * The outcome of a write whose answer was lost, from the secrets read after
   * it and those its press was made on; null when they don't say. Null for a
   * write no list can settle.
   */
  readonly settle:
    | ((
        environmentId: string,
        variables: TInput,
        before: readonly NamedSecret[] | null,
        now: readonly NamedSecret[],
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
          const before = listNow.lastNamed(envId);
          const knownWhenSent = knownRevision(queryClient, envId);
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
                askSecretsList(cloud, envId, null),
              );
              if (answer !== null) effect = "listed";
              const now = answer?.secrets ?? listNow.lastNamed(envId);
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
            finishSecretCloudWrite({
              queryClient,
              handOver,
              envId,
              effect,
              knownWhenSent,
            });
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
    effect: (outcome) => (outcome.kind === "created" ? "stored" : "nothing"),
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
        askSecretsList(cloud, envId, null),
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
        ? "stored"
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
