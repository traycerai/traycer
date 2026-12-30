import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useAnsweringHostClient } from "@/hooks/host/use-pool-tier";
import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { toast } from "sonner";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type {
  ListTasksCompleteness,
  ListTasksResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { subscribeNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useHostClient, type HostRpcRegistry } from "@/lib/host";
import {
  admitsLocalPlane,
  authorizesCloudCapability,
  useAuthStore,
  type AuthStatus,
} from "@/stores/auth/auth-store";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { useHostNegotiatedMethodVersion } from "@/hooks/host/use-host-negotiated-method-version";
import { readNegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import { negotiatedListTasksServesLocalFirst } from "@/lib/cloud-epic-tasks-query/local-first-admission";
import { toastFromHostError } from "@/lib/host-error-toast";
import {
  useCloudEpicTasksPagesStore,
  beginCloudEpicTasksNextPageRead,
  cloudEpicTasksHasPendingKeptReopen,
  cloudEpicTasksHasPendingReopen,
  cloudEpicTasksHasPendingResetReopen,
  cloudEpicTasksPageIdentity,
  cloudEpicTasksPageGeneration,
  endCloudEpicTasksKeptPagesRead,
  hasCloudEpicTasksCursorPages,
  hasInFlightCloudEpicTasksNextPage,
  keepCloudEpicTasksRowsLeavingFirstPage,
  readCloudEpicTasksFirstPageKeepingPages,
  registerCloudEpicTasksPageIdentity,
} from "@/stores/epics/cloud-epic-tasks-pages-store";
import {
  LIST_CLOUD_TASKS_REQUEST,
  UnsupportedHistoryFilterError,
  cloudEpicTasksFirstPageQueryOptions,
  cloudEpicTasksLastKnownQueryKey,
  cloudEpicTasksQueryKey,
  fetchCloudEpicTasksCursorPageByHostId,
  fetchCloudEpicTasksFirstPageByHostId,
  registerCloudEpicTasksClient,
  type ListCloudTasksRequest,
  type UnsupportedHistoryFilterReason,
} from "@/lib/cloud-epic-tasks-query";
import {
  cloudEpicTasksQueryKeyMatchesScope,
  cloudEpicTasksRequestKeepsPages,
  markCloudEpicTasksResettingInvalidationForScope,
  writeCloudEpicTasksLastKnown,
} from "@/lib/cloud-epic-tasks-query/cache";
import {
  claimLocalFirstRevalidation,
  isCurrentLocalFirstRevalidation,
  readLocalFirstRevalidationKeptPages,
  releaseLocalFirstRevalidation,
  type LocalFirstRevalidationLease,
} from "@/lib/cloud-epic-tasks-query/local-first-revalidation-coordinator";
import {
  claimPageReadOnShow,
  listenForSharedPageReads,
  readPageForActivity,
} from "@/lib/cloud-epic-tasks-query/activity-page-read";
import { subscribeDocumentVisibility } from "@/lib/dom/document-visibility";
import { historyReadCrossedDelete } from "@/lib/cloud-epic-tasks-query/history-read-fence";
import {
  readFirstPageUnasked,
  needsFacetRead,
  type UnaskedReader,
} from "@/lib/cloud-epic-tasks-query/unasked-first-page-read";
import { queryKeys, uiQueryKeys } from "@/lib/query-keys";
import { useQueryEntrySubscribe } from "@/lib/query/use-query-entry-subscribe";
import {
  readHistoryReplicaPage,
  useHistoryReplicaPage,
} from "@/lib/view-replica/history-replica";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  filteredHistoryContributionQueryOptions,
  historyPageMethod,
  readHistoryPagePeerId,
} from "@/lib/cloud-epic-tasks-query/query";
import { projectHistoryPage } from "@/lib/history-composition/history-page-projection";
import {
  historyPageFromAddress,
  type HistoryListedPage,
  type HistoryListedTask,
} from "@/lib/history-composition/history-row-peer";
import {
  historyContribution,
  noteHistoryContribution,
  settledHistoryContribution,
  subscribeUnfilteredHistoryContributions,
  type HistoryHostContributionState,
} from "@/lib/history-composition/history-local-contribution";

/**
 * Variables for the next-page mutation. `identity`/`generation` are captured
 * when the fetch starts so the store can drop the response if a refresh reset
 * the identity meanwhile; `request`/`cursor` build the `epic.listTasks` body.
 */
interface NextPageVariables {
  readonly identity: string;
  readonly generation: number;
  readonly request: ListCloudTasksRequest;
  readonly cursor: string;
  readonly scope: CloudEpicTasksRequestScope;
  readonly signal: AbortSignal | undefined;
  readonly visitedCursors: ReadonlySet<string> | null;
}

/** Captured History authority for a page request and its cache destination. */
interface CloudEpicTasksRequestScope {
  readonly hostId: string;
  readonly userId: string;
}

interface LocalFirstRevalidationVariables {
  readonly queryKey: readonly unknown[];
  readonly lease: LocalFirstRevalidationLease;
  readonly request: ListCloudTasksRequest;
  readonly scope: CloudEpicTasksRequestScope;
  readonly pageIdentity: string;
}

/**
 * Whether a resetting invalidation (e.g., task-kind change, title reread,
 * ambiguous-history reset) invalidated the first-page query while this
 * local-first follow-up was in flight. Dropping its `setQueryData` prevents
 * an older follow-up from clearing `isInvalidated` on an inactive query and
 * hiding the reset on reopen, while still letting non-invalidating tail resets
 * (such as `removeDeletedEpicsFromCloudTaskCaches`) settle and fence deletes.
 */
function isLocalFirstFollowUpSupersededByReset(
  queryClient: QueryClient,
  variables: LocalFirstRevalidationVariables,
): boolean {
  if (cloudEpicTasksHasPendingResetReopen(variables.pageIdentity)) {
    return true;
  }
  const targetQuery = queryClient
    .getQueryCache()
    .find({ queryKey: variables.queryKey, exact: true });
  return (
    targetQuery?.state.isInvalidated === true &&
    !cloudEpicTasksHasPendingKeptReopen(variables.pageIdentity)
  );
}

type PendingLocalFirstResponse = ListTasksResponse & {
  readonly completeness: NonNullable<ListTasksResponse["completeness"]> & {
    readonly cloudPage: "pending";
  };
};

const EMPTY_TASKS: readonly HistoryListedTask[] = [];
const EMPTY_PAGES: readonly ListTasksResponse[] = [];
const EMPTY_FIRST_PAGE: ListTasksResponse = { tasks: [], hasMore: false };

export interface CloudEpicTasksQueryResult {
  readonly hostId: string | null;
  readonly currentUserId: string | null;
  /** The peer, account and request this list is for, as one key. */
  readonly pageIdentity: string;
  readonly tasks: readonly HistoryListedTask[];
  readonly query: CloudEpicTasksFirstPageQuery;
  /**
   * The first page `tasks` was assembled from: `query.data`, or the replica
   * tier's cached page while the query has none ({@link presentsCachedPage}).
   */
  readonly firstPage: HistoryListedPage | undefined;
  /**
   * The first page is the replica's cached copy, not an answer: the query is
   * still waiting, or it failed. A surface shows it, with its own statement
   * that it is cached, in place of a spinner or the query's error.
   */
  readonly presentsCachedPage: boolean;
  /** `query.isPending`, except while the cached page is shown in its place. */
  readonly firstPagePending: boolean;
  /**
   * `query.error`, while there is nothing to show in its place: neither the
   * cached page, nor rows that only a read the list made itself failed to
   * replace. A failed {@link refetch} is always stated, over either.
   */
  readonly firstPageError: Error | null;
  readonly filterUnsupported: UnsupportedHistoryFilterReason | null;
  readonly fetchNextPage: () => void;
  /**
   * The cursor {@link fetchNextPage} requests. It stays the same after a page
   * fails, so a caller that loads on its own can tell a retry from progress.
   */
  readonly nextCursor: string | null;
  /** Fetch every remaining cursor page for an explicit bulk-selection action. */
  readonly fetchAllPages: (
    signal: AbortSignal,
  ) => Promise<readonly HistoryListedTask[] | null>;
  readonly hasNextPage: boolean;
  /** Rows remain even if their cursor is unusable or cloud access is refused. */
  readonly hasUnloadedItems: boolean;
  readonly isFetchingNextPage: boolean;
  /**
   * The manual refresh (refresh button, pull-to-refresh, retry). Consult THIS,
   * never `query.refetch`: TanStack's `refetch()` overrides `enabled`, so the
   * raw callback dispatches the cloud leg the render-time refusal exists to
   * prevent, and it resets the page identity before that refusal is ever
   * consulted. Resolves without dispatching when the leg is refused, so a
   * caller awaiting it to end a spinner is not left hanging.
   */
  readonly refetch: () => Promise<unknown>;
  /** A {@link refetch} is in flight, as against a read the list made itself. */
  readonly isRefreshing: boolean;
  /**
   * The activity reconciliation's refresh, under the same refusals as
   * `refetch`. On the Recent order it keeps the pages loaded with "Show more"
   * and the rows the new first page displaces; on any other it drops them. The
   * page it finds stays unless the whole answer arrives to replace it.
   * A hidden window may take the page another window read since `notBefore`;
   * see `readPageForActivity`.
   */
  readonly refetchKeepingPages: (notBefore: number) => Promise<unknown>;
  /**
   * The read a list on screen makes of itself, which keeps what
   * `refetchKeepingPages` keeps. It replaces a page that is held and that
   * nothing has read, or tried to, for `minAgeMs`: a first load and its retry
   * are not its to send, and a read already in flight answers for it. It gives
   * way to a "Show more" and to {@link fetchAllPages}, which continue the page.
   *
   * It also leaves alone an order that cannot keep the pages loaded with
   * "Show more" while there are any. The list then goes stale until something
   * else reads it, which is accepted on purpose: a read would put the person
   * back on the first page.
   */
  readonly refetchOnScreen: (
    minAgeMs: number,
    reason: "tick" | "filters" | "list",
  ) => Promise<unknown>;
  /**
   * The local-first revalidation leg is outstanding: the rendered first page is
   * a renderable LOCAL snapshot whose cloud half has not landed.
   *
   * It is not on `query` and cannot be derived from one - the follow-up runs
   * under its own ephemeral key (see `localFirstRevalidationQueryOptions`), so
   * `query.isFetching` is false throughout it. Without this signal a page of
   * `{tasks: [], completeness.cloudPage: "pending"}` - which the host returns
   * for a caller-owned tombstone with no positive local rows - reaches the
   * panel's empty branch and renders "No tasks yet" for an account that has
   * simply not been asked about yet.
   */
  readonly isCloudPagePending: boolean;
  /**
   * The host's statement about the WHOLE rendered union - the first page and
   * every retained "Show more" tail - worst-of per member, or `null` when no
   * page in it said anything.
   *
   * Read this rather than `query.data.completeness`: `tasks` above is the
   * union, so a first-page-only statement presents first-page-complete status
   * over a demonstrably incomplete list the moment one tail is loaded.
   */
  readonly completeness: ListTasksCompleteness | null;
  /**
   * No initial page was requested AND none ever will be under these
   * conditions: this session holds no cloud verdict and the negotiated host
   * cannot answer `epic.listTasks` locally.
   *
   * A caller MUST read this, because the shape it leaves behind is
   * indistinguishable from loading: a query that never runs keeps
   * `data === undefined`, which TanStack reports as `status: "pending"`
   * forever. Rendering that as a spinner is a false statement - nothing is in
   * flight - and rendering it as an empty list is a worse one, since the
   * account's tasks are neither absent nor known.
   *
   * Deliberately NOT folded into `completeness`. That field is the HOST's own
   * statement about a page it served; this is the absence of any page at all,
   * and borrowing the host's vocabulary for it would attribute to the host a
   * claim it never made.
   */
  readonly initialLegRefused: boolean;
}

export type CloudEpicTasksFirstPageQuery = UseQueryResult<ListTasksResponse>;

function localFirstRevalidationQueryOptions(
  variables: LocalFirstRevalidationVariables,
) {
  return queryOptions<ListTasksResponse>({
    queryKey: queryKeys.cloudEpicTasksLocalFirstRevalidation(
      variables.scope.hostId,
      variables.scope.userId,
      variables.request,
      variables.lease.generation,
    ),
    queryFn: ({ client, signal }) =>
      fetchCloudEpicTasksFirstPageByHostId(
        variables.scope.hostId,
        variables.scope.userId,
        {
          request: variables.request,
          abortSignal: signal,
          localFirstPhase: "revalidate",
          requestContextPolicy: "require-current",
          queryClient: client,
        },
      ),
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });
}

function registerCloudEpicTasksClientIfAvailable(
  hostId: string | null,
  client: HostClient<HostRpcRegistry> | null,
): void {
  if (hostId === null || client === null) return;
  registerCloudEpicTasksClient(hostId, client);
}

// `negotiatedListTasksServesLocalFirst` - the gate an unverified session
// applies before constructing the local-first initial leg - lives in
// `@/lib/cloud-epic-tasks-query/local-first-admission` so the route loaders'
// prefetch of that same leg and the landing composer's create admission share
// it. Its doc there explains why the decision must precede the request.

interface InitialLegAdmission {
  /** The initial (non-cursor) leg may be dispatched. */
  readonly dispatchable: boolean;
  /**
   * ...and its absence is EXPLICABLE - this session and this host between them
   * cannot produce a listing, and no further waiting changes that.
   */
  readonly refused: boolean;
}

/**
 * One predicate, both readings, derived together.
 *
 * `refused` is deliberately NOT `!dispatchable`: the other disabled states are
 * transient not-ready (a null host or user id during startup), and reporting
 * one of those as a refusal puts a permanent explanation on screen while the
 * app is merely still booting. Computing the two apart is how that distinction
 * gets lost, so they are computed off one shared `scopeReady`.
 */
function resolveInitialLegAdmission(input: {
  readonly enabled: boolean;
  readonly hostId: string | null;
  readonly userId: string | null;
  readonly mayDispatchInitialLeg: boolean;
}): InitialLegAdmission {
  const scopeReady =
    input.enabled && input.hostId !== null && input.userId !== null;
  return {
    dispatchable: scopeReady && input.mayDispatchInitialLeg,
    refused: scopeReady && !input.mayDispatchInitialLeg,
  };
}

/** The refreshes a person asked of one page. */
interface AskedRefresh {
  readonly running: boolean;
  /** The last one to end, where it failed. It stands while a retry runs. */
  readonly failure: {
    readonly error: Error;
    /** When the page it left in place was read. */
    readonly overPageFrom: number;
  } | null;
}

const NO_ASKED_REFRESHES: ReadonlyMap<string, AskedRefresh> = new Map();

/**
 * Follows the refreshes a person asks of this list, so that they are shown
 * running and failing while the list's own re-reads are not. Each belongs to
 * the page it was asked for, whichever page the list shows when it ends.
 */
function useAskedRefresh(
  identity: string,
  query: CloudEpicTasksFirstPageQuery,
): {
  readonly isRefreshing: boolean;
  /** Why the page still held was not replaced by the last refresh of it. */
  readonly refreshError: Error | null;
  /** Follows `read`, the refresh of the page cached under `queryKey`. */
  readonly follow: (
    queryKey: readonly unknown[],
    read: Promise<unknown>,
  ) => Promise<unknown>;
} {
  const queryClient = useQueryClient();
  const [refreshes, setRefreshes] = useState(NO_ASKED_REFRESHES);
  const asked = refreshes.get(identity);
  const failure = asked?.failure ?? null;
  const follow = useCallback(
    async (queryKey: readonly unknown[], read: Promise<unknown>) => {
      setRefreshes((current) =>
        new Map(current).set(identity, {
          running: true,
          failure: current.get(identity)?.failure ?? null,
        }),
      );
      const result = await read;
      const page = queryClient.getQueryState<ListTasksResponse>(queryKey);
      const failure =
        page?.status === "error" && page.error !== null
          ? { error: page.error, overPageFrom: page.dataUpdatedAt }
          : null;
      setRefreshes((current) =>
        new Map(current).set(identity, { running: false, failure }),
      );
      return result;
    },
    [identity, queryClient],
  );
  // `query` is read only where a refresh stands failed. Reading it subscribes
  // this list to every later re-read, and one that changes no row must not
  // wake it.
  return {
    isRefreshing: asked?.running === true,
    refreshError:
      failure !== null && failure.overPageFrom === query.dataUpdatedAt
        ? failure.error
        : null,
    follow,
  };
}

export function useCloudEpicTasksQuery(
  request: ListCloudTasksRequest | undefined,
  options: { readonly enabled: boolean },
): CloudEpicTasksQueryResult {
  // History is account-wide: read through the peer that answers it, so its
  // keys and replica name that peer and the pool serves it with no computer.
  const client = useAnsweringHostClient(
    useHostClient(),
    historyPageMethod(request ?? LIST_CLOUD_TASKS_REQUEST),
  );
  return useCloudEpicTasksQueryForClient(client, request, options);
}

/**
 * History on the client of the requested page's answering peer. A surface
 * that starts with a tab requester resolves the account-wide peer first.
 */
export function useCloudEpicTasksQueryForClient(
  client: HostClient<HostRpcRegistry> | null,
  request: ListCloudTasksRequest | undefined,
  options: { readonly enabled: boolean },
): CloudEpicTasksQueryResult {
  const effectiveRequest = request ?? LIST_CLOUD_TASKS_REQUEST;
  const queryClient = useQueryClient();
  const readiness = useReactiveHostReadiness(client);
  const hostId = readiness.hostId;
  const authIdentity = useAuthIdentity();
  const userId = resolveCloudTasksUserId(
    authIdentity,
    readiness.requestContextUserId,
  );
  registerCloudEpicTasksClientIfAvailable(hostId, client);

  // THE CLOUD HALF of the local-first split, and the only half that keeps the
  // `signed-in` verdict. `resolveCloudTasksUserId` admits the local plane; this
  // decides whether a revalidation may be SPENT on top of it.
  const authorizesCloudLeg = authorizesCloudCapability(authIdentity.status);
  // ...and whether the INITIAL leg is a spend at all, which is a fact about the
  // serving host rather than about this session.
  const listTasksVersion = useHostNegotiatedMethodVersion(
    client,
    "epic.listTasks",
  );
  const initialLegIsLocalFirst =
    negotiatedListTasksServesLocalFirst(listTasksVersion);
  const mayDispatchInitialLeg = authorizesCloudLeg || initialLegIsLocalFirst;
  const initialLeg = resolveInitialLegAdmission({
    enabled: options.enabled,
    hostId,
    userId,
    mayDispatchInitialLeg,
  });
  const initialLegRefused = initialLeg.refused;
  // The same admission, re-derived at DISPATCH for the imperative legs below.
  // `refetch` and `fetchNextPage` are callbacks a surface can hold across a
  // demotion or a host re-negotiation, and a closure that captured `true` at
  // render would spend the retained bearer after the verdict was withdrawn.
  // Read from the stores, not the render: `authIdentity.status` and
  // `listTasksVersion` above are this render's values by construction.
  const mayDispatchInitialLegNow = useCallback((): boolean => {
    if (authorizesCloudCapability(useAuthStore.getState().status)) return true;
    if (hostId === null) return false;
    return negotiatedListTasksServesLocalFirst(
      readNegotiatedMethodVersion(hostId, "epic.listTasks"),
    );
  }, [hostId]);

  const query = useQuery<ListTasksResponse>(
    // The null re-checks are redundant with `dispatchable` and kept anyway:
    // they are what narrows both ids to `string` for the enabled arm below.
    !initialLeg.dispatchable || hostId === null || userId === null
      ? {
          queryKey: uiQueryKeys.cloudEpicTasksDisabled(),
          queryFn: (): Promise<ListTasksResponse> =>
            Promise.resolve(EMPTY_FIRST_PAGE),
          enabled: false,
        }
      : {
          ...cloudEpicTasksFirstPageQueryOptions(
            hostId,
            userId,
            effectiveRequest,
          ),
          enabled: true,
          placeholderData: (previousData, previousQuery) => {
            if (
              previousData !== undefined &&
              hasSameCloudTasksPlaceholderIdentity(
                previousQuery?.queryKey,
                cloudEpicTasksQueryKey(hostId, userId, effectiveRequest),
              )
            ) {
              return previousData;
            }
            // No usable state on *this* observer (e.g. it just mounted fresh,
            // as a promoted History tab does in place of the modal's
            // observer). Fall back to the last page that settled anywhere
            // for this host/user, so rows already known to be current don't
            // disappear across that remount.
            return queryClient.getQueryData<ListTasksResponse>(
              cloudEpicTasksLastKnownQueryKey(hostId, userId),
            );
          },
        },
  );
  const queryData = query.data;
  const queryRefetch = query.refetch;
  const isPlaceholderData = query.isPlaceholderData;
  // What History paints while nothing fresher is in hand, including before
  // the host's request context exists.
  const replicaPage = useHistoryReplicaPage(
    authIdentity,
    replicaReadHostId(options.enabled, hostId, queryData),
    effectiveRequest,
  );
  // The first page this hook presents: the query's, or - while the query has
  // nothing for this request, whether it is still waiting or the serving tier
  // failed - the replica's, which states itself as cached
  // (`completeness.cloudPage: "unavailable"`). Kept off `query` on purpose:
  // it is not the serving tier's answer, so nothing written from `query.data`
  // (the last-known page, the revalidation) ever sees it.
  const {
    firstPage: sourcePage,
    presentsCachedPage,
    firstPagePending,
  } = presentFirstPage(query, replicaPage);
  const projectPoolPage = usePoolHistoryProjection({
    hostId,
    userId,
    enabled: options.enabled,
    request: effectiveRequest,
    replicaPage,
  });
  const firstPage = useMemo(() => {
    if (sourcePage === undefined || hostId === null) return undefined;
    return presentsCachedPage
      ? historyPageFromAddress(sourcePage, hostId)
      : projectPoolPage(sourcePage, hostId, false);
  }, [sourcePage, hostId, presentsCachedPage, projectPoolPage]);

  // Record settled (non-placeholder, non-pending) first pages as the shared
  // last-known fallback read above. A local-first page is renderable but has
  // an active owner-bound revalidation; persisting it as last-known could
  // strand a remounted observer on `pending` after that owner unmounts.
  useEffect(() => {
    if (hostId === null || userId === null) return;
    if (
      queryData === undefined ||
      isPlaceholderData ||
      isPendingLocalFirstResponse(queryData)
    ) {
      return;
    }
    writeCloudEpicTasksLastKnown(queryClient, { hostId, userId }, queryData);
  }, [hostId, userId, queryClient, queryData, isPlaceholderData]);

  // Identity (host | user | request scope) keys the accumulated "Show more"
  // pages in the ambient store. Holding them there (instead of this hook's own
  // state) lets loaded pages survive the host surface unmounting/remounting -
  // e.g. closing and reopening the History overlay - and a scope change simply
  // selects that scope's own pages rather than discarding them.
  const identity = resolveCloudTasksPageIdentity(
    hostId,
    userId,
    effectiveRequest,
  );
  const rawExtraPages = useCloudEpicTasksPagesStore(
    (state) => state.pagesByIdentity[identity] ?? EMPTY_PAGES,
  );
  const extraPages = useMemo(
    () =>
      hostId === null
        ? []
        : rawExtraPages.map((page) =>
            projectPoolPage(
              hostId !== POOL_HOST_ID &&
                firstPage &&
                !isPlaceholderData &&
                !presentsCachedPage
                ? { ...page, syncPendingTaskIds: firstPage.syncPendingTaskIds }
                : page,
              hostId,
              true,
            ),
          ),
    [
      rawExtraPages,
      projectPoolPage,
      hostId,
      firstPage,
      isPlaceholderData,
      presentsCachedPage,
    ],
  );
  const appendPage = useCloudEpicTasksPagesStore((state) => state.appendPage);
  const filterUnsupported =
    query.error instanceof UnsupportedHistoryFilterError
      ? query.error.reason
      : null;
  // Next-page fetching flows through TanStack Query (host RPC must, per
  // gui-app/AGENTS.md) so retries/errors are handled by Query rather than a
  // hand-rolled promise + Zustand loading flag. `onSuccess` tags the page with
  // the generation captured at mutate time; the store rejects it if a refresh
  // bumped the generation in between.
  const nextPageMutation = useMutation<
    ListTasksResponse,
    unknown,
    NextPageVariables,
    () => void
  >({
    // Until `onSettled`, so the read has not ended before its page is appended.
    onMutate: ({ identity }) => beginCloudEpicTasksNextPageRead(identity),
    onSettled: (_page, _error, _variables, releaseNextPage) =>
      releaseNextPage?.(),
    mutationFn: async (variables) => {
      const page = await fetchCloudEpicTasksCursorPageByHostId(
        variables.scope.hostId,
        variables.scope.userId,
        {
          request: variables.request,
          cursor: variables.cursor,
          abortSignal: variables.signal,
          queryClient,
        },
      );
      const cursor = resolveNextCursor(page);
      if (
        variables.visitedCursors !== null &&
        page.hasMore &&
        (cursor === null || variables.visitedCursors.has(cursor))
      ) {
        throw new HostRpcError({
          code: "RPC_ERROR",
          message: "History pagination did not return a new cursor.",
          requestId: "history-select-all",
          method: "epic.listTasks",
          fatalDetails: null,
        });
      }
      return page;
    },
    onSuccess: (page, variables) => {
      if (
        variables.signal?.aborted ||
        readHistoryPagePeerId(
          client,
          variables.scope.hostId,
          variables.request,
        ) !== variables.scope.hostId ||
        !authorizesCloudCapability(useAuthStore.getState().status)
      ) {
        return;
      }
      appendPage(variables.identity, variables.generation, page);
    },
    onError: (error, variables) => {
      if (variables.signal?.aborted) return;
      // The first page proved this filter; a computer that stops answering it
      // mid-walk adds nothing, and the rows already loaded stay correct.
      if (error instanceof UnsupportedHistoryFilterError) {
        toast.error("Couldn't load more tasks.");
        return;
      }
      // A stale RequestContext is expected during an identity transition. It
      // failed before any host dispatch, so it must not surface as a user
      // gesture failure; actual host errors retain the established toast.
      if (error instanceof HostRpcError) {
        toastFromHostError(error, "Couldn't load more tasks.");
      }
    },
  });
  // Scope the in-flight flag to THIS identity: the mutation is hook-wide, so a
  // "Show more" still resolving for a previous host/user/request scope must not
  // block pagination once the scope changes.
  const isFetchingNextPage =
    nextPageMutation.isPending &&
    nextPageMutation.variables.identity === identity;
  const mutateNextPage = nextPageMutation.mutate;
  const mutateNextPageAsync = nextPageMutation.mutateAsync;

  const startLocalFirstRevalidation = useCallback(
    (variables: LocalFirstRevalidationVariables): void => {
      // The follow-up is still a TanStack Query operation, but deliberately
      // gets its own ephemeral key: it must not replace the renderable initial
      // page until its scoped request has settled and its episode is current.
      // `gcTime: 0` retains no second page after this bounded attempt finishes.
      void queryClient
        .fetchQuery(localFirstRevalidationQueryOptions(variables))
        .then(
          (page) => {
            if (
              !isCurrentLocalFirstRevalidation(queryClient, variables.lease)
            ) {
              return;
            }
            if (isLocalFirstFollowUpSupersededByReset(queryClient, variables)) {
              releaseLocalFirstRevalidation(queryClient, variables.lease);
              return;
            }
            // Settled: the episode is claimable again. The page may no longer
            // be `pending` (a demotion marked it `unavailable` meanwhile), in
            // which case this result is dropped and the authorization-restored
            // edge below reopens the page and re-claims.
            const keptPages = readLocalFirstRevalidationKeptPages(
              queryClient,
              variables.lease,
            );
            releaseLocalFirstRevalidation(queryClient, variables.lease);
            const committed = isPendingLocalFirstResponse(
              queryClient.getQueryData<ListTasksResponse>(variables.queryKey),
            );
            if (committed) {
              queryClient.setQueryData<ListTasksResponse>(
                variables.queryKey,
                page,
              );
            }
            if (committed && keptPages !== null) {
              keepCloudEpicTasksRowsLeavingFirstPage(
                keptPages.pageIdentity,
                keptPages.pageGeneration,
                keptPages.previousFirstPage,
                page,
              );
            }
            if (historyReadCrossedDelete(variables.scope.userId, page)) {
              markCloudEpicTasksResettingInvalidationForScope(
                queryClient,
                variables.scope,
              );
              void queryClient.invalidateQueries(
                {
                  predicate: (query) =>
                    cloudEpicTasksQueryKeyMatchesScope(
                      query.queryKey,
                      variables.scope,
                    ),
                },
                { cancelRefetch: false },
              );
            }
          },
          () => {
            if (
              !isCurrentLocalFirstRevalidation(queryClient, variables.lease)
            ) {
              return;
            }
            releaseLocalFirstRevalidation(queryClient, variables.lease);
            if (isLocalFirstFollowUpSupersededByReset(queryClient, variables)) {
              return;
            }
            queryClient.setQueryData<ListTasksResponse>(
              variables.queryKey,
              (current) => markLocalFirstCloudUnavailable(current),
            );
          },
        );
    },
    [queryClient],
  );

  // The revalidation below waits out a fetch of a pending local-first page,
  // and that is all this hook needs of the fetch state. Reading
  // `query.isFetching` subscribed every observer of this list to it, so each
  // refetch re-rendered all of them - the composer's mention list among them -
  // even when the page came back unchanged. This changes only while such a
  // page is in flight.
  const fetchingPendingPage = useFetchingPendingLocalFirstPage(queryClient, {
    dispatchable: initialLeg.dispatchable,
    hostId,
    userId,
    request: effectiveRequest,
  });

  useEffect(() => {
    if (
      hostId === null ||
      userId === null ||
      isPlaceholderData ||
      fetchingPendingPage ||
      !isPendingLocalFirstResponse(queryData)
    ) {
      return;
    }
    const queryKey = cloudEpicTasksQueryKey(hostId, userId, effectiveRequest);
    if (!authorizesCloudLeg) {
      // No `/api/v3/user` verdict is held, so this session may not ask the
      // account's servers for anything. SETTLE the page rather than leaving it
      // `pending` forever: `pending` is an in-flight claim, and with no leg in
      // flight it would strand `cloudPagePending` true and make the status line
      // promise a cloud page that is never coming.
      //
      // `unavailable` is not a downgrade of the outcome - it is the outcome.
      // An unverified session reaches this state because authn was unreachable
      // or refused the credential, so the very same request would have failed
      // at the host's cloud leg and landed on this exact mark through
      // `startLocalFirstRevalidation`'s rejection arm. Gating it here only
      // avoids re-spending a refresh the server has already refused (see the
      // `refresh-rejected-account` ruling in `auth-store.ts`).
      queryClient.setQueryData<ListTasksResponse>(queryKey, (current) =>
        markLocalFirstCloudUnavailable(current),
      );
      return;
    }
    const lease = claimLocalFirstRevalidation(queryClient, queryKey);
    if (lease === null) return;
    const scope = { hostId, userId };
    startLocalFirstRevalidation({
      queryKey,
      lease,
      request: effectiveRequest,
      scope,
      pageIdentity: identity,
    });
  }, [
    authorizesCloudLeg,
    effectiveRequest,
    hostId,
    identity,
    queryClient,
    queryData,
    fetchingPendingPage,
    isPlaceholderData,
    startLocalFirstRevalidation,
    userId,
  ]);

  // Recovery promoting THIS session from `unverified` to `signed-in` is the one
  // event that makes a settled `unavailable` page worth asking about again.
  //
  // It has to be the EDGE, not the state. `unavailable` is also where the
  // revalidation's own rejection arm lands, so a guard that merely admitted
  // `unavailable` while authorized would re-dispatch on every cloud failure and
  // spin. And it has to happen at all: with `staleTime: Infinity` and
  // mount/focus/reconnect refetches disabled, nothing else ever asks, so
  // without this the account's cloud tasks stay absent for the rest of the
  // session even though the session can now reach its servers.
  const wasCloudLegAuthorized = useRef(authorizesCloudLeg);
  useEffect(() => {
    const wasAuthorized = wasCloudLegAuthorized.current;
    wasCloudLegAuthorized.current = authorizesCloudLeg;
    if (wasAuthorized || !authorizesCloudLeg) return;
    if (userId === null) return;
    // Reopening to `pending` is the whole action: the revalidation effect above
    // takes `queryData` as a dependency, so it re-runs, and this time both its
    // pending check and its authorization check pass.
    //
    // EVERY cached scope for this user, on EVERY host - not just the one this
    // hook is currently observing. An unverified user who visited several
    // History filters left a settled `unavailable` page behind each one, and
    // the settings that make this edge necessary at all - `staleTime:
    // Infinity` with mount/focus/reconnect refetches disabled - apply to those
    // pages just as much. Reopening only `effectiveRequest` would leave every
    // other filter permanently cloud-less for the rest of the session, and
    // revisiting one would serve its infinite-stale cache rather than ask
    // again. The same holds across hosts: the verdict that was missing is the
    // SESSION's, and the account's cloud tasks are the same list whichever
    // host serves it, so a page left `unavailable` under host B while the
    // session was unverified is just as stale once host A's History observes
    // the promotion. Its own hook runs this edge only if it is mounted at the
    // moment of promotion - a History tab bound to B that is opened later
    // would otherwise serve B's infinite-stale `unavailable` page for the
    // rest of the session. `hostId: null` is the matcher's any-host scope,
    // the one the session provider's cache syncs use for the same reason.
    //
    // The scope match deliberately spans all requests: `cloudEpicTasksQueryKeyMatchesScope`
    // keys on host and user only. It also excludes the `lastKnown` placeholder
    // keys, which is correct - that cache is overwritten by whichever real page
    // settles next, and `reopenLocalFirstCloudPage` describes a first page.
    queryClient.setQueriesData<ListTasksResponse>(
      {
        predicate: (query) =>
          cloudEpicTasksQueryKeyMatchesScope(query.queryKey, {
            hostId: null,
            userId,
          }),
      },
      (current) => reopenLocalFirstCloudPage(current),
    );
  }, [authorizesCloudLeg, queryClient, userId]);

  const tasks = useMemo<readonly HistoryListedTask[]>(() => {
    if (firstPage === undefined) return EMPTY_TASKS;
    // Dedupe by task id, first occurrence wins (the first page outranks the
    // tails): a personal pin moves a row across server page boundaries, so
    // after a pin lands, a refetched first page or a still-in-flight tail
    // can both carry a row the other already has. A task with no id (neither
    // epic nor phase) is always retained.
    return collectPageTasks([firstPage, ...extraPages]);
  }, [firstPage, extraPages]);

  // The union's own statement, over exactly the pages `tasks` was assembled
  // from. A placeholder page describes a DIFFERENT request than the one being
  // rendered, so it states nothing - the same suppression the server facets
  // already apply one layer up. The cached page is THIS request's, so its
  // statement is the one to show: its cloud half is still pending while the
  // request is in flight, and unavailable once the request has failed - the
  // list states reduced coverage then, not during render-before-confirm.
  const queryError = query.error;
  const completeness = useMemo<ListTasksCompleteness | null>(() => {
    if (isPlaceholderData || firstPage === undefined) return null;
    const statedFirstPage =
      presentsCachedPage && queryError === null
        ? reopenLocalFirstCloudPage(firstPage)
        : firstPage;
    return unionCompleteness([statedFirstPage ?? firstPage, ...extraPages]);
  }, [
    extraPages,
    firstPage,
    isPlaceholderData,
    presentsCachedPage,
    queryError,
  ]);

  const lastPage: ListTasksResponse | undefined =
    extraPages.length > 0 ? extraPages[extraPages.length - 1] : firstPage;
  const lastNextCursor = resolveNextCursor(lastPage);
  // Cursor pagination is a CLOUD-ONLY leg, and the identity that keeps this
  // query alive is deliberately wider than the one that authorizes it: History
  // stays readable under `unverified`, so a signed-in page with `hasMore` and
  // its cursor survive the demotion intact. A tail request explicitly omits the
  // local-first phase, so unlike the initial page it has no local answer to
  // fall back on - "Show more" after the verdict is withdrawn could only ever
  // dispatch a cloud request on a bearer the cloud no longer vouches for.
  //
  // Gated on BOTH halves on purpose. Hiding the affordance alone would leave
  // `fetchNextPage` callable by an infinite-scroll sentinel or any other
  // programmatic caller; gating only the dispatch would leave a "Show more"
  // button that silently does nothing.
  const hasNextPage =
    lastNextCursor !== null &&
    !isPlaceholderData &&
    authorizesCloudLeg &&
    filterUnsupported === null;

  const fetchNextPage = useCallback(() => {
    if (
      lastNextCursor === null ||
      isFetchingNextPage ||
      hostId === null ||
      userId === null ||
      !authorizesCloudLeg ||
      filterUnsupported !== null ||
      // ...and the verdict as it stands NOW: a sentinel or a held callback can
      // fire after the demotion that the render-captured flag predates.
      !authorizesCloudCapability(useAuthStore.getState().status)
    ) {
      return;
    }
    // Register the identity before capturing its generation: a scope reset
    // landing while this very first tail request for the identity is still
    // in flight must have an entry to advance, or the stale response's
    // captured generation would still match on arrival.
    registerCloudEpicTasksPageIdentity(identity);
    mutateNextPage({
      identity,
      generation: cloudEpicTasksPageGeneration(identity),
      request: effectiveRequest,
      cursor: lastNextCursor,
      scope: { hostId, userId },
      signal: undefined,
      visitedCursors: null,
    });
  }, [
    authorizesCloudLeg,
    effectiveRequest,
    filterUnsupported,
    hostId,
    identity,
    lastNextCursor,
    isFetchingNextPage,
    mutateNextPage,
    userId,
  ]);

  const fetchAllPages = useCallback(
    async (
      signal: AbortSignal,
    ): Promise<readonly HistoryListedTask[] | null> => {
      if (
        !canWalkAllCloudPages({
          isFetchingNextPage,
          isPlaceholderData,
          hasQueryData: queryData !== undefined,
          hostId,
          userId,
          filterUnsupported,
        }) ||
        hostId === null ||
        userId === null
      ) {
        return null;
      }
      registerCloudEpicTasksPageIdentity(identity);
      const generation = cloudEpicTasksPageGeneration(identity);
      const releaseWalk = beginCloudEpicTasksNextPageRead(identity);
      const paging = new AbortController();
      const abortPaging = () => paging.abort();
      const verifyPeer = () => {
        if (readHistoryPagePeerId(client, hostId, effectiveRequest) !== hostId)
          abortPaging();
      };
      const stopWatchingPeer = useSelectionAuthorityStore.subscribe(verifyPeer);
      const stopWatchingManifest = subscribeNegotiatedManifests(verifyPeer);
      signal.addEventListener("abort", abortPaging, { once: true });
      const isCurrent = () =>
        !signal.aborted &&
        !paging.signal.aborted &&
        cloudEpicTasksPageGeneration(identity) === generation &&
        authorizesCloudCapability(useAuthStore.getState().status);
      try {
        let page = lastPage;
        const seenCursors = new Set<string>();
        while (page?.hasMore) {
          verifyPeer();
          const cursor = resolveNextCursor(page);
          if (!isCurrent() || cursor === null || seenCursors.has(cursor)) {
            return null;
          }
          seenCursors.add(cursor);
          page = await mutateNextPageAsync({
            identity,
            generation,
            request: effectiveRequest,
            cursor,
            scope: { hostId, userId },
            signal: paging.signal,
            visitedCursors: seenCursors,
          });
        }
        verifyPeer();
        if (!isCurrent()) return null;
      } catch {
        return null;
      } finally {
        releaseWalk();
        stopWatchingPeer();
        stopWatchingManifest();
        signal.removeEventListener("abort", abortPaging);
      }
      // The first page as it is now, not as this run captured it: a kept-pages
      // read can replace it mid-run without advancing the generation, and the
      // retained pages read below already hold the rows it displaced.
      const local = readPoolHistoryContribution(
        hostId,
        userId,
        effectiveRequest,
      );
      const firstPage =
        queryClient.getQueryData<ListTasksResponse>(
          cloudEpicTasksQueryKey(hostId, userId, effectiveRequest),
        ) ?? queryData;
      if (firstPage === undefined) return null;
      return collectPageTasks([
        projectHistoryPage(firstPage, {
          hostId,
          request: effectiveRequest,
          ...local,
          userId,
          replicaPage:
            readHistoryReplicaPage(userId, hostId, effectiveRequest) ??
            undefined,
          cursorPage: false,
        }),
        ...(
          useCloudEpicTasksPagesStore.getState().pagesByIdentity[identity] ?? []
        ).map((page) =>
          projectHistoryPage(page, {
            hostId,
            request: effectiveRequest,
            ...local,
            userId,
            cursorPage: true,
          }),
        ),
      ]);
    },
    [
      client,
      effectiveRequest,
      filterUnsupported,
      hostId,
      identity,
      isFetchingNextPage,
      isPlaceholderData,
      lastPage,
      mutateNextPageAsync,
      queryClient,
      queryData,
      userId,
    ],
  );

  const {
    isRefreshing,
    refreshError,
    follow: followRefresh,
  } = useAskedRefresh(identity, query);
  const refetch = useCallback(() => {
    // `refetch()` is a caller OVERRIDE of `enabled` in TanStack v5 -
    // `refetch → fetch → #executeFetch`, with no gate consulted - so the
    // declarative refusal above does not cover the refresh button or
    // pull-to-refresh. Without this, the one gesture a user reaches for when
    // History looks wrong is the gesture that dispatches the very cloud
    // request the refusal exists to prevent.
    //
    // Both the render's answer AND the dispatch-time one: the render-captured
    // flag covers a surface that re-rendered, the live read covers a callback
    // captured under a verdict (or a negotiation) that no longer holds.
    //
    // Returns the fetch's own promise so a surface that awaits the refresh
    // (pull-to-refresh ends its spinner on it) follows the real request, and
    // a refusal resolves at once rather than leaving that surface hanging.
    if (initialLegRefused || !mayDispatchInitialLegNow()) {
      return Promise.resolve(undefined);
    }
    endCloudEpicTasksKeptPagesRead(identity);
    if (hostId === null || userId === null) return queryRefetch();
    return followRefresh(
      cloudEpicTasksQueryKey(hostId, userId, effectiveRequest),
      queryRefetch(),
    );
  }, [
    effectiveRequest,
    followRefresh,
    hostId,
    identity,
    initialLegRefused,
    mayDispatchInitialLegNow,
    queryRefetch,
    userId,
  ]);

  const currentTargetRef = useRef<{
    readonly identity: string;
    readonly hostId: string | null;
    readonly userId: string | null;
    readonly dispatchable: boolean;
  } | null>({
    identity,
    hostId,
    userId,
    dispatchable: initialLeg.dispatchable,
  });
  useLayoutEffect(() => {
    currentTargetRef.current = {
      identity,
      hostId,
      userId,
      dispatchable: initialLeg.dispatchable,
    };
    return () => {
      currentTargetRef.current = null;
    };
  }, [hostId, identity, initialLeg.dispatchable, userId]);

  const isCurrentDispatchableTarget = useCallback((): boolean => {
    const current = currentTargetRef.current;
    if (
      current === null ||
      !current.dispatchable ||
      current.identity !== identity ||
      current.hostId !== hostId ||
      current.userId !== userId ||
      userId === null
    ) {
      return false;
    }
    const auth = useAuthStore.getState();
    if (
      !admitsLocalPlane(auth.status) ||
      auth.contextMetadata?.userId !== userId
    ) {
      return false;
    }
    return mayDispatchInitialLegNow();
  }, [hostId, identity, mayDispatchInitialLegNow, userId]);

  const keepsPages = cloudEpicTasksRequestKeepsPages(effectiveRequest);
  const readPageUnasked = useCallback(
    (reader: UnaskedReader, notBefore: number) => {
      if (
        initialLegRefused ||
        !initialLeg.dispatchable ||
        hostId === null ||
        userId === null ||
        !isCurrentDispatchableTarget()
      ) {
        return Promise.resolve(undefined);
      }
      const queryKey = cloudEpicTasksQueryKey(hostId, userId, effectiveRequest);
      const readUnasked = () =>
        readFirstPageUnasked({ queryClient, queryKey }, reader, queryRefetch);
      if (!keepsPages) {
        endCloudEpicTasksKeptPagesRead(identity);
        return readUnasked();
      }
      return readPageForActivity({
        queryClient,
        queryKey,
        identity,
        notBefore,
        isTargetCurrent: isCurrentDispatchableTarget,
        // The pages behind the first one follow only this window's own reads.
        mayTakeShared: () =>
          isCurrentDispatchableTarget() &&
          !hasInFlightCloudEpicTasksNextPage(identity) &&
          !cloudEpicTasksHasPendingReopen(identity) &&
          !hasCloudEpicTasksCursorPages(identity),
        expectedLocalPeerId: () => {
          if (hostId !== POOL_HOST_ID) return null;
          const peer = useSelectionAuthorityStore.getState().servingPeer;
          return peer?.kind === "computer" ? peer.hostId : null;
        },
        readLocalContribution: () => {
          if (hostId !== POOL_HOST_ID) return null;
          const peer = useSelectionAuthorityStore.getState().servingPeer;
          if (peer?.kind !== "computer") return null;
          const settled = settledHistoryContribution(
            userId,
            peer.hostId,
            effectiveRequest.filters,
          );
          return settled === null ? null : { peerId: peer.hostId, ...settled };
        },
        applyLocalContribution: ({ peerId, contribution, readStartedAt }) =>
          noteHistoryContribution(userId, peerId, {
            filters: effectiveRequest.filters,
            contribution,
            readStartedAt,
          }),
        read: () =>
          isCurrentDispatchableTarget()
            ? readCloudEpicTasksFirstPageKeepingPages(identity, readUnasked)
            : Promise.resolve(undefined),
      });
    },
    [
      effectiveRequest,
      hostId,
      identity,
      initialLeg.dispatchable,
      initialLegRefused,
      isCurrentDispatchableTarget,
      keepsPages,
      queryClient,
      queryRefetch,
      userId,
    ],
  );
  const refetchKeepingPages = useCallback(
    (notBefore: number) => readPageUnasked("activity", notBefore),
    [readPageUnasked],
  );
  const refetchOnScreen = useCallback(
    (minAgeMs: number, reason: "tick" | "filters" | "list") => {
      if (hostId === null || userId === null) return Promise.resolve(undefined);
      const page = queryClient.getQueryCache().find<ListTasksResponse>({
        queryKey: cloudEpicTasksQueryKey(hostId, userId, effectiveRequest),
        exact: true,
      });
      if (!page) return Promise.resolve(undefined);
      const held = page.state;
      const idle = held.fetchStatus === "idle";
      const needsCounts = reason === "filters" && needsFacetRead(page, idle);
      const isReplaceable =
        held.data !== undefined &&
        !isPendingLocalFirstResponse(held.data) &&
        (needsCounts ||
          (idle &&
            Date.now() - Math.max(held.dataUpdatedAt, held.errorUpdatedAt) >=
              minAgeMs));
      const losesPages =
        hasInFlightCloudEpicTasksNextPage(identity) ||
        (!keepsPages && hasCloudEpicTasksCursorPages(identity));
      return isReplaceable && !losesPages
        ? readPageUnasked(reason === "tick" ? "tick" : "list", Date.now())
        : Promise.resolve(undefined);
    },
    [
      effectiveRequest,
      hostId,
      identity,
      keepsPages,
      queryClient,
      readPageUnasked,
      userId,
    ],
  );
  useEffect(() => {
    if (!initialLeg.dispatchable) return;
    listenForSharedPageReads();
    const readOnShow = (): void => {
      if (!isCurrentDispatchableTarget()) return;
      if (claimPageReadOnShow(identity)) void refetchKeepingPages(Date.now());
    };
    readOnShow();
    return subscribeDocumentVisibility(readOnShow);
  }, [
    identity,
    initialLeg.dispatchable,
    isCurrentDispatchableTarget,
    refetchKeepingPages,
  ]);

  if (filterUnsupported !== null) {
    return {
      hostId,
      currentUserId: userId,
      pageIdentity: identity,
      tasks: EMPTY_TASKS,
      query,
      firstPage: undefined,
      presentsCachedPage: false,
      firstPagePending: false,
      firstPageError: null,
      filterUnsupported,
      fetchNextPage,
      nextCursor: null,
      fetchAllPages,
      hasNextPage,
      hasUnloadedItems: false,
      isFetchingNextPage,
      refetch,
      isRefreshing,
      refetchKeepingPages,
      refetchOnScreen,
      isCloudPagePending: false,
      completeness: null,
      initialLegRefused,
    };
  }

  return {
    hostId,
    currentUserId: userId,
    pageIdentity: identity,
    tasks,
    query,
    firstPage,
    presentsCachedPage,
    firstPagePending,
    firstPageError: statedFirstPageError(
      query,
      presentsCachedPage,
      refreshError,
    ),
    filterUnsupported: null,
    fetchNextPage,
    nextCursor: lastNextCursor,
    fetchAllPages,
    hasNextPage,
    hasUnloadedItems: lastPage?.hasMore === true,
    isFetchingNextPage,
    refetch,
    isRefreshing,
    refetchKeepingPages,
    refetchOnScreen,
    isCloudPagePending:
      !isPlaceholderData && isPendingLocalFirstResponse(queryData),
    completeness,
    initialLegRefused,
  };
}

function resolveCloudTasksPageIdentity(
  hostId: string | null,
  userId: string | null,
  request: ListCloudTasksRequest,
): string {
  if (hostId === null || userId === null) {
    return `${hostId ?? ""}|${userId ?? ""}|${JSON.stringify(request)}`;
  }
  return cloudEpicTasksPageIdentity(hostId, userId, request);
}

function canWalkAllCloudPages(args: {
  readonly isFetchingNextPage: boolean;
  readonly isPlaceholderData: boolean;
  readonly hasQueryData: boolean;
  readonly hostId: string | null;
  readonly userId: string | null;
  readonly filterUnsupported: UnsupportedHistoryFilterReason | null;
}): boolean {
  return (
    !args.isFetchingNextPage &&
    !args.isPlaceholderData &&
    args.hasQueryData &&
    args.hostId !== null &&
    args.userId !== null &&
    args.filterUnsupported === null
  );
}

function readPoolHistoryContribution(
  listHostId: string,
  userId: string,
  request: ListCloudTasksRequest,
): {
  readonly contribution: HistoryHostContributionState | undefined;
  readonly contributingPeerId: string | null;
} {
  const peer = useSelectionAuthorityStore.getState().servingPeer;
  if (listHostId !== POOL_HOST_ID || peer?.kind !== "computer")
    return { contribution: undefined, contributingPeerId: null };
  return {
    contribution: historyContribution(userId, peer.hostId, request.filters),
    contributingPeerId: peer.hostId,
  };
}

function usePoolHistoryProjection(input: {
  readonly replicaPage: ListTasksResponse | undefined;
  readonly hostId: string | null;
  readonly userId: string | null;
  readonly enabled: boolean;
  readonly request: ListCloudTasksRequest;
}): (
  page: ListTasksResponse,
  answeringHostId: string,
  cursorPage: boolean,
) => HistoryListedPage {
  const { hostId, request, replicaPage } = input;
  const userId = input.enabled ? input.userId : null;
  const { filters } = request;
  const computerId = useSelectionAuthorityStore((state) =>
    hostId === POOL_HOST_ID && state.servingPeer?.kind === "computer"
      ? state.servingPeer.hostId
      : null,
  );
  const localContribution = useSyncExternalStore(
    subscribeUnfilteredHistoryContributions,
    () =>
      userId !== null && computerId !== null
        ? historyContribution(userId, computerId, filters)
        : undefined,
  );
  useQuery(
    filteredHistoryContributionQueryOptions({
      computerId,
      userId,
      filters,
    }),
  );
  return useCallback(
    (page, answeringHostId, cursorPage) =>
      projectHistoryPage(page, {
        replicaPage: !cursorPage ? replicaPage : undefined,
        userId,
        hostId: answeringHostId,
        request,
        contribution:
          answeringHostId === POOL_HOST_ID || !userId
            ? localContribution
            : historyContribution(userId, answeringHostId, filters),
        contributingPeerId: computerId,
        cursorPage,
      }),
    [computerId, localContribution, request, replicaPage, userId, filters],
  );
}

/** Whether this hook's cached first page is a pending local-first one being fetched. */
function useFetchingPendingLocalFirstPage(
  queryClient: QueryClient,
  leg: {
    readonly dispatchable: boolean;
    readonly hostId: string | null;
    readonly userId: string | null;
    readonly request: ListCloudTasksRequest;
  },
): boolean {
  const queryKey =
    leg.dispatchable && leg.hostId !== null && leg.userId !== null
      ? cloudEpicTasksQueryKey(leg.hostId, leg.userId, leg.request)
      : null;
  const subscribe = useQueryEntrySubscribe(queryKey);
  const read = (): boolean => {
    if (queryKey === null) return false;
    const cached = queryClient.getQueryState<ListTasksResponse>(queryKey);
    return (
      cached?.fetchStatus === "fetching" &&
      isPendingLocalFirstResponse(cached.data)
    );
  };
  return useSyncExternalStore(subscribe, read, read);
}

/**
 * The host whose saved copy this draw may show rows from. Every fetch rewrites
 * the copy, so an enabled reader follows it only while it has no answer, or
 * once the answer says its cloud half is unavailable.
 */
function replicaReadHostId(
  enabled: boolean,
  hostId: string | null,
  answered: ListTasksResponse | undefined,
): string | null {
  if (!enabled) return null;
  const mayShowRows =
    answered === undefined ||
    answered.completeness?.cloudPage === "unavailable";
  return mayShowRows ? hostId : null;
}

function presentFirstPage(
  query: CloudEpicTasksFirstPageQuery,
  replicaPage: ListTasksResponse | undefined,
): {
  firstPage: ListTasksResponse | undefined;
  presentsCachedPage: boolean;
  firstPagePending: boolean;
} {
  // An empty cached page has nothing to stand in with: presenting it would
  // claim an empty account (and a zero count) before the request answers.
  const presentsCachedPage =
    query.data === undefined &&
    replicaPage !== undefined &&
    replicaPage.tasks.length > 0;
  return {
    firstPage: query.data ?? (presentsCachedPage ? replicaPage : undefined),
    presentsCachedPage,
    firstPagePending: query.isPending && !presentsCachedPage,
  };
}

/** See {@link CloudEpicTasksQueryResult.firstPageError}. */
function statedFirstPageError(
  query: CloudEpicTasksFirstPageQuery,
  presentsCachedPage: boolean,
  refreshError: Error | null,
): Error | null {
  if (query.data === undefined && !presentsCachedPage) return query.error;
  return refreshError;
}

function collectPageTasks(
  pages: readonly HistoryListedPage[],
): readonly HistoryListedTask[] {
  const seen = new Set<string>();
  return pages
    .flatMap((page) => page.tasks)
    .filter((task) => {
      const id = task.epic?.light?.id ?? task.phase?.light?.id;
      if (id === undefined) return true;
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
}

/**
 * The cursor to ask for next, or `null` when the tail is exhausted.
 *
 * `hasMore` and a usable `nextCursor` are separate facts on the wire and both
 * are required: a host that says there is more but hands back no cursor (or an
 * empty one) has nothing this client can ask with, so the tail ends there
 * rather than dispatching a request that cannot be positioned.
 */
function resolveNextCursor(
  lastPage: ListTasksResponse | undefined,
): string | null {
  if (lastPage === undefined || !lastPage.hasMore) return null;
  const cursor = lastPage.nextCursor;
  if (typeof cursor !== "string" || cursor.length === 0) return null;
  return cursor;
}

/**
 * Worst-of union of every page's own completeness statement.
 *
 * Each member is ranked by how much of the answer is MISSING, and the union
 * takes the worst rank present. A hole in any page is a hole in the union, so
 * the union can never be more complete than its least complete page.
 *
 * A SILENT page is skipped rather than collapsing the union to `null`. Absence
 * genuinely means "this host cannot say", but every page of one identity comes
 * from one host at one negotiated minor - the resolver stamps `completeness` on
 * cursor pages exactly as it does on the first - so a mixed union is
 * structurally unreachable, while deleting a real `unavailable` warning because
 * a sibling page was silent is a failure with a live path to it. A union whose
 * pages are ALL silent still answers `null`, which is today's rendering.
 */
function unionCompleteness(
  pages: ReadonlyArray<ListTasksResponse>,
): ListTasksCompleteness | null {
  let union: ListTasksCompleteness | null = null;
  for (const page of pages) {
    const statement = page.completeness;
    if (statement === undefined) continue;
    union = union === null ? statement : mergeCompleteness(union, statement);
  }
  return union;
}

// `pending` outranks `settled` (a page is still owed) and `unavailable`
// outranks both: a settled failure is a hole nothing is going to fill, so a
// union carrying one is not "still loading".
const CLOUD_PAGE_RANK: Record<ListTasksCompleteness["cloudPage"], number> = {
  settled: 0,
  pending: 1,
  unavailable: 2,
};
const FACETS_RANK: Record<ListTasksCompleteness["facets"], number> = {
  server: 0,
  partial: 1,
};
// `none` and `present` are both COMPLETE statements about local rows, ordered
// only so the union reports the fact that some page carried them. The two above
// them are the incomplete ones: `truncated` means rows were dropped,
// `suppressed-unprovable-filter` means the filter could not be answered
// locally at all - strictly less knowledge, so it ranks worst.
const LOCAL_ROWS_RANK: Record<ListTasksCompleteness["localRows"], number> = {
  none: 0,
  present: 1,
  truncated: 2,
  "suppressed-unprovable-filter": 3,
};
const SORT_RANK: Record<ListTasksCompleteness["sort"], number> = {
  server: 0,
  "loaded-union": 1,
};

function mergeCompleteness(
  left: ListTasksCompleteness,
  right: ListTasksCompleteness,
): ListTasksCompleteness {
  return {
    cloudPage: worseOf(left.cloudPage, right.cloudPage, CLOUD_PAGE_RANK),
    facets: worseOf(left.facets, right.facets, FACETS_RANK),
    localRows: worseOf(left.localRows, right.localRows, LOCAL_ROWS_RANK),
    sort: worseOf(left.sort, right.sort, SORT_RANK),
  };
}

function worseOf<Member extends string>(
  left: Member,
  right: Member,
  rank: Record<Member, number>,
): Member {
  return rank[right] > rank[left] ? right : left;
}

function isPendingLocalFirstResponse(
  response: ListTasksResponse | undefined,
): response is PendingLocalFirstResponse {
  return response?.completeness?.cloudPage === "pending";
}

/**
 * Flip a settled `unavailable` cloud page back to `pending` so the revalidation
 * effect will pick it up again.
 *
 * `facets` is deliberately left at `partial`: it is already honest while the
 * cloud leg is back in flight, and the success arm replaces the whole page
 * (facets included) rather than patching this one field.
 */
function reopenLocalFirstCloudPage(
  response: ListTasksResponse | undefined,
): ListTasksResponse | undefined {
  const completeness = response?.completeness;
  if (response === undefined || completeness === undefined) return response;
  if (completeness.cloudPage !== "unavailable") return response;
  return {
    ...response,
    completeness: { ...completeness, cloudPage: "pending" },
  };
}

function markLocalFirstCloudUnavailable(
  response: ListTasksResponse | undefined,
): ListTasksResponse | undefined {
  if (!isPendingLocalFirstResponse(response)) return response;
  return {
    ...response,
    completeness: {
      ...response.completeness,
      cloudPage: "unavailable",
      facets: "partial",
    },
  };
}

function hasSameCloudTasksPlaceholderIdentity(
  previousQueryKey: readonly unknown[] | undefined,
  currentQueryKey: readonly unknown[],
): boolean {
  if (previousQueryKey === undefined) return false;
  return (
    previousQueryKey[0] === currentQueryKey[0] &&
    previousQueryKey[1] === currentQueryKey[1] &&
    previousQueryKey[2] === currentQueryKey[2] &&
    previousQueryKey[4] === currentQueryKey[4] &&
    previousQueryKey[5] === currentQueryKey[5]
  );
}

/**
 * The cache authority for this list, or `null` when this session must issue no
 * request at all.
 *
 * A SURFACE TEST, NOT A CAPABILITY TEST, and the distinction is the whole
 * reason this is not `status === "signed-in"`. The first `epic.listTasks` leg
 * is a local-first read of the epics the host already serves off this machine's
 * disk - it draws no cloud credential (see the resolver's `localFirstInitial`
 * arm, which projects before `buildCloudHeadersFromContext` is ever called) -
 * so every identity {@link admitsLocalPlane} admits belongs here. `unverified`
 * is exactly that cohort: `root-landing-page.tsx` renders `/epics` for it, and
 * gating this call site on the verdict admitted those users to History and then
 * showed them "No tasks yet" over their own rows.
 *
 * The CLOUD leg keeps the verdict. It is gated separately on
 * {@link authorizesCloudCapability} in the revalidation effect above, so
 * widening this predicate spends no capability an `unverified` session does not
 * hold.
 *
 * `signed-out` still resolves `null` and issues nothing: there is no stored
 * identity to scope a cache to, so there is no local plane to read either.
 */
function resolveCloudTasksUserId(
  authIdentity: {
    readonly status: AuthStatus;
    readonly userId: string | null;
  },
  requestContextUserId: string | null,
): string | null {
  if (!admitsLocalPlane(authIdentity.status)) return null;
  if (authIdentity.userId === null) return null;
  if (authIdentity.userId !== requestContextUserId) return null;
  return requestContextUserId;
}

/**
 * Cache discriminator keyed by the authenticated identity from the live
 * `RequestContext` metadata, NOT the raw bearer string. The bearer is a
 * persistence-boundary concern and must not leak into TanStack query
 * keys; the `userId` from `contextMetadata` is the canonical authority
 * for "who this cache belongs to".
 */
function useAuthIdentity(): {
  readonly status: AuthStatus;
  readonly userId: string | null;
} {
  const status = useAuthStore((state) => state.status);
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  return {
    status,
    userId,
  };
}
