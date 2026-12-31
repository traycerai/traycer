import { accountFetch } from "@/lib/sandboxes/account-fetch";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  failedOnPress,
  pendingOnPress,
  sendOnPress,
  useWritePress,
  type WritePress,
} from "@/hooks/use-write-press";
import {
  captureSettingsSaveOrigin,
  type SettingsSaveOrigin,
} from "@/lib/environment/settings-save-origin";
import {
  queryOptions,
  replaceEqualDeep,
  useQuery,
  useQueryClient,
  type QueryClient,
  type QueryFunctionContext,
  type QueryKey,
  type UseMutationOptions,
  type UseMutationResult,
  type UseQueryOptions,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import { anyAbortSignal } from "@traycer-clients/shared/auth/request-abort";
import {
  beginModelCatalogRead,
  shareModelCatalogResult,
} from "@/lib/query/model-catalog-evidence";
import {
  guardHostDispatch,
  hostDispatchIsCurrent,
} from "@traycer/protocol/host-transport/dispatch-lifetime";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  callEnvironmentIdOf,
  hostRpcRouteOf,
  hostRpcServingTierHostId,
  readProcessHostRpcTierPlan,
  type HostServingDecision,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import { HostRequestControlFlowError } from "@traycer-clients/shared/host-client/host-request-coordinator";
import {
  HostRequestAbortedError,
  HostRpcError,
  toHostRpcError,
  type RequestOfMethod,
  type RequiredHostMethodVersion,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { VersionedRpcRegistry } from "@traycer/protocol/framework/index";
import {
  hostStatusSupportsIdleActivation,
  noteHostUpdateIdleCapability,
} from "@traycer/protocol/framework/host-update-idle-capability";
import type { HostRpcRegistry } from "@/lib/host";
import { queryKeys } from "@/lib/query-keys";
import { HostBelowMinimumError } from "@/lib/host/host-below-minimum-error";
import {
  guardedHostSelect,
  withHostQueryErrorBoundary,
  withHostMutationErrorBoundary,
} from "@/lib/query/host-query-error-boundary";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { useProvidersChangedHost } from "@/hooks/providers/use-providers-changed-host";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import {
  computerNeededError,
  useComputerNeededFor,
} from "@/hooks/host/use-computer-needed";
import {
  readServingTierHostId,
  useAppServingDecision,
} from "@/lib/host/app-serving-decision";
import type { EnvironmentCloudSource } from "@traycer-clients/shared/environment/environment-cloud";
import {
  sendFollowedSave,
  type PendingSettingsSave,
  type ServiceSave,
} from "@/lib/environment/settings-save-follow";
import {
  HOST_METHOD_POLL_TABLE,
  stampHostRpcMethod,
} from "@/lib/host-rpc-policy/host-method-policy-table";
import { getConditionPollEpisodeCoordinator } from "@/lib/query/condition-poll-episode-coordinator";
import { admitTaskContextsWrite } from "@/lib/cloud-epic-tasks-query/cache";

type ConditionHostRpcMethod = {
  [
    Method in keyof typeof HOST_METHOD_POLL_TABLE
  ]: (typeof HOST_METHOD_POLL_TABLE)[Method]["poll"] extends {
    readonly kind: "condition";
  }
    ? Method
    : never;
}[keyof typeof HOST_METHOD_POLL_TABLE];

type BaseHostQueryTanstackOptions<TData, TSelected> = Omit<
  UseQueryOptions<TData, HostRpcError, TSelected>,
  "queryKey" | "queryFn" | "refetchInterval"
> & {
  /**
   * Condition queries participate in table-owned polling by default. Fixed
   * queries opt in to their table-owned cadence with `poll: true`.
   */
  readonly poll?: boolean;
};

export type HostQueryTanstackOptions<
  Method extends keyof HostRpcRegistry & string,
  TData,
  TSelected = TData,
> = Method extends ConditionHostRpcMethod
  ? Omit<BaseHostQueryTanstackOptions<TData, TSelected>, "retry">
  : BaseHostQueryTanstackOptions<TData, TSelected>;

/**
 * Everything that decides WHICH cache entry a host query reads: the client
 * whose serving tier answers, the method, the params and any extra identity.
 *
 * Declared apart from the rest of the options because a caller that has to
 * NAME that entry supplies exactly these and nothing else.
 */
export interface HostQueryEntryArgs<
  Registry extends HostRpcRegistry,
  Method extends keyof Registry & keyof HostRpcRegistry & string,
> {
  readonly client: HostRequester<Registry> | null;
  readonly method: Method;
  readonly params: RequestOfMethod<Registry, Method>;
  /**
   * Extra cache identity that is not sent to the host. Use this when the RPC
   * request addresses a stable resource id but the cached representation must
   * vary by a newer content identity, such as a blob hash or revision.
   */
  readonly cacheKeyIdentity: ReadonlyArray<unknown> | undefined;
}

export interface UseHostQueryWithResponseMapOptions<
  Registry extends HostRpcRegistry,
  Method extends keyof Registry & keyof HostRpcRegistry & string,
  TData,
  TRequestContext = undefined,
  TSelected = TData,
> extends HostQueryEntryArgs<Registry, Method> {
  /** The drafts directory rechecks the viewer's recorded scope at dispatch. */
  readonly poolDraftsScopeId?: () => string | null;
  /**
   * Opt into the method's declared response allowance without losing query
   * cancellation. HostClient rejects values the scheduling policy disallows;
   * omitted keeps the ordinary transport response deadline.
   */
  readonly responseTimeoutMs?: number;
  readonly copyReadRetryId?: string | undefined;
  /**
   * The wire payload for THIS dispatch, derived from `params` at the moment
   * the request goes out. Omitted (the default) sends `params` itself.
   *
   * `params` is both the query KEY and the payload everywhere else, and for
   * almost every method that identity is the right one: what you asked for is
   * what identifies the answer. One use is a REVISION THE CLIENT ALREADY
   * HOLDS, which says nothing about which resource is being read and everything
   * about how much of it needs to come back. The revision-gated record list
   * (`epic.listChatRecords@1.3`) sends its last
   * answer's list stamp this way: putting it in `params` would mint a new cache
   * entry on every poll tick, so the 20s cadence would refetch from scratch
   * forever and the gating would never fire. A stamp frozen into the key at
   * mount would be stale by the second tick.
   *
   * Publication targets on a revision-supporting host send the current full
   * local chat-id set here while sharing one task/viewer cache slot. The first
   * read waits for the full record list, or refreshes once after a partial failure.
   * Each answer records its dispatch revision; the session host's record-list
   * poll refreshes the map while its observed redirect revision differs. Fork
   * edges can also invalidate it. Older hosts retain the full chat-id-set key.
   *
   * Called once per dispatch, inside the queryFn, AFTER `preflight` and before
   * `captureRequestContext` - so the ordering fence stays the last thing read
   * before the request leaves. A throw is normalized by the same boundary the
   * dispatch is.
   *
   * What must NOT go through here: anything that changes which answer is
   * correct for this key. The cache slot is shared by every dispatch that
   * agrees on `params`, so a payload difference this seam introduces has to be
   * one the cached representation is indifferent to, or have an explicit
   * completeness gate and invalidation contract as above.
   */
  readonly buildRequest?: (
    params: RequestOfMethod<Registry, Method>,
  ) => RequestOfMethod<Registry, Method>;
  /**
   * Pass-through TanStack options (`enabled`, `staleTime`, etc.). Query key
   * and queryFn are owned by this hook so the invalidation contract holds.
   */
  readonly options: HostQueryTanstackOptions<Method, TData, TSelected> | null;
  /** Captures ordering state at dispatch. The signal is shared by the fetch's retries. */
  readonly captureRequestContext?: (signal: AbortSignal) => TRequestContext;
  /**
   * Runs inside the queryFn immediately before the request goes out, and a
   * throw refuses THIS dispatch with no request sent. The boundary normalizes
   * errors to `HostRpcError` and treats typed request control flow as
   * cancellation. For a condition `enabled` cannot enforce:
   * `enabled` stops the NEXT fetch, not a `refetch()` override nor the retry
   * episode already running when the condition changed - so a verdict
   * withdrawn mid-retry must be re-read here or the retries keep dispatching
   * on the retained host credential.
   */
  readonly preflight?: () => void;
  /**
   * Read again when the host client is about to send this dispatch, which
   * can be after it waited in the client's queue behind another call, and
   * before each transport retry: `false` drops it unsent. For a read whose
   * demand can end while it waits, which neither `enabled` nor `preflight`
   * reaches once the request has left the queryFn.
   */
  readonly dispatchIsCurrent?: (dispatchSignal: AbortSignal) => boolean;
  /**
   * Opts in to sending a dispatch once more, at once, when the host client
   * withdrew it unsent before `dispatchIsCurrent` was asked about it: the
   * client may hold it together with another caller's identical request,
   * sent only if that caller's check allows. It is sent again only while the
   * fetch is still wanted and `dispatchIsCurrent` holds, and is checked again
   * at that dispatch. Never after its own refusal or cancellation, a send
   * that may have reached the host, or a second withdrawal. Needs
   * `dispatchIsCurrent`.
   */
  readonly resendJoinedWithdrawal?: boolean;
  /** Version floor checked by the connection carrying this dispatch. */
  readonly requiredHostMethodVersion?: () => RequiredHostMethodVersion | null;
  /**
   * Transforms the raw RPC response into what TanStack caches/returns for
   * this query. Runs inside the queryFn, so its return value - not the raw
   * response - is what ends up in the cache. `queryClient`/`queryKey` are
   * handed in (the exact key this hook computed for this call) so a caller
   * can fold the fresh response into an accumulator that also reads this
   * same slot's previous value via `queryClient.getQueryData(queryKey)` -
   * e.g. the `host.getRateLimitUsage` provider-pull envelope
   * (`mapResponseToProviderRateLimitEnvelope`), which needs every lane that
   * writes that key family to agree on the cached shape. `useHostQuery` is
   * this function with `mapResponse` fixed to the identity; reach for this
   * only when the cached shape must differ from the raw wire response.
   */
  readonly mapResponse: (args: {
    readonly response: ResponseOfMethod<Registry, Method>;
    readonly queryClient: QueryClient;
    readonly queryKey: QueryKey;
    readonly requestContext: TRequestContext | undefined;
    readonly signal: AbortSignal;
  }) => TData | Promise<TData>;
}

/**
 * `useHostQuery`'s options, derived from `UseHostQueryWithResponseMapOptions`
 * (dropping `mapResponse`, which `useHostQuery` fixes to the identity) so the
 * two option shapes can't drift out of sync.
 */
export type UseHostQueryOptions<
  Registry extends HostRpcRegistry,
  Method extends keyof Registry & keyof HostRpcRegistry & string,
  TSelected = ResponseOfMethod<Registry, Method>,
> = Omit<
  UseHostQueryWithResponseMapOptions<
    Registry,
    Method,
    ResponseOfMethod<Registry, Method>,
    undefined,
    TSelected
  >,
  "mapResponse" | "poolDraftsScopeId"
>;

/** A dispatch with a response budget, a copy retry or a dispatch-time check. */
function dispatchesWithOptions(args: {
  readonly responseTimeoutMs?: number;
  readonly copyReadRetryId?: string | undefined;
  readonly dispatchIsCurrent?: (dispatchSignal: AbortSignal) => boolean;
}): boolean {
  return (
    args.responseTimeoutMs !== undefined ||
    args.copyReadRetryId !== undefined ||
    args.dispatchIsCurrent !== undefined
  );
}

/** One request attempt's record of its dispatch guard. */
interface DispatchGuardRecord {
  /** Set when the guard was asked about this attempt's dispatch. */
  asked: boolean;
  /** Set when the guard refused this attempt's dispatch. */
  refused: boolean;
}

/**
 * The dispatch lifetime that carries `dispatchIsCurrent`, when there is one.
 * A refusal is recorded as the guard gives it: whether the read is wanted
 * again by the time the failure arrives does not make it a failure.
 */
export function dispatchLifetime(
  signal: AbortSignal,
  dispatchIsCurrent: ((dispatchSignal: AbortSignal) => boolean) | undefined,
  record: DispatchGuardRecord,
): { readonly dispatchSignal?: AbortSignal } {
  if (dispatchIsCurrent === undefined) return {};
  const dispatchSignal = AbortSignal.any([signal]);
  return {
    dispatchSignal: guardHostDispatch(dispatchSignal, () => {
      record.asked = true;
      const current = dispatchIsCurrent(dispatchSignal);
      if (!current) record.refused = true;
      return current;
    }),
  };
}

/**
 * `send`, and once more at once when `isCurrent` is given and the host client
 * withdrew the first send unsent before this attempt's own guard was asked:
 * it may have held it together with another caller's identical request, sent
 * only if that caller's check allowed. The second send goes only while the
 * fetch is still wanted and `isCurrent` holds, and its own guard is asked at
 * its dispatch. Nothing more after the attempt's own refusal or cancellation,
 * a send that may have reached the host, or a second withdrawal.
 */
async function sendOnceMoreIfWithdrawnUnasked<Response>(
  send: (record: DispatchGuardRecord) => Promise<Response>,
  record: DispatchGuardRecord,
  signal: AbortSignal,
  isCurrent: ((dispatchSignal: AbortSignal) => boolean) | null,
): Promise<Response> {
  try {
    return await send(record);
  } catch (error) {
    if (
      isCurrent === null ||
      !(error instanceof HostRequestAbortedError) ||
      error.mayHaveDispatched ||
      record.asked ||
      signal.aborted ||
      !isCurrent(signal)
    )
      throw error;
    return send(record);
  }
}

/** A dispatch this attempt's own guard dropped before it was sent. */
function droppedByDispatchGuard(
  error: unknown,
  record: DispatchGuardRecord,
): boolean {
  return (
    record.refused &&
    error instanceof HostRequestAbortedError &&
    !error.mayHaveDispatched
  );
}

/** What a failed request attempt throws, once it has reverted what it must. */
export function failedAttemptOutcome(
  error: unknown,
  attempt: {
    readonly guardRecord: DispatchGuardRecord;
    readonly signal: AbortSignal;
    readonly cancelCurrentFetch: () => void;
  },
): unknown {
  if (error instanceof HostBelowMinimumError) {
    // Throwing a silent cancellation alone leaves an initial fetch in
    // flight, where the recovery sweep deliberately does not reach it.
    attempt.cancelCurrentFetch();
  }
  if (droppedByDispatchGuard(error, attempt.guardRecord)) {
    // Never sent: the read was withdrawn, not failed. It reverts quietly, as
    // a refused preflight does, before Query decides on a retry; an attempt
    // already cancelled has nothing left to revert.
    if (!attempt.signal.aborted) attempt.cancelCurrentFetch();
    return new HostRequestControlFlowError("request-superseded");
  }
  return error;
}

export function runHostQueryPreflight(
  preflight: (() => void) | undefined,
  signal: AbortSignal,
  cancelCurrentFetch: () => void,
): void {
  try {
    preflight?.();
  } catch (error) {
    // A thrown silent CancelledError alone leaves the fetch active.
    if (
      error instanceof HostRequestControlFlowError &&
      error.reason === "request-superseded" &&
      !signal.aborted
    ) {
      cancelCurrentFetch();
    }
    throw error;
  }
}

/**
 * The cache entry a host query for these arguments reads, and whether the
 * bound client can execute it.
 *
 * The ONE place a host query's key is built. A caller that has to name the
 * entry a read lands in gets it from here rather than deriving it a second
 * time: a second derivation agrees until this one moves, and then it silently
 * names a different entry with every type still checking.
 */
export function useHostQueryEntry<
  Registry extends HostRpcRegistry,
  Method extends keyof Registry & keyof HostRpcRegistry & string,
>(
  args: HostQueryEntryArgs<Registry, Method>,
): {
  readonly queryKey: QueryKey;
  readonly servingHostId: string | null;
  readonly canExecute: boolean;
  readonly computerNeeded: boolean;
} {
  const readiness = useReactiveHostReadiness(args.client);
  const effectiveHostId = useEffectiveHostId();
  const serving = useAppServingDecision(args.method);
  const computerNeeded = useComputerNeededFor(readiness.hostId, args.method);
  return {
    ...hostQueryEntry<Registry, Method>({
      hostId: readiness.hostId,
      effectiveHostId,
      method: args.method,
      params: args.params,
      cacheKeyIdentity: args.cacheKeyIdentity,
      serving,
    }),
    canExecute: readiness.canExecute,
    computerNeeded,
  };
}

interface HostQueryKeyInput<
  Registry extends HostRpcRegistry,
  Method extends keyof Registry & keyof HostRpcRegistry & string,
> {
  readonly hostId: string | null;
  readonly effectiveHostId: string | null;
  readonly method: Method;
  readonly params: RequestOfMethod<Registry, Method>;
  readonly cacheKeyIdentity: ReadonlyArray<unknown> | undefined;
  /** The app's serving decision this key is built under. */
  readonly serving: HostServingDecision;
}

/**
 * The key of the entry a read of `method` lands in when `hostId`'s requester
 * carries it. Exported for a caller outside a render that reads what such a
 * read has already answered: it names the entry through the same builder.
 */
export function hostQueryEntryKey<
  Registry extends HostRpcRegistry,
  Method extends keyof Registry & keyof HostRpcRegistry & string,
>(input: HostQueryKeyInput<Registry, Method>): QueryKey {
  return hostQueryEntry(input).queryKey;
}

function hostQueryEntry<
  Registry extends HostRpcRegistry,
  Method extends keyof Registry & keyof HostRpcRegistry & string,
>(
  input: HostQueryKeyInput<Registry, Method>,
): {
  readonly servingHostId: string | null;
  readonly queryKey: QueryKey;
} {
  // Keyed by the peer that ANSWERS, not the host the caller named: the client
  // routes an account-wide method to the serving peer that answers it and an
  // input-device method to the selected host whatever requester carried it,
  // so keying by the caller would file one answer under every host and miss
  // the serving tier's recovery sweeps. A move of the answering peer is one
  // new key, so one refetch.
  const servingHostId = hostRpcServingTierHostId(
    input.method,
    input.hostId,
    readProcessHostRpcTierPlan(),
    input.effectiveHostId,
    input.serving,
    callEnvironmentIdOf(input.params),
  );
  return {
    servingHostId,
    queryKey: [
      ...queryKeys.hostMethod<Registry, Method>(
        servingHostId,
        input.method,
        input.params,
      ),
      ...(input.cacheKeyIdentity ?? []),
    ],
  };
}

/**
 * The `queryHash` of the entry a `useHostQuery` with these arguments reads.
 *
 * For a caller that has to say "the read I am RENDERING is this one" — holding
 * evidence against a read, or watching one entry's state. It is computed from
 * the SAME inputs and the same key builder as the read, in the same render, so
 * the two move together. A cache-side answer cannot do that: TanStack moves an
 * observer to its new key in an EFFECT (`useBaseQuery`) while handing the
 * render its new key's data, so for exactly the render in which the key changes
 * the cache still has the observer on the old entry — and that is the render a
 * caller judging freshly-read data decides in.
 *
 * Hashed by the query client, so it is the spelling the cache files the entry
 * under, including the app's own `queryKeyHashFn`.
 */
export function useHostQueryEntryHash<
  Registry extends HostRpcRegistry,
  Method extends keyof Registry & keyof HostRpcRegistry & string,
>(args: HostQueryEntryArgs<Registry, Method>): string {
  const queryClient = useQueryClient();
  const { queryKey } = useHostQueryEntry<Registry, Method>(args);
  return queryClient.defaultQueryOptions({ queryKey }).queryHash;
}

/**
 * A host read's result, and whether the read needs a computer this app cannot
 * reach (`useComputerNeededFor`). When `computerNeeded` is true the read has
 * settled, or is settling, on an `E_COMPUTER_NEEDED` refusal and nothing was
 * sent: a surface draws its computer-needed state instead of waiting.
 */
export type HostQueryResult<TData> = UseQueryResult<TData, HostRpcError> & {
  readonly computerNeeded: boolean;
};

/** The cache slot selected by a single query in this render. */
export type SingleHostQueryResult<TData> = HostQueryResult<TData> & {
  readonly entryHash: string;
};

function hasComputerNeeded<TResult extends object>(
  result: TResult,
): result is TResult & { readonly computerNeeded: boolean } {
  return "computerNeeded" in result;
}

/**
 * `result` with `computerNeeded` beside it. A view over the result rather
 * than a copy: TanStack tracks which fields a render reads, and spreading the
 * result would read, and so subscribe to, every one of them.
 */
export function withComputerNeeded<TResult extends object>(
  result: TResult,
  computerNeeded: boolean,
): TResult & { readonly computerNeeded: boolean } {
  return hostQueryView(result, computerNeeded, null);
}

function hostQueryView<TResult extends object>(
  result: TResult,
  computerNeeded: boolean,
  entryHash: (() => string) | null,
): TResult & { readonly computerNeeded: boolean } {
  const view = new Proxy(result, {
    get: (target, key, receiver) => {
      if (key === "computerNeeded") return computerNeeded;
      if (key === "entryHash" && entryHash !== null) return entryHash();
      return Reflect.get(target, key, receiver);
    },
    has: (target, key) =>
      key === "computerNeeded" ||
      (key === "entryHash" && entryHash !== null) ||
      Reflect.has(target, key),
  });
  if (!hasComputerNeeded(view)) {
    throw new Error("The computer-needed view lost its field");
  }
  return view;
}

function hasQueryEntryHash<TResult extends object>(
  result: TResult,
): result is TResult & { readonly entryHash: string } {
  return "entryHash" in result;
}

function withQueryEntryHash<TResult extends object>(
  result: TResult,
  computerNeeded: boolean,
  entryHash: () => string,
): TResult & { readonly computerNeeded: boolean; readonly entryHash: string } {
  const view = hostQueryView(result, computerNeeded, entryHash);
  if (!hasQueryEntryHash(view))
    throw new Error("The query view lost its entry hash");
  return view;
}

/**
 * Thin typed wrapper over TanStack `useQuery`.
 *
 * Emits a request through the bound `HostClient` every time the active
 * host id changes - `["host", hostId, method, params]` is what
 * `HostClient` invalidates, so the query refetches automatically when the
 * client announces a host/auth/availability transition. When no client is
 * bound (or readiness has not yet settled) the query is disabled to avoid a
 * `HostRpcError` blast.
 */
export function useHostQuery<
  Registry extends HostRpcRegistry,
  Method extends keyof Registry & keyof HostRpcRegistry & string,
  // Inferred from a `select` alone (`NoInfer` on the result): a caller that
  // returns the result as a `UseQueryResult` must not choose it by context.
  TSelected = ResponseOfMethod<Registry, Method>,
>(
  args: UseHostQueryOptions<Registry, Method, TSelected>,
): SingleHostQueryResult<NoInfer<TSelected>> {
  return useHostQueryWithResponseMap<
    Registry,
    Method,
    ResponseOfMethod<Registry, Method>,
    undefined,
    TSelected
  >({
    ...args,
    mapResponse: (mapArgs) => mapArgs.response,
  });
}

/**
 * `useHostQuery` generalized with a caller-supplied response-to-cache
 * transform. See `UseHostQueryWithResponseMapOptions.mapResponse` for why
 * this exists instead of a plain `select` (which never persists back into
 * the shared cache entry other observers of the same key read).
 */
export function useHostQueryWithResponseMap<
  Registry extends HostRpcRegistry,
  Method extends keyof Registry & keyof HostRpcRegistry & string,
  TData,
  TRequestContext = undefined,
  TSelected = TData,
>(
  args: UseHostQueryWithResponseMapOptions<
    Registry,
    Method,
    TData,
    TRequestContext,
    TSelected
  >,
): SingleHostQueryResult<NoInfer<TSelected>> {
  const { client, method, params, mapResponse } = args;
  const queryClient = useQueryClient();
  const conditionPollCoordinator =
    getConditionPollEpisodeCoordinator(queryClient);
  const {
    queryKey,
    servingHostId,
    canExecute,
    computerNeeded: needsComputer,
  } = useHostQueryEntry<Registry, Method>({
    client,
    method,
    params,
    cacheKeyIdentity: args.cacheKeyIdentity,
  });
  const poolDraftsDirectory = (payload: unknown): boolean =>
    method === "epic.listCloudChats" &&
    servingHostId === POOL_HOST_ID &&
    typeof payload === "object" &&
    payload !== null &&
    "taskId" in payload &&
    typeof payload.taskId === "string" &&
    payload.taskId === args.poolDraftsScopeId?.();
  const requiresComputer = (payload: unknown) =>
    needsComputer && !poolDraftsDirectory(payload);
  const computerNeeded = requiresComputer(params);
  const checkAnswerer =
    readProcessHostRpcTierPlan().pool !== null &&
    (hostRpcRouteOf(method) === "account-wide" ||
      hostRpcRouteOf(method) === "account-wide-stream");
  const baseOptions = args.options ?? {};
  useProvidersChangedHost(
    (method === "agent.gui.listModels" ||
      method === "agent.gui.listCommands") &&
      baseOptions.enabled !== false &&
      baseOptions.subscribed !== false
      ? servingHostId
      : null,
  );
  const { meta, poll, select, ...queryOptionsWithoutReservedFields } =
    baseOptions;
  const tablePollingOptions = conditionPollCoordinator.pollOptionsFor(
    method,
    poll,
  );
  // Opted in, a dispatch withdrawn before its own check was asked is sent
  // once more while this check holds.
  const resendIsCurrent =
    args.resendJoinedWithdrawal === true
      ? (args.dispatchIsCurrent ?? null)
      : null;
  const cancelCurrentFetch = (): void => {
    void queryClient.cancelQueries(
      { queryKey, exact: true },
      { revert: true, silent: true },
    );
  };
  // The boundary normalizes every non-control-flow failure into the declared
  // `HostRpcError`, including throws from caller-supplied `mapResponse`.
  // Coordinator control flow deliberately remains TanStack cancellation.
  const request = ({
    signal,
    queryKey: key,
  }: QueryFunctionContext): Promise<TData> =>
    withHostQueryErrorBoundary(method, async () => {
      if (method === "providers.list") accountFetch(key, signal);
      const guardRecord: DispatchGuardRecord = {
        asked: false,
        refused: false,
      };
      try {
        // Refused here as dispatch would refuse it, so nothing is sent.
        if (computerNeeded) throw computerNeededError(method);
        if (client === null) {
          throw hostClientUnavailableError(method);
        }
        runHostQueryPreflight(args.preflight, signal, cancelCurrentFetch);
        // The payload, which is `params` unless a caller derives one per
        // dispatch - see `buildRequest`. Read BEFORE the ordering fence below so
        // that fence remains the last thing captured before the request leaves.
        const buildRequest = args.buildRequest;
        const payload =
          buildRequest === undefined ? params : buildRequest(params);
        // A queued read can outlive the viewer's drafts scope.
        if (requiresComputer(payload)) throw computerNeededError(method);
        const requirement = args.requiredHostMethodVersion?.() ?? null;
        const requestContext = args.captureRequestContext?.(signal);
        if (
          checkAnswerer &&
          readServingTierHostId(
            method,
            client.getActiveHostId(),
            null,
            payload,
          ) !== servingHostId
        ) {
          // A queued retry can outlive its key's routing decision.
          cancelCurrentFetch();
          throw new HostRequestControlFlowError("authority-superseded");
        }
        const acceptModelCatalog = beginModelCatalogRead({
          method,
          client,
          hostId: servingHostId,
          queryClient,
          queryKey,
          signal,
        });
        let response: ResponseOfMethod<Registry, Method>;
        if (dispatchesWithOptions(args)) {
          const send = (record: DispatchGuardRecord) =>
            client.requestWithOptions(method, payload, {
              responseTimeoutMs: args.responseTimeoutMs ?? null,
              copyReadRetryId: args.copyReadRetryId,
              idempotencyKey: null,
              requiredHostMethodVersion: requirement,
              signal,
              ...dispatchLifetime(signal, args.dispatchIsCurrent, record),
            });
          response = await sendOnceMoreIfWithdrawnUnasked(
            send,
            guardRecord,
            signal,
            resendIsCurrent,
          );
        } else if (requirement !== null) {
          response = await client.requestWithSignalRequiringHostMethodVersion(
            method,
            payload,
            signal,
            requirement,
          );
        } else {
          response = await client.requestWithSignal(method, payload, signal);
        }
        return await mapResponse({
          response: acceptModelCatalog(response),
          queryClient,
          queryKey,
          requestContext,
          signal,
        });
      } catch (error) {
        throw failedAttemptOutcome(error, {
          guardRecord,
          signal,
          cancelCurrentFetch,
        });
      }
    });

  const finalOptions = queryOptions<TData, HostRpcError, TSelected>({
    ...queryOptionsWithoutReservedFields,
    ...tablePollingOptions,
    ...(method === "agent.gui.listModels" &&
    baseOptions.structuralSharing === undefined
      ? { structuralSharing: shareModelCatalogResult }
      : {}),
    // The refusal is lasting until a computer serves, which moves the key.
    ...(computerNeeded ? { retry: false } : {}),
    // With a `select`, TanStack shares the selected value through this
    // function too. A part of the answer never carries the recorded
    // capability, so it is shared as plain data.
    ...(method === "host.status" ? { structuralSharing: shareHostStatus } : {}),
    ...(method === "epic.getTaskContexts"
      ? {
          structuralSharing: (previous: unknown, incoming: unknown) => {
            const share = baseOptions.structuralSharing;
            let shared: unknown = incoming;
            if (typeof share === "function") shared = share(previous, incoming);
            else if (share !== false)
              shared = replaceEqualDeep(previous, incoming);
            return admitTaskContextsWrite(queryKey, shared);
          },
        }
      : {}),
    select:
      select === undefined ? undefined : guardedHostSelect(select, method),
    queryKey,
    queryFn: request,
    // The builder's stamp is an identity input to the coordinator. It must
    // be written after caller meta so no observer can replace the method.
    meta: stampHostRpcMethod(meta, method),
    // A function-form `enabled` must still be evaluated per-query - not
    // collapsed to a boolean up front - or a caller's dynamic condition is
    // silently replaced by "always true" the moment a client is bound.
    enabled: (query) => {
      // A computer-needed read runs, to settle on its refusal at once,
      // rather than waiting for a host that will not come.
      if (!computerNeeded && (client === null || !canExecute)) return false;
      const callerEnabled = args.options?.enabled;
      return typeof callerEnabled === "function"
        ? callerEnabled(query)
        : (callerEnabled ?? true);
    },
  });
  const result = useQuery<TData, HostRpcError, TSelected>(finalOptions);
  return withQueryEntryHash(
    result,
    computerNeeded,
    () => queryClient.defaultQueryOptions(finalOptions).queryHash,
  );
}

function shareHostStatus(previous: unknown, next: unknown): unknown {
  const supported = hostStatusSupportsIdleActivation(next);
  // A new connection can return the same wire fields with a different
  // capability. Keep the ordinary data sharing when the evidence agrees.
  if (hostStatusSupportsIdleActivation(previous) !== supported) return next;
  const shared = replaceEqualDeep(previous, next);
  noteHostUpdateIdleCapability("host.status", shared, supported);
  return shared;
}

export interface UseHostMutationOptions<
  Registry extends VersionedRpcRegistry,
  Method extends keyof Registry & string,
  TContext = unknown,
  TVariables = RequestOfMethod<Registry, Method>,
> {
  /** Resolve per mutation when a batch contains targets on different hosts. */
  readonly client:
    | HostRequester<Registry>
    | null
    | ((variables: TVariables) => HostRequester<Registry> | null);
  readonly method: Method;
  readonly options: Omit<
    UseMutationOptions<
      ResponseOfMethod<Registry, Method>,
      HostRpcError,
      TVariables,
      TContext
    >,
    "mutationFn"
  > | null;
  readonly mapVariables: (
    variables: TVariables,
  ) => RequestOfMethod<Registry, Method>;
  /**
   * Validates or transforms the mapped request immediately before dispatch,
   * using the captured client that will send it. A preparation failure stays
   * inside the mutation boundary, like a `mapVariables` failure.
   */
  readonly prepareRequest?:
    | ((
        request: RequestOfMethod<Registry, Method>,
        client: HostRequester<Registry>,
      ) => Promise<RequestOfMethod<Registry, Method>>)
    | undefined;
  /** Called just before the request is sent, on its client, so the app remembers what the save will propose. */
  readonly followSettingsSave?:
    | SettingsSaveFollow<Registry, Method>
    | undefined;
  /** Runs at the raw-response boundary, before TanStack lifecycle callbacks. */
  readonly onResponse?: (
    response: ResponseOfMethod<Registry, Method>,
    variables: TVariables,
  ) => void;
  /**
   * A version floor this mutation's DISPATCH must clear, evaluated at dispatch
   * so it can read live state (an auth verdict that only some sessions gate
   * on), and enforced against the handshake of the connection carrying the
   * frame - see `HostRequestOptions.requiredHostMethodVersion`.
   *
   * There used to be an async `preflight` option here, and this replaced its
   * only user rather than joining it. A pre-flight probe runs on its OWN
   * connection, so it establishes a fact about a host process that can be
   * replaced before the mutation is written - for a floor that exists to stop
   * a write from landing on an older resolver, that is the entire failure
   * mode, and an option shaped to invite it is worth not having. Returning
   * `null` dispatches with no floor.
   */
  readonly requiredHostMethodVersion?: (
    variables: TVariables,
  ) => RequiredHostMethodVersion | null;
  /**
   * A stable RETRY IDENTITY for this dispatch, evaluated per mutation so it can
   * read the ids the variables carry (`epic.create` keys on the `epicId` it is
   * minting). A non-null key routes the dispatch through
   * `HostRequester.requestWithOptions`, which is the only entry point that can
   * express a key AND the `requiredHostMethodVersion` floor above at once.
   * Returning `null` - and omitting the option - dispatches exactly as before.
   *
   * READ THE ALLOWLIST on `HostRequester.requestWithIdempotencyKey` before
   * adding a caller. A key promises that a SECOND arrival of these bytes is the
   * same intent, which for a create is only true because hash-only content
   * keeps the params byte-identical across a replay; for anything else it is a
   * way to have a command applied twice under one name.
   */
  readonly idempotencyKey?: (variables: TVariables) => string | null;
  /** Use the original press when an operation issues several mutations. */
  readonly writePressFor?: (variables: TVariables) => WritePress;
  /** Keep a refused write pending on its original press, before any settlement. */
  readonly sendPending?: (
    client: HostRequester<Registry>,
    request: RequestOfMethod<Registry, Method>,
    send: () => Promise<ResponseOfMethod<Registry, Method>>,
    signal: AbortSignal | undefined,
  ) => Promise<ResponseOfMethod<Registry, Method>>;
  /**
   * Substitutes the response the rest of the mutation sees, with the ability to
   * SEND AGAIN first.
   *
   * It exists for one shape: a 2xx body that is a refusal the client itself can
   * remedy. `epic.create`'s `missing-attachment-bytes` is that - the host could
   * not find bytes for a hash the message referenced, and the fix is to
   * re-upload and ask again - and it must be handled BELOW every refusal arm,
   * because all three of them (`onSuccess`, the create's own `.then`, the
   * landing submission's `.then`) fire on the first refusal they see and one of
   * them tears down state a retry still needs. Running inside `mutationFn` is
   * what makes "only the final outcome reaches them" true.
   *
   * `redispatch` is the mutation function's OWN dispatch closure, already
   * wrapped by {@link mapDispatchError} - same client, method, params, key and
   * version floor - because the caller of this seam holds none of those and a
   * hand-rolled second request would differ from the first in ways no type
   * would catch (a floor refusal reading differently, a key going missing and
   * turning the retry into a second create).
   *
   * Deliberately NOT the removed `preflight`: that probed on its own connection
   * before the write, so it established a fact about a host process that could
   * be replaced before the write landed. This acts on the write's own answer.
   */
  readonly resolveResponse?: (
    response: ResponseOfMethod<Registry, Method>,
    variables: TVariables,
    redispatch: () => Promise<ResponseOfMethod<Registry, Method>>,
    // Any other leg it sends goes out on this press (`sendOnPress`).
    press: WritePress,
  ) => Promise<ResponseOfMethod<Registry, Method>>;
  /**
   * Re-shapes an error thrown by the DISPATCH before the boundary normalizes
   * it. Scoped to the dispatch on purpose: a `mapVariables` throw is already
   * the caller's own error and needs no translation.
   *
   * The case it exists for is a refusal whose CONDITION a surface already has
   * copy for, decided one layer lower than that copy lives - a
   * `requiredHostMethodVersion` refusal is the same "this host cannot serve an
   * unverified create" the composer states inline, and the user should read
   * the same sentence wherever it is decided. Returning `cause` unchanged is
   * the identity, and omitting the option is the same thing.
   */
  readonly mapDispatchError?: (
    cause: unknown,
    variables: TVariables,
  ) => unknown;
  /** Cancellation is read at the actual dispatch, including redispatch. */
  readonly signalFor?:
    | ((variables: TVariables) => AbortSignal | undefined)
    | null;
  /** A lifetime that also gates a queued transport dispatch. */
  readonly dispatchSignalFor?:
    | ((variables: TVariables) => AbortSignal | undefined)
    | null;
  /** A verified authority held until the request leaves the queue and settles. */
  readonly admitDispatch?: HostDispatchAdmissionFor<TVariables> | undefined;
}

export interface HostDispatchAdmission {
  readonly signal: AbortSignal;
  readonly release: () => void;
}

export type HostDispatchAdmissionFor<TVariables> = (
  variables: TVariables,
) => Promise<HostDispatchAdmission>;

type FollowSettingsSave<
  Registry extends VersionedRpcRegistry,
  Method extends keyof Registry & string,
> = (
  request: RequestOfMethod<Registry, Method>,
  client: HostRequester<Registry>,
  origin: SettingsSaveOrigin,
) => Promise<PendingSettingsSave>;

/** The caller passes `source` in, so this module reaches no hook module. */
export interface SettingsSaveFollow<
  Registry extends VersionedRpcRegistry,
  Method extends keyof Registry & string,
> {
  readonly source: EnvironmentCloudSource | null;
  readonly follow: FollowSettingsSave<Registry, Method>;
  /** The caller's answer to a save the service took, in the host answer's shape. */
  readonly answerSaved: (
    saved: ServiceSaveAnswer<Registry, Method>,
  ) => Promise<ResponseOfMethod<Registry, Method>>;
}

/** What the caller answers a save the service took from: the computer already has it. */
export interface ServiceSaveAnswer<
  Registry extends VersionedRpcRegistry,
  Method extends keyof Registry & string,
> {
  readonly request: RequestOfMethod<Registry, Method>;
  readonly client: HostRequester<Registry>;
  readonly saved: ServiceSave;
  /**
   * Sends the save to the computer, for a save with a part that is the
   * computer's own: holding the service's value now, it saves that part.
   */
  readonly send: () => Promise<ResponseOfMethod<Registry, Method>>;
}

interface PressedSettingsSave<
  Registry extends VersionedRpcRegistry,
  Method extends keyof Registry & string,
> {
  readonly follow: SettingsSaveFollow<Registry, Method>;
  readonly origin: SettingsSaveOrigin;
  readonly client: HostRequester<Registry> | null;
}

export interface PressedHostWrite<
  Registry extends VersionedRpcRegistry,
  Method extends keyof Registry & string,
> {
  readonly write: WritePress;
  readonly settings: PressedSettingsSave<Registry, Method> | null;
}

/**
 * Thin typed wrapper over TanStack `useMutation` that dispatches the
 * caller's params straight into `HostClient.request`.
 */
export function useHostMutation<
  Registry extends VersionedRpcRegistry,
  Method extends keyof Registry & string,
  TContext = unknown,
  TVariables = RequestOfMethod<Registry, Method>,
>(
  args: UseHostMutationOptions<Registry, Method, TContext, TVariables>,
): UseMutationResult<
  ResponseOfMethod<Registry, Method>,
  HostRpcError,
  TVariables,
  TContext
> {
  const press = useWritePress();
  return usePressCapturedMutation<
    ResponseOfMethod<Registry, Method>,
    HostRpcError,
    TVariables,
    PressedHostWrite<Registry, Method>,
    TContext
  >(
    (variables) => {
      const write = args.writePressFor?.(variables) ?? press();
      const follow = args.followSettingsSave;
      if (follow === undefined) return { write, settings: null };
      try {
        return {
          write,
          settings: {
            follow,
            origin: captureSettingsSaveOrigin(follow.source),
            client:
              typeof args.client === "function"
                ? args.client(variables)
                : args.client,
          },
        };
      } catch (error) {
        throw toHostRpcError(error, args.method);
      }
    },
    {
      ...withHostMutationLifecycleBoundary(args.method, args.options ?? {}),
      // Boundary-wrapped so a throw inside the caller-supplied `mapVariables`
      // (pre-flight validation) surfaces as the declared `HostRpcError`.
      mutationFn: (variables, pressed) =>
        dispatchHostMutation(args, variables, pressed),
    },
  );
}

/** Dispatches one addressed mutation through the same request boundary as the hook. */
export function dispatchHostMutation<
  Registry extends VersionedRpcRegistry,
  Method extends keyof Registry & string,
  TVariables,
>(
  args: Omit<
    UseHostMutationOptions<Registry, Method, unknown, TVariables>,
    "options" | "followSettingsSave"
  >,
  variables: TVariables,
  { write, settings }: PressedHostWrite<Registry, Method>,
): Promise<ResponseOfMethod<Registry, Method>> {
  return failedOnPress(write, args.method, null, () =>
    dispatchOnPress(args, variables, write, settings),
  );
}

function dispatchOnPress<
  Registry extends VersionedRpcRegistry,
  Method extends keyof Registry & string,
  TVariables,
>(
  args: Omit<
    UseHostMutationOptions<Registry, Method, unknown, TVariables>,
    "options" | "followSettingsSave"
  >,
  variables: TVariables,
  write: WritePress,
  settings: PressedSettingsSave<Registry, Method> | null,
): Promise<ResponseOfMethod<Registry, Method>> {
  return withHostMutationErrorBoundary(args.method, async () => {
    let client: HostRequester<Registry> | null;
    if (settings !== null) {
      client = settings.client;
    } else if (typeof args.client === "function") {
      client = args.client(variables);
    } else {
      client = args.client;
    }
    if (client === null) {
      return Promise.reject<ResponseOfMethod<Registry, Method>>(
        hostClientUnavailableError(args.method),
      );
    }
    const mapped = args.mapVariables(variables);
    const params =
      args.prepareRequest === undefined
        ? mapped
        : await args.prepareRequest(mapped, client);
    const requirement = args.requiredHostMethodVersion?.(variables) ?? null;
    const idempotencyKey = args.idempotencyKey?.(variables) ?? null;
    // A keyed dispatch carries both retry identity and version floor.
    const dispatchWithAdmission = (
      admission: AbortSignal | undefined,
    ): Promise<ResponseOfMethod<Registry, Method>> => {
      const signal = args.signalFor?.(variables) ?? undefined;
      const queued = args.dispatchSignalFor?.(variables) ?? undefined;
      let dispatchSignal = queued ?? admission;
      if (queued !== undefined && admission !== undefined) {
        dispatchSignal = guardHostDispatch(
          anyAbortSignal([queued, admission]),
          () =>
            hostDispatchIsCurrent(queued) && hostDispatchIsCurrent(admission),
        );
      }
      signal?.throwIfAborted();
      if (idempotencyKey !== null || dispatchSignal !== undefined) {
        return client.requestWithOptions(args.method, params, {
          idempotencyKey,
          // The method's own scheduling budget. A keyed create is a small
          // INTERACTIVE request once its images travel by hash, so there is
          // nothing to extend - and the policy table REFUSES a budget it
          // does not declare for the method.
          responseTimeoutMs: null,
          requiredHostMethodVersion: requirement,
          signal,
          ...(dispatchSignal === undefined ? {} : { dispatchSignal }),
        });
      }
      if (requirement !== null)
        return client.requestWithSignalRequiringHostMethodVersion(
          args.method,
          params,
          signal,
          requirement,
        );
      return signal === undefined
        ? client.request(args.method, params)
        : client.requestWithSignal(args.method, params, signal);
    };
    const admitDispatch = args.admitDispatch;
    const dispatch =
      admitDispatch === undefined
        ? () => dispatchWithAdmission(undefined)
        : async () => {
            const admission = await admitDispatch(variables);
            try {
              admission.signal.throwIfAborted();
              const response = await dispatchWithAdmission(admission.signal);
              admission.signal.throwIfAborted();
              return response;
            } finally {
              admission.release();
            }
          };
    const mapDispatchError = args.mapDispatchError;
    // `.catch` directly on the dispatch, never chained after a `.then`: a
    // catch downstream of a success arm also catches what that arm throws,
    // and here that would re-map a `resolveResponse` failure into a
    // dispatch error.
    const mappedDispatch =
      mapDispatchError === undefined
        ? dispatch
        : (): Promise<ResponseOfMethod<Registry, Method>> =>
            dispatch().catch((cause: unknown) => {
              throw mapDispatchError(cause, variables);
            });
    const send = (): Promise<ResponseOfMethod<Registry, Method>> =>
      sendOnPress(write, args.method, null, mappedDispatch);
    let dispatched: ResponseOfMethod<Registry, Method>;
    if (settings !== null) {
      dispatched = await sendFollowedSave(
        pendingOnPress(
          write,
          await settings.follow.follow(params, client, settings.origin),
        ),
        send,
        (saved) =>
          settings.follow.answerSaved({
            request: params,
            client,
            saved,
            send,
          }),
      );
    } else if (args.sendPending !== undefined) {
      dispatched = await args.sendPending(
        client,
        params,
        send,
        args.signalFor?.(variables),
      );
    } else {
      dispatched = await send();
    }
    // Between the dispatch and `onResponse`, so a substituted response is
    // what every arm below sees - including the caller's `onSuccess` and
    // whatever `mutateAsync` resolves with.
    const resolveResponse = args.resolveResponse;
    const response =
      resolveResponse === undefined
        ? dispatched
        : await resolveResponse(dispatched, variables, send, write);
    args.onResponse?.(response, variables);
    return response;
  });
}

/**
 * `useHostMutation` for long-poll methods whose response is contractually
 * silent until a domain event fires (e.g. `providers.awaitLogin` blocks until
 * the OAuth child terminates): the request runs with the caller's extended
 * response-frame budget instead of the transport's default frame timeout,
 * which would misread that silence as a dead host. Dial and handshake keep
 * the transport defaults, so an unreachable host still fails fast.
 *
 * `signalFor` is the caller's cancellation of ONE wait, read per dispatch. A
 * wait whose signal aborts detaches from its request, and a request nobody
 * waits on any more is aborted (`HostRequestCoordinator.attachWaiter`), so a
 * later wait for the same params is a request of its own rather than a share
 * of that one's answer. `null` for a caller with nothing to cancel: its call
 * stays on `requestWithResponseTimeout`.
 *
 * `idempotencyKey` and `requiredHostMethodVersion` are honoured here as they
 * are on {@link useHostMutation}: a dispatch that names either, or a signal,
 * goes through `requestWithOptions`, the one entry point that carries all
 * four. A long upload needs its digest key and its version floor as much as
 * its budget.
 */
export function useHostMutationWithResponseTimeout<
  Registry extends VersionedRpcRegistry,
  Method extends keyof Registry & string,
  TContext = unknown,
  TVariables = RequestOfMethod<Registry, Method>,
>(
  args: UseHostMutationOptions<Registry, Method, TContext, TVariables> & {
    /** Choose the policy's extended wait per press, or null for the normal dispatch. */
    readonly responseTimeoutMs:
      | number
      | ((variables: TVariables) => number | null);
    readonly dispatchSignalFor?: (
      variables: TVariables,
    ) => AbortSignal | undefined;
    readonly signalFor:
      | ((variables: TVariables) => AbortSignal | undefined)
      | null;
  },
): UseMutationResult<
  ResponseOfMethod<Registry, Method>,
  HostRpcError,
  TVariables,
  TContext
> {
  const baseOptions = args.options ?? {};
  const press = useWritePress();
  return usePressCapturedMutation<
    ResponseOfMethod<Registry, Method>,
    HostRpcError,
    TVariables,
    WritePress,
    TContext
  >(press, {
    ...withHostMutationLifecycleBoundary(args.method, baseOptions),
    mutationFn: (variables, write) =>
      failedOnPress(write, args.method, null, () => {
        const responseTimeoutMs =
          typeof args.responseTimeoutMs === "function"
            ? args.responseTimeoutMs(variables)
            : args.responseTimeoutMs;
        return responseTimeoutMs === null
          ? dispatchOnPress(args, variables, write, null)
          : dispatchWithResponseTimeout(
              { ...args, responseTimeoutMs },
              variables,
              write,
            );
      }),
  });
}

function dispatchWithResponseTimeout<
  Registry extends VersionedRpcRegistry,
  Method extends keyof Registry & string,
  TContext,
  TVariables,
>(
  args: UseHostMutationOptions<Registry, Method, TContext, TVariables> & {
    readonly responseTimeoutMs: number;
    readonly dispatchSignalFor?: (
      variables: TVariables,
    ) => AbortSignal | undefined;
    readonly signalFor:
      | ((variables: TVariables) => AbortSignal | undefined)
      | null;
  },
  variables: TVariables,
  write: WritePress,
): Promise<ResponseOfMethod<Registry, Method>> {
  return withHostMutationErrorBoundary(args.method, async () => {
    const client =
      typeof args.client === "function" ? args.client(variables) : args.client;
    if (client === null) {
      return Promise.reject<ResponseOfMethod<Registry, Method>>(
        hostClientUnavailableError(args.method),
      );
    }
    const signal =
      args.signalFor === null ? undefined : args.signalFor(variables);
    const dispatchSignal = args.dispatchSignalFor?.(variables);
    const idempotencyKey = args.idempotencyKey?.(variables) ?? null;
    const requirement = args.requiredHostMethodVersion?.(variables) ?? null;
    const params = args.mapVariables(variables);
    const response = await sendOnPress(write, args.method, null, () =>
      signal === undefined &&
      dispatchSignal === undefined &&
      idempotencyKey === null &&
      requirement === null
        ? client.requestWithResponseTimeout(
            args.method,
            params,
            args.responseTimeoutMs,
          )
        : client.requestWithOptions(args.method, params, {
            responseTimeoutMs: args.responseTimeoutMs,
            idempotencyKey,
            requiredHostMethodVersion: requirement,
            signal,
            ...(dispatchSignal === undefined ? {} : { dispatchSignal }),
          }),
    );
    args.onResponse?.(response, variables);
    return response;
  });
}

export function hostClientUnavailableError(method: string): HostRpcError {
  return new HostRpcError({
    code: "RPC_ERROR",
    requestId: "client-unavailable",
    method,
    message: "Host client unavailable",
    fatalDetails: null,
  });
}

/**
 * Wraps a mutation's lifecycle callbacks (`onMutate` / `onSuccess` /
 * `onSettled`) so a throw inside them is normalized to `HostRpcError`.
 * TanStack stores a lifecycle throw in `mutation.state.error`, hands it to
 * `onError`, and rejects `mutateAsync` with it - all surfaces the declared
 * `HostRpcError` generic covers but the mutationFn boundary cannot reach.
 * TanStack awaits every mutation lifecycle callback, so the async wrappers
 * do not change observable ordering. Used by `useHostMutation` and by the
 * bespoke `useMutation` producers that declare a `HostRpcError` generic.
 */
export function withHostMutationLifecycleBoundary<TData, TVariables, TContext>(
  method: string,
  options: UseMutationOptions<TData, HostRpcError, TVariables, TContext>,
): UseMutationOptions<TData, HostRpcError, TVariables, TContext> {
  const { onMutate, onSuccess, onSettled } = options;
  return {
    ...options,
    onMutate:
      onMutate === undefined
        ? undefined
        : async (...args) => {
            try {
              return await onMutate(...args);
            } catch (error) {
              throw toHostRpcError(error, method);
            }
          },
    onSuccess:
      onSuccess === undefined
        ? undefined
        : async (...args) => {
            try {
              return await onSuccess(...args);
            } catch (error) {
              throw toHostRpcError(error, method);
            }
          },
    onSettled:
      onSettled === undefined
        ? undefined
        : async (...args) => {
            try {
              return await onSettled(...args);
            } catch (error) {
              throw toHostRpcError(error, method);
            }
          },
  };
}
