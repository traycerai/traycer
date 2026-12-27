import {
  markMayHaveReachedHost,
  markRequestNotSent,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import { useCallback, useMemo } from "react";
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type QueryClient,
  type QueryKey,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  EnvironmentCloudError,
  NEEDS_CONNECTION_MESSAGE,
  type EnvironmentCloud,
  type EnvironmentCloudSource,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  HostRpcError,
  RequestOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  readConfigurationHistory,
  readConfigurationHostSummaries,
  type EnvironmentHostSummaries,
  type IdleSandboxes,
} from "@traycer-clients/shared/environment/configuration-hosts";
import {
  writeConfigurationItemForHost,
  type ConfigurationItemWrite,
  type ConfigurationItemWriteForHostAnswer,
} from "@traycer-clients/shared/environment/configuration-settings";
import type {
  EnvironmentHistoryRequest,
  EnvironmentHistoryResponse,
} from "@traycer/protocol/host/environment/configuration-contracts";

import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  noteHostListReadStarted,
  withAnsweredVersionPolicies,
} from "@/hooks/environment/answered-version-policies";
import { useSaveNotice } from "@/hooks/environment/use-save-notice";
import type { HostScopedMutationContext } from "@/hooks/host/use-host-scoped-mutation";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  callEnvironmentCloud,
  environmentCloudHostError,
  readEnvironmentCloud,
  type AwaitedEnvironmentHandOver,
  type EnvironmentCloudFollowedSend,
  type EnvironmentCloudMethod,
  type EnvironmentCloudOwnReadQuery,
  type EnvironmentCloudResponse,
  type EnvironmentCloudSend,
  type EnvironmentHandOver,
} from "@/lib/environment/environment-cloud-calls";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { hostClientUnavailableError } from "@/hooks/host/use-host-query";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import {
  resolveNamedHostClient,
  resolveSubtreeHostClient,
} from "@/lib/host/binding-host-client";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import {
  SettingsSaveSignInEndedError,
  type SaveNotice,
} from "@/lib/environment/settings-save-follow";
import { toastFromHostError } from "@/lib/host-error-toast";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { keepLaterAsked } from "@/lib/environment/secrets-list-asks";
import { stampHostRpcMethod } from "@/lib/host-rpc-policy/host-method-policy-table";
import { getConditionPollEpisodeCoordinator } from "@/lib/query/condition-poll-episode-coordinator";
import { withHostQueryErrorBoundary } from "@/lib/query/host-query-error-boundary";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

/**
 * Where a host read puts its host id, so configuration invalidations by method
 * under any host scope reach these reads too.
 */
export const ENVIRONMENT_CLOUD_QUERY_SCOPE = "authn";

interface EnvironmentCloudQueryIdentity<
  Method extends keyof HostRpcRegistry & string,
> {
  readonly queryKey: QueryKey;
  readonly meta: Record<string, unknown> & { readonly hostRpcMethod: Method };
  readonly structuralSharing: (held: unknown, answer: unknown) => unknown;
}

/**
 * The one place its key is built, so a caller that names the entry reads the
 * page's own. The key comes with its method stamp: TanStack keeps the options
 * of whichever reader wrote last, and the poll coordinator reads the method
 * from them, so every reader of the entry carries it. So does the rule that a
 * secrets list never gives way to one asked for earlier.
 */
export function environmentCloudQuery<
  Method extends keyof HostRpcRegistry & string,
>(
  method: Method,
  params: RequestOfMethod<HostRpcRegistry, Method>,
  viewerId: string,
  cacheKeyIdentity: ReadonlyArray<unknown>,
): EnvironmentCloudQueryIdentity<Method> {
  return {
    queryKey: [
      ...hostQueryKeys.method<HostRpcRegistry, Method>(
        ENVIRONMENT_CLOUD_QUERY_SCOPE,
        method,
        params,
      ),
      viewerId,
      ...cacheKeyIdentity,
    ],
    meta: {
      ...stampHostRpcMethod(undefined, method),
      ...signInReadMeta(viewerId, null),
    },
    structuralSharing: keepLaterAsked,
  };
}

/** One per operation, bound to the sign-in it begins on. */
export function useEnvironmentCloud(): EnvironmentCloudSource | null {
  const auth = useHostBinding()?.auth ?? null;
  return useMemo(
    () => (auth === null ? null : () => auth.environmentCloud()),
    [auth],
  );
}

/** The cloud on the sign-in current now, for one operation. */
export function openCloud(
  source: EnvironmentCloudSource | null,
): EnvironmentCloud {
  if (source === null)
    throw new EnvironmentCloudError(
      "no_response",
      NEEDS_CONNECTION_MESSAGE.settings,
    );
  return source();
}

export function invalidateEnvironmentReads(
  queryClient: QueryClient,
  methods: ReadonlyArray<keyof HostRpcRegistry & string>,
): Promise<void> {
  return queryClient.invalidateQueries({
    predicate: (query) =>
      methods.some((method) =>
        hostQueryKeys.matchesMethodOnAnyHost(query.queryKey, method),
      ),
  });
}

/** `read` on the operation's sign-in, failing as the host fails the same `method`. */
function readOnOperation<T>(
  cloud: EnvironmentCloud | null,
  method: keyof HostRpcRegistry & string,
  read: (cloud: EnvironmentCloud) => Promise<T>,
): Promise<T> {
  return beginEnvironmentCloudRead(
    cloud === null ? null : () => cloud,
    method,
    read,
  );
}

/**
 * Runs one cloud `read` of `method` on the sign-in current when it begins,
 * failing with the `HostRpcError` the host gives for `method`.
 */
export function beginEnvironmentCloudRead<T>(
  source: EnvironmentCloudSource | null,
  method: keyof HostRpcRegistry & string,
  read: (cloud: EnvironmentCloud) => Promise<T>,
): Promise<T> {
  return withHostQueryErrorBoundary(method, async () => {
    cloudVerdictPreflight(method)();
    if (source === null) throw hostClientUnavailableError(method);
    try {
      return await read(source());
    } catch (error) {
      throw environmentCloudHostError(method, error);
    }
  });
}

/**
 * Where a write the app made is handed over: the host this surface is scoped
 * to and, when it is another computer, the app's active one, the computer a
 * person launches on next. Nothing here waits for either.
 */
export function useEnvironmentHandOver(): EnvironmentHandOver {
  const handOver = useHandOverToOwnAndActive();
  return useCallback(
    (environmentId) => {
      handOver(environmentId);
    },
    [handOver],
  );
}

/**
 * {@link useEnvironmentHandOver} for a save whose next step reads this
 * surface's computer, or is refused by it until it has read the save. That
 * computer answers once a read it began after the call is applied, at once when
 * it serves another environment; one that is older, unreachable or out of time
 * ends the wait. Nothing waits for the app's active one.
 */
export function useAwaitedEnvironmentHandOver(): AwaitedEnvironmentHandOver {
  const handOver = useHandOverToOwnAndActive();
  return useCallback(
    async (environmentId) => {
      await handOver(environmentId).own;
    },
    [handOver],
  );
}

/** {@link useAwaitedEnvironmentHandOver} for a step that says what each computer did. */
export function useHandOverAwaitingBoth(): AwaitedEnvironmentHandOver {
  const handOver = useHandOverToOwnAndActive();
  return useCallback(
    async (environmentId) => {
      const { own, active } = handOver(environmentId);
      await Promise.all([own, active]);
    },
    [handOver],
  );
}

function useHandOverToOwnAndActive(): (environmentId: string) => {
  readonly own: Promise<boolean>;
  readonly active: Promise<boolean>;
} {
  const binding = useHostBinding();
  const activeHostId = useEffectiveHostId();
  return useCallback(
    (environmentId) => ({
      own: handOverToHost(
        resolveSubtreeHostClient(binding, activeHostId),
        environmentId,
      ),
      active: handOverToHost(
        activeClientApartFrom(
          typeof binding?.hostId === "string" ? binding.hostId : activeHostId,
          binding,
          activeHostId,
        ),
        environmentId,
      ),
    }),
    [binding, activeHostId],
  );
}

/** Answers whether `client`'s computer has read the write. */
export type ClientHandOver = (
  client: HostClient<HostRpcRegistry>,
  environmentId: string,
) => Promise<boolean>;

/**
 * {@link useAwaitedEnvironmentHandOver} for a write that belongs to the list
 * one computer draws, made through that computer's `client`: it is handed to that
 * computer, which answers, and when the app's active one is another computer,
 * to that one too.
 */
export function useHandOverFromClient(): ClientHandOver {
  const binding = useHostBinding();
  const activeHostId = useEffectiveHostId();
  return useCallback(
    (client, environmentId) => {
      void handOverToHost(
        activeClientApartFrom(client.getActiveHostId(), binding, activeHostId),
        environmentId,
      );
      return handOverToHost(client, environmentId);
    },
    [binding, activeHostId],
  );
}

/** The app's active host, or null when it is the computer `hostId`. */
function activeClientApartFrom(
  hostId: string | null,
  binding: HostRuntimeBinding<HostRpcRegistry> | null,
  activeHostId: string | null,
): HostClient<HostRpcRegistry> | null {
  return activeHostId === null || activeHostId === hostId
    ? null
    : resolveNamedHostClient(binding, activeHostId);
}

/**
 * Hands a write the app made at authn in `environmentId` to one host, for a
 * write that belongs to that host's own list. True once a read the host began
 * after the call is applied; false when it could not read then, or is older,
 * unreachable or out of time, which leaves the write as today.
 */
async function handOverToHost(
  client: HostClient<HostRpcRegistry> | null,
  environmentId: string,
): Promise<boolean> {
  if (client === null) return false;
  try {
    const answer = await client.request("environment.readNow", {
      environmentId,
    });
    return answer.applied;
  } catch {
    // The write stands; the host's bell brings it.
    return false;
  }
}

/** Call it once at the operation's start and send every request of the operation through its answer. */
export function beginEnvironmentCloudOperation(
  source: EnvironmentCloudSource | null,
  handOver: EnvironmentHandOver | AwaitedEnvironmentHandOver,
): EnvironmentCloudSend {
  const send = beginFollowedEnvironmentCloudOperation(source, handOver);
  return (method, request) => send(method, request, () => undefined);
}

/** {@link beginEnvironmentCloudOperation}, telling each send's answer as authn gives it. */
export function beginFollowedEnvironmentCloudOperation(
  source: EnvironmentCloudSource | null,
  handOver: EnvironmentHandOver | AwaitedEnvironmentHandOver,
): EnvironmentCloudFollowedSend {
  const cloud = source === null ? null : source();
  return (method, request, onAnswer) =>
    readOnOperation(cloud, method, (bound) =>
      callEnvironmentCloud(bound, method, request, { handOver, onAnswer }),
    );
}

/** An item write held to `hostId` still being in its environment, or unheld for null. */
export type EnvironmentItemWriteForHost = (
  write: ConfigurationItemWrite,
  hostId: string | null,
) => Promise<ConfigurationItemWriteForHostAnswer>;

/**
 * {@link beginEnvironmentCloudOperation}'s item write, naming the computer
 * whose placement chose its environment. `onAnswer` hands the write over to
 * that computer, and the write lasts as long as it does.
 */
export function beginEnvironmentItemWriteForHost(
  source: EnvironmentCloudSource | null,
  onAnswer: (
    answer: ConfigurationItemWriteForHostAnswer,
  ) => Promise<void> | void,
): EnvironmentItemWriteForHost {
  const cloud = source === null ? null : source();
  return (write, hostId) =>
    readOnOperation(
      cloud,
      write.method === "PUT"
        ? "environment.configuration.items.put"
        : "environment.configuration.items.delete",
      async (bound) => {
        const answer = await writeConfigurationItemForHost(
          bound,
          write,
          hostId,
        );
        await onAnswer(answer);
        return answer;
      },
    );
}

/**
 * An environment's host list and history, as authn answers them. Begun once
 * per operation, as {@link beginEnvironmentCloudOperation}.
 */
export interface EnvironmentCloudAnswers {
  readonly hostList: (
    environmentId: string,
    idleSandboxes: IdleSandboxes,
  ) => Promise<EnvironmentHostSummaries>;
  readonly history: (
    request: EnvironmentHistoryRequest,
  ) => Promise<EnvironmentHistoryResponse>;
}

export function beginEnvironmentCloudAnswers(
  source: EnvironmentCloudSource | null,
): EnvironmentCloudAnswers {
  const cloud = source === null ? null : source();
  return {
    // Every reader of a host list sends it here, so each read is ordered
    // against version-policy answers whichever query observer sent it.
    hostList: async (environmentId, idleSandboxes) => {
      const readOrder = noteHostListReadStarted();
      const answer = await readOnOperation(
        cloud,
        "environment.host.list",
        (bound) =>
          readConfigurationHostSummaries(bound, environmentId, idleSandboxes),
      );
      return withAnsweredVersionPolicies(answer, readOrder);
    },
    history: (request) =>
      readOnOperation(cloud, "environment.history", (bound) =>
        readConfigurationHistory(bound, request),
      ),
  };
}

export function useEnvironmentCloudAnswers(): () => EnvironmentCloudAnswers {
  const source = useEnvironmentCloud();
  return useCallback(() => beginEnvironmentCloudAnswers(source), [source]);
}

/** Reads `method` for one page's query, on the sign-in current when it begins. */
type EnvironmentCloudRead = <Method extends EnvironmentCloudMethod>(
  method: Method,
  request: RequestOfMethod<HostRpcRegistry, Method>,
  query: EnvironmentCloudOwnReadQuery,
) => Promise<EnvironmentCloudResponse<Method>>;

export function useEnvironmentCloudRead(): EnvironmentCloudRead {
  const source = useEnvironmentCloud();
  return useCallback(
    (method, request, query) =>
      beginEnvironmentCloudRead(source, method, (cloud) =>
        readEnvironmentCloud(cloud, method, request, query),
      ),
    [source],
  );
}

interface UseEnvironmentCloudQueryArgs<
  Method extends EnvironmentCloudMethod,
  TData,
> {
  readonly method: Method;
  readonly params: RequestOfMethod<HostRpcRegistry, Method>;
  readonly cacheKeyIdentity: ReadonlyArray<unknown>;
  readonly mapResponse: (response: EnvironmentCloudResponse<Method>) => TData;
  readonly enabled: boolean;
  readonly poll: boolean;
}

/** Its failures are the `HostRpcError` the host gives for the same one. */
export function useEnvironmentCloudQuery<
  Method extends EnvironmentCloudMethod,
  TData,
>(
  args: UseEnvironmentCloudQueryArgs<Method, TData>,
): UseQueryResult<TData, HostRpcError> {
  const { method, params, mapResponse } = args;
  const cloud = useEnvironmentCloud();
  const read = useEnvironmentCloudRead();
  const viewerId = useCloudChatViewerId();
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const queryClient = useQueryClient();
  const tablePolling = getConditionPollEpisodeCoordinator(
    queryClient,
  ).pollOptionsFor(method, args.poll);
  return useQuery<TData, HostRpcError, TData>(
    queryOptions<TData, HostRpcError, TData>({
      ...tablePolling,
      ...environmentCloudQuery(method, params, viewerId, args.cacheKeyIdentity),
      // The context is handed on whole, so its `signal` is touched only by a
      // read that uses it.
      queryFn: async (query) => mapResponse(await read(method, params, query)),
      enabled:
        args.enabled && cloud !== null && viewerId.length > 0 && authorized,
    }),
  );
}

/** Keyed where a host read of `method` would be, with `params` naming the environment. */
export function useEnvironmentCloudOwnRead<
  TData,
  Params extends { readonly environmentId: string },
>(args: {
  readonly method: keyof HostRpcRegistry & string;
  readonly params: Params;
  readonly read: (
    cloud: EnvironmentCloud,
    query: EnvironmentCloudOwnReadQuery,
  ) => Promise<TData>;
  readonly enabled: boolean;
  /** A mounted review must see proposals that do not move the live revision. */
  readonly staleTime?: number;
  readonly poll?: boolean;
  readonly cacheKeyIdentity?: readonly unknown[];
}): UseQueryResult<TData, HostRpcError> {
  const { method, params, read } = args;
  const cloud = useEnvironmentCloud();
  const viewerId = useCloudChatViewerId();
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const queryClient = useQueryClient();
  const tablePolling =
    args.poll === undefined
      ? {}
      : getConditionPollEpisodeCoordinator(queryClient).pollOptionsFor(
          method,
          args.poll,
        );
  return useQuery<TData, HostRpcError, TData>(
    // `cloud` is the sign-in of the viewer the key already names; adding it
    // would refetch on its identity alone.
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryOptions<TData, HostRpcError, TData>({
      ...(args.staleTime === undefined ? {} : { staleTime: args.staleTime }),
      ...tablePolling,
      queryKey: [
        ...hostQueryKeys.scope(ENVIRONMENT_CLOUD_QUERY_SCOPE),
        method,
        params,
        viewerId,
        ...(args.cacheKeyIdentity ?? []),
      ],
      meta: {
        ...stampHostRpcMethod(undefined, method),
        ...signInReadMeta(viewerId, null),
      },
      // The context is handed on whole, so its `signal` is touched only by a
      // read that uses it.
      queryFn: (query) =>
        beginEnvironmentCloudRead(cloud, method, (bound) => read(bound, query)),
      enabled:
        args.enabled && cloud !== null && viewerId.length > 0 && authorized,
    }),
  );
}

/** A settings save's sign-in and notice, both taken at its press. */
export interface PressedCloudSave {
  readonly cloud: EnvironmentCloud | null;
  readonly notice: SaveNotice;
}

/**
 * Takes a press's sign-in, or the one its write was armed with, before
 * TanStack can hold the save: a held save never borrows a later sign-in.
 */
export function useCloudSavePress(): (
  armed: EnvironmentCloud | null,
) => PressedCloudSave {
  const source = useEnvironmentCloud();
  const notice = useSaveNotice();
  return useCallback(
    (armed) => ({
      cloud: armed ?? (source === null ? null : source()),
      notice: notice(),
    }),
    [source, notice],
  );
}

/** {@link useCloudSavePress} for a save sent through `auth`'s own calls. */
export function useAuthSavePress(
  auth: { readonly environmentCloud: () => EnvironmentCloud } | null,
): () => PressedCloudSave {
  const notice = useSaveNotice();
  return useCallback(
    () => ({
      cloud: auth === null ? null : auth.environmentCloud(),
      notice: notice(),
    }),
    [auth, notice],
  );
}

/** Whether the sign-in `pressed` was made on has ended. */
export function pressedSignInEnded(pressed: PressedCloudSave): boolean {
  return pressed.cloud !== null && !pressed.cloud.onOriginSignIn();
}

/**
 * Runs a save on the sign-in it was pressed on. `run` reads its bearer before
 * its first await, so no await falls between this check and that read and a
 * later sign-in's bearer never sends it; an operation begun on the sign-in
 * sends nothing on its own once it has ended. The failure from then on is the
 * page's own text, shown only to the account that pressed while its page is
 * open. A `run` whose failures are answers throws on one once the sign-in has
 * ended (`pressedSignInEnded`), so it fails the same way.
 */
export async function onPressedSignIn<T>(
  pressed: PressedCloudSave,
  method: string,
  pageText: string | null,
  run: (cloud: EnvironmentCloud | null) => Promise<T>,
): Promise<T> {
  const ended = (): boolean => pressedSignInEnded(pressed);
  if (ended()) {
    throw markRequestNotSent(
      new SettingsSaveSignInEndedError(method, pressed.notice, pageText, null),
    );
  }
  try {
    return await run(pressed.cloud);
  } catch (error) {
    if (ended()) {
      // The run's requests are its own; any of them may have gone out.
      const failure = new SettingsSaveSignInEndedError(
        method,
        pressed.notice,
        pageText,
        null,
      );
      markMayHaveReachedHost(failure);
      throw failure;
    }
    throw error;
  }
}

interface UseEnvironmentCloudMutationArgs<
  Method extends EnvironmentCloudMethod,
  Captured,
> {
  readonly method: Method;
  readonly mutationKey: ReadonlyArray<unknown>;
  readonly errorMessage: string | null;
  /** A write whose answer was lost may still have landed, so the page re-asks. */
  readonly invalidateMethods: ReadonlyArray<keyof HostRpcRegistry & string>;
  readonly onSuccess?:
    | ((
        data: EnvironmentCloudResponse<Method>,
        variables: RequestOfMethod<HostRpcRegistry, Method>,
        hostId: string | null,
        captured: Captured,
      ) => void)
    | undefined;
  readonly captureContext?:
    | ((variables: RequestOfMethod<HostRpcRegistry, Method>) => Captured)
    | undefined;
  readonly silentCodes?: readonly HostRpcError["code"][];
  /** A caller may hold its own progress until the computers answer. */
  readonly handOver?:
    | EnvironmentHandOver
    | AwaitedEnvironmentHandOver
    | undefined;
  /** Taken once by the write it armed: sent on that operation instead of one begun now. */
  readonly takeOrigin?: (() => EnvironmentCloud | null) | undefined;
}

export function useEnvironmentCloudMutation<
  Method extends EnvironmentCloudMethod,
  Captured = undefined,
>(
  args: UseEnvironmentCloudMutationArgs<Method, Captured>,
): UseMutationResult<
  EnvironmentCloudResponse<Method>,
  HostRpcError,
  RequestOfMethod<HostRpcRegistry, Method>,
  HostScopedMutationContext<Captured>
> {
  const { method } = args;
  const press = useCloudSavePress();
  const handOver = useEnvironmentHandOver();
  const queryClient = useQueryClient();
  return usePressCapturedMutation<
    EnvironmentCloudResponse<Method>,
    HostRpcError,
    RequestOfMethod<HostRpcRegistry, Method>,
    PressedCloudSave,
    HostScopedMutationContext<Captured>
  >(() => press(args.takeOrigin?.() ?? null), {
    mutationKey: args.mutationKey,
    mutationFn: (request, pressed) =>
      onPressedSignIn(pressed, method, args.errorMessage, (cloud) =>
        beginEnvironmentCloudOperation(
          cloud === null ? null : () => cloud,
          args.handOver ?? handOver,
        )(method, request),
      ),
    onMutate: (variables) => ({
      hostId: null,
      captured:
        args.captureContext === undefined
          ? (undefined as Captured)
          : args.captureContext(variables),
    }),
    onSuccess: (data, variables, context) => {
      args.onSuccess?.(data, variables, null, context.captured);
    },
    onSettled: () => {
      void invalidateEnvironmentReads(queryClient, args.invalidateMethods);
    },
    onError: (error) => {
      if (args.silentCodes?.includes(error.code) === true) return;
      if (args.errorMessage === null) return;
      toastFromHostError(error, args.errorMessage);
    },
  });
}
