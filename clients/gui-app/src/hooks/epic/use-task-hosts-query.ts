import { useCallback, useMemo, useSyncExternalStore } from "react";
import {
  replaceEqualDeep,
  useQueryClient,
  type Query,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type {
  RequestContextProvider,
  RequestContextSubscription,
} from "@traycer-clients/shared/auth/request-context-provider";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  isTransientHostRpcFailure,
  type HostRpcError,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { TaskHostRow } from "@traycer/protocol/host/task-host-summary";
import {
  useCloudChatHasCloudAuthorization,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
import {
  useHostQueryEntryHash,
  useHostQueryWithResponseMap,
  type SingleHostQueryResult,
} from "@/hooks/host/use-host-query";
import { cloudChatListCacheKeyIdentity } from "@/lib/chats/cloud-chat-list-cache";
import { isRecord } from "@/lib/editor/prosemirror-json";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

type TaskHostsResponse = ResponseOfMethod<
  HostRpcRegistry,
  "epic.listTaskHosts"
>;

type TaskHostsResult = UseQueryResult<TaskHostsResponse, HostRpcError>;

/** How long an answer is reused before a newly mounted reader asks again. */
const TASK_HOSTS_STALE_MS = 30_000;

/**
 * Transient failures a read retries before it stops, once no reader that
 * polls holds its entry.
 */
const TASK_HOSTS_TRANSIENT_RETRIES = 3;

/** Marks the observer of a reader that polls, in its query options' meta. */
const POLLING_READER = "taskHostsPollingReader";

/**
 * `epic.listTaskHosts`: the task's hosts with their
 * owner principal and reach, through the epic session's host, as the cloud
 * chat list is read. ACL-filtered per viewer, so the key carries the viewer;
 * the reach is the server's, from the credential the serving host sends.
 */
export function useTaskHosts(
  client: HostClient<HostRpcRegistry> | null,
  taskId: string,
): TaskHostsResult {
  // Permanent ends can arrive after the host leaves every live list.
  return useTaskHostsRead(client, taskId, { enabled: true, poll: true });
}

/**
 * The same read for a reader that needs the hosts only while it is mounted:
 * one entry with {@link useTaskHosts}, the same viewer and cloud gates and
 * preflight, and an answer reused while fresh. It polls nothing. A remount
 * after the answer went stale asks again, a new viewer reads its own entry,
 * and a returning cloud verdict re-asks a refused or in-flight read
 * ({@link subscribeTaskHostRefusalReset}).
 */
export function useTaskHostsWithoutPoll(
  client: HostClient<HostRpcRegistry> | null,
  taskId: string,
  enabled: boolean,
): SingleHostQueryResult<TaskHostsResponse> {
  return useTaskHostsRead(client, taskId, { enabled, poll: false });
}

function useTaskHostsRead(
  client: HostClient<HostRpcRegistry> | null,
  taskId: string,
  read: { readonly enabled: boolean; readonly poll: boolean },
): SingleHostQueryResult<TaskHostsResponse> {
  const queryClient = useQueryClient();
  const eras = authorizationErasOf(queryClient);
  const viewerUserId = useCloudChatViewerId();
  const cloudAuthorized = useCloudChatHasCloudAuthorization();
  const params = useMemo(() => ({ taskId }), [taskId]);
  const entry = {
    cacheKeyIdentity: cloudChatListCacheKeyIdentity(viewerUserId),
    client,
    method: "epic.listTaskHosts" as const,
    params,
  };
  const entryHash = useHostQueryEntryHash<
    HostRpcRegistry,
    "epic.listTaskHosts"
  >(entry);
  return useHostQueryWithResponseMap<
    HostRpcRegistry,
    "epic.listTaskHosts",
    TaskHostsResponse,
    number
  >({
    ...entry,
    preflight: cloudVerdictPreflight("epic.listTaskHosts"),
    // Each attempt, retries included, is marked with the era it is sent in,
    // and its answer carries that mark into the cache: an answer is judged by
    // the attempt that produced it, whichever attempt the entry ran since.
    captureRequestContext: () => eras.era,
    mapResponse: ({ response, requestContext }) => {
      const answer = { ...response };
      if (requestContext !== undefined)
        eras.answers.set(answer, requestContext);
      return answer;
    },
    options: {
      // The entry keeps the object it holds when an answer is unchanged, so
      // that object takes the mark of the answer that confirmed it.
      structuralSharing: (previous, incoming) => {
        const shared = replaceEqualDeep(previous, incoming);
        const era = isRecord(incoming) ? eras.answers.get(incoming) : undefined;
        if (era !== undefined && isRecord(shared))
          eras.answers.set(shared, era);
        return shared;
      },
      enabled:
        read.enabled &&
        cloudAuthorized &&
        taskId.length > 0 &&
        viewerUserId.length > 0,
      staleTime: TASK_HOSTS_STALE_MS,
      poll: read.poll,
      meta: read.poll ? { [POLLING_READER]: true } : undefined,
      // Retry transport failures; refusals wait for a scheduled refresh or a
      // renewed credential instead of entering a retry loop. The rule is the
      // same for every reader of the entry, because a read in flight retries
      // by the rule of the reader that started it whoever holds it now: a
      // reader that polls keeps retrying while it holds the entry, and the
      // retries are bounded once only readers that do not poll are left.
      retry: (failureCount, error) =>
        isTransientHostRpcFailure(error) &&
        (failureCount < TASK_HOSTS_TRANSIENT_RETRIES ||
          pollingReaderHolds(queryClient, entryHash)),
    },
  });
}

function pollingReaderHolds(
  queryClient: QueryClient,
  entryHash: string,
): boolean {
  const query = queryClient.getQueryCache().get(entryHash);
  return (
    query !== undefined &&
    query.observers.some(
      (observer) => observer.options.meta?.[POLLING_READER] === true,
    )
  );
}

/**
 * Re-asks the task-host reads a returning cloud verdict can change, each time
 * a session is promoted to one. A refusal is terminal (`retry` above), so a
 * consumer that stays mounted on one would otherwise never ask again after
 * the verdict that was missing returns. A mounted read fetches again; an
 * unmounted one fetches on its next mount.
 *
 * Two kinds of read are re-asked: those that failed, and those still in
 * flight, which were dispatched before the verdict (the preflight gates
 * dispatch on it) and whose answer would land stale - a refusal settling
 * after this reset would stay terminal. The in-flight ones are cancelled
 * first, silently and without reverting, so no late answer lands.
 *
 * Only reads keyed to the viewer the verdict names are touched. The reads are
 * ACL-filtered per viewer, so refetching another viewer's entry would store
 * this viewer's answer under that viewer's key and serve it fresh when they
 * return; their entries wait for their own verdict.
 */
export function subscribeTaskHostRefusalReset(args: {
  readonly requestContextProvider: Pick<
    RequestContextProvider,
    "onSessionVerified"
  >;
  readonly queryClient: QueryClient;
}): RequestContextSubscription {
  return args.requestContextProvider.onSessionVerified((era) => {
    const viewer = era.identity;
    if (viewer === null) return;
    // Picked BEFORE the cancel and the reset: `resetQueries` re-applies its
    // filter to choose what to refetch, so a status filter would leave a read
    // reset and idle.
    const stale = new Set(
      args.queryClient.getQueryCache().findAll({
        predicate: (query) =>
          (query.state.status === "error" ||
            query.state.fetchStatus === "fetching") &&
          hostQueryKeys.matchesMethodOnAnyHost(
            query.queryKey,
            "epic.listTaskHosts",
          ) &&
          // `useTaskHosts` keys the viewer as the last segment.
          query.queryKey.at(-1) === viewer,
      }),
    );
    if (stale.size === 0) return;
    // Only a read the reset below refetches, one a reader holds enabled, is
    // re-asked here; another is left to the return's own re-ask.
    const eras = authorizationErasOf(args.queryClient);
    for (const query of stale) {
      if (query.isActive()) eras.reasked.set(query, eras.era);
    }
    const picked = { predicate: (query: Query) => stale.has(query) };
    // Cancel and reset in this one turn. The viewer is a fact about this
    // moment: awaiting the cancel would let a newer viewer's credential commit
    // before the refetch, which would then store that viewer's answer under
    // this viewer's key.
    void args.queryClient.cancelQueries(picked, {
      revert: false,
      silent: true,
    });
    void args.queryClient.resetQueries(picked);
  });
}

/**
 * The cloud-authorization era a query client's task-host reads are judged
 * in. It moves each time authorization comes back after a loss. An answer
 * carries the era its attempt was sent in, so an answer to a read sent before
 * the return is known for what it is whatever the clock says, and whenever it
 * lands. Per query client, so each client's reads are judged by the return
 * that re-asked them.
 */
interface AuthorizationEras {
  era: number;
  readonly listeners: Set<() => void>;
  /** Each answer held, by the era its attempt was sent in. */
  readonly answers: WeakMap<object, number>;
  /**
   * Each read {@link subscribeTaskHostRefusalReset} re-asked, by the era it
   * did so in.
   */
  readonly reasked: WeakMap<Query, number>;
}

const authorizationEras = new WeakMap<QueryClient, AuthorizationEras>();

function authorizationErasOf(queryClient: QueryClient): AuthorizationEras {
  let eras = authorizationEras.get(queryClient);
  if (eras === undefined) {
    eras = {
      era: 0,
      listeners: new Set(),
      answers: new WeakMap(),
      reasked: new WeakMap(),
    };
    authorizationEras.set(queryClient, eras);
  }
  return eras;
}

/**
 * Starts a new era each time cloud authorization comes back after a loss, and
 * re-asks the viewer's task-host reads once. An answer to a read sent before
 * is a cloud projection from before the loss: a reader that acts on the hosts
 * it names uses only one sent since ({@link useCurrentTaskHosts}). The
 * invalidation cancels a read still in flight from before the loss and asks
 * once for every tab reading the entry; a read nobody holds asks on its next
 * mount. Only the viewer the authorization came back for is touched, for the
 * reason {@link subscribeTaskHostRefusalReset} gives.
 */
export function subscribeTaskHostAuthorizationReturn(args: {
  readonly queryClient: QueryClient;
}): () => void {
  const eras = authorizationErasOf(args.queryClient);
  let stopped = false;
  let authorized = authorizesCloudCapability(useAuthStore.getState().status);
  const stopAuthorization = useAuthStore.subscribe((state) => {
    const next = authorizesCloudCapability(state.status);
    if (next === authorized) return;
    authorized = next;
    if (!next) return;
    eras.era += 1;
    const era = eras.era;
    for (const listener of eras.listeners) listener();
    const viewer = state.contextMetadata?.userId ?? "";
    // Asked after the rest of this turn. The sign-in that commits the verdict
    // announces the verified session last in the same turn, and that re-asks
    // the reads then in flight (`subscribeTaskHostRefusalReset`); a read this
    // started first would be sent twice. A read that reset re-asked in this
    // era is left to it, so each entry is refreshed once per return.
    queueMicrotask(() => {
      const current = useAuthStore.getState();
      if (
        stopped ||
        !authorizesCloudCapability(current.status) ||
        (current.contextMetadata?.userId ?? "") !== viewer
      ) {
        return;
      }
      void args.queryClient.invalidateQueries({
        predicate: (query) =>
          hostQueryKeys.matchesMethodOnAnyHost(
            query.queryKey,
            "epic.listTaskHosts",
          ) &&
          query.queryKey.at(-1) === viewer &&
          eras.reasked.get(query) !== era,
      });
    });
  });
  return () => {
    stopped = true;
    stopAuthorization();
  };
}

/** The task's hosts a reader may act on, as read now and in this render. */
export interface CurrentTaskHosts {
  readonly hosts: ReadonlyArray<TaskHostRow> | undefined;
  /** The same answer read at the moment of the call, outside a render. */
  readonly now: () => ReadonlyArray<TaskHostRow> | undefined;
}

/**
 * The task's hosts for a reader that acts on them, read without polling
 * ({@link useTaskHostsWithoutPoll}): those of a successful answer to a read
 * sent since cloud authorization last came back after a loss, while the cloud
 * authorizes the viewer. Otherwise `undefined`: a refused or failed re-ask,
 * or an answer to a read sent before the loss, may name hosts the cloud would
 * not name now. Watches the entry itself, so an answer that confirms the
 * hosts it already held shows them again.
 */
export function useCurrentTaskHosts(
  client: HostClient<HostRpcRegistry> | null,
  taskId: string,
  enabled: boolean,
): CurrentTaskHosts {
  const queryClient = useQueryClient();
  const eras = authorizationErasOf(queryClient);
  const { entryHash } = useTaskHostsWithoutPoll(client, taskId, enabled);
  const subscribe = useCallback(
    (listener: () => void) => {
      const stopEntry = queryClient.getQueryCache().subscribe((event) => {
        if (event.query.queryHash === entryHash) listener();
      });
      const stopAuthorization = useAuthStore.subscribe(listener);
      eras.listeners.add(listener);
      return () => {
        stopEntry();
        stopAuthorization();
        eras.listeners.delete(listener);
      };
    },
    [queryClient, eras, entryHash],
  );
  const now = useCallback((): ReadonlyArray<TaskHostRow> | undefined => {
    if (
      !enabled ||
      !authorizesCloudCapability(useAuthStore.getState().status)
    ) {
      return undefined;
    }
    const state = queryClient
      .getQueryCache()
      .get<TaskHostsResponse, HostRpcError>(entryHash)?.state;
    const answer = state?.status === "success" ? state.data : undefined;
    if (answer === undefined) return undefined;
    return eras.era === 0 || eras.answers.get(answer) === eras.era
      ? answer.hosts
      : undefined;
  }, [enabled, queryClient, eras, entryHash]);
  const hosts = useSyncExternalStore(subscribe, now, now);
  return useMemo(() => ({ hosts, now }), [hosts, now]);
}
