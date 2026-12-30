import {
  checkFirstPageCommit,
  completeFirstPageRefresh,
  firstPageHeld,
  trackFirstPageRead,
} from "@/lib/cloud-epic-tasks-query/first-page-refresh";
import type {
  CloudListTasksRequest,
  CloudListTasksResponse,
  CloudTaskFilters,
} from "@traycer/protocol/host/organization/schemas";
import { HostMethodVersionUnsatisfiedError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  getNegotiatedHostMethodVersion,
  getNegotiatedHostMethods,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  queryOptions,
  replaceEqualDeep,
  type Query,
  type QueryClient,
} from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  hostRpcServingTierHostId,
  readProcessHostRpcTierPlan,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import { readHostServingDecision } from "@/lib/host/serving-decision";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import type {
  ListTaskLight,
  ListTasksRequest,
  ListTasksResponse,
  TaskOwnershipScope,
  TaskRepoIdentifier,
} from "@traycer/protocol/host/epic/unary-schemas";
import { formatRepoIdentifier } from "@traycer/protocol/host/epic/unary-schemas";
import {
  CURRENT_EPIC_VERSION,
  CURRENT_PHASE_VERSION,
} from "@traycer-clients/shared/epic/epic-version";
import type { HostRpcRegistry } from "@/lib/host";
import { queryKeys } from "@/lib/query-keys";
import {
  getCloudEpicTasksClient,
  registerCloudEpicTasksClient,
} from "@/lib/cloud-epic-tasks-query/client-registry";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { beginLocalFirstRevalidationEpisode } from "@/lib/cloud-epic-tasks-query/local-first-revalidation-coordinator";
import {
  trackHistoryRead,
  historyReadSequence,
} from "@/lib/cloud-epic-tasks-query/history-read-fence";
import { CloudEpicTasksRequestContextTimeoutError } from "@/lib/cloud-epic-tasks-query/request-context-timeout-error";
import {
  answerReplacing,
  beginFacetRead,
  type FacetRead,
  unaskedReaderOf,
} from "@/lib/cloud-epic-tasks-query/unasked-first-page-read";
import { CloudEpicTasksVerdictWithdrawnError } from "@/lib/cloud-epic-tasks-query/verdict-withdrawn-error";
import {
  negotiatedListTasksSortsByCreated,
  negotiatedOrganizationHistorySortsByCreated,
} from "@/lib/cloud-epic-tasks-query/created-sort-admission";
import {
  MAX_HISTORY_ENVIRONMENT_IDS,
  ORGANIZATION_HISTORY_V14_FLOOR,
  UnsupportedHistoryFilterError,
  negotiatedOrganizationHistorySupportsV14,
  type UnsupportedHistoryFilterReason,
} from "@/lib/cloud-epic-tasks-query/environment-filter-admission";
import {
  ORGANIZATION_HISTORY_TASK_KINDS_FLOOR,
  negotiatedOrganizationHistorySupportsTaskKinds,
} from "@/lib/cloud-epic-tasks-query/task-kinds-filter-admission";
import {
  admitCloudEpicTasksFirstPage,
  cloudEpicTasksRequestKeepsPages,
  followUpUncoveredHistoryInvalidation,
  hasOrganizationFilters,
  removeDeletedEpicsFromCloudTaskCaches,
} from "@/lib/cloud-epic-tasks-query/cache";
import { beginTabTitleRead } from "@/lib/cloud-epic-tasks-query/tab-titles";
import { rememberHistoryFirstPage } from "@/lib/view-replica/history-replica";
import {
  ownedCloudHistoryRow,
  historyPageFromAddress,
  type HistoryListedPage,
} from "@/lib/history-composition/history-row-peer";
import {
  composeHistoryPage,
  composeHistoryPageWithoutPool,
  hostLocalHistoryPage,
  type ComposeHistoryPageInput,
  type HistoryHostContribution,
} from "@/lib/history-composition/compose-history-page";
import {
  lastHistoryContribution,
  noteHistoryContribution,
  noteUnfilteredHistoryContributionPending,
  readHistoryHostContribution,
  startUnfilteredHistoryContributionRead,
} from "@/lib/history-composition/history-local-contribution";
import {
  normalizeTrimmedSortedStrings,
  type HistorySearchState,
} from "@/lib/history-search";
import { dedupSortWorkspaces } from "@/components/home/data/home-page.data";
import {
  cloudEpicTasksCursorReadSteps,
  cloudEpicTasksFirstPageDispatchKeepsPages,
  cloudEpicTasksHasPendingReopen,
  cloudEpicTasksPageGeneration,
  cloudEpicTasksPageIdentity,
  cloudEpicTasksPendingReopenSeq,
  completeCloudEpicTasksFirstPageFetch,
  keepCloudEpicTasksRowsLeavingFirstPage,
  resetCloudEpicTasksPageIdentity,
} from "@/stores/epics/cloud-epic-tasks-pages-store";

const PAGE_LIMIT = 20;
const UNAVAILABLE_POOL_HISTORY_PAGE: ListTasksResponse = {
  tasks: [],
  hasMore: false,
  completeness: {
    cloudPage: "unavailable",
    facets: "partial",
    localRows: "none",
    sort: "loaded-union",
  },
};
// One first-page attempt may wait this long for a matching RequestContext.
// This is deliberately not an end-to-end discovery deadline: the host's
// cloud deadline starts only after this wait authorizes dispatch. The
// QueryClient treats this timeout as terminal so its one ordinary retry cannot
// start one additional full wait and violate this one-attempt policy.
const REQUEST_CONTEXT_WAIT_TIMEOUT_MS = 15_000;

/**
 * Semantic History filters only. Transport-local `localFirstPhase` is kept
 * out of this type and its query key: initial and revalidation pages describe
 * the same list, merely at different freshness points.
 */
export type ListCloudTasksRequest = Omit<
  CloudListTasksRequest,
  "cursor" | "localFirstPhase"
>;

export function historyPageMethod(
  request: ListCloudTasksRequest,
): "epic.listTasks" | "organization.history" {
  return hasOrganizationFilters(request.filters)
    ? "organization.history"
    : "epic.listTasks";
}

export function readHistoryPagePeerId(
  client: HostClient<HostRpcRegistry> | null,
  callerHostId: string | null,
  request: ListCloudTasksRequest,
): string | null {
  const plan = readProcessHostRpcTierPlan();
  if (plan.pool === null) return callerHostId;
  const serving = readHostServingDecision(
    (hostId) => client?.resolveHostById(hostId) ?? null,
  );
  return hostRpcServingTierHostId(
    historyPageMethod(request),
    callerHostId,
    plan,
    null,
    serving,
    null,
  );
}

export function registerHistoryPrefetchPeer(
  client: HostClient<HostRpcRegistry>,
  request: ListCloudTasksRequest,
): string | null {
  const hostId = readHistoryPagePeerId(
    client,
    client.getActiveHostId(),
    request,
  );
  if (hostId === null) return null;
  registerCloudEpicTasksClient(
    hostId,
    readProcessHostRpcTierPlan().pool === null
      ? client
      : client.createRequesterForHostId(hostId),
  );
  return hostId;
}

class HistoryPagePeerChangedError extends Error {
  constructor() {
    super("History's answering device changed.");
  }
}

type LocalFirstPhase = "initial" | "revalidate";

interface FetchCloudEpicTasksScopedPageOptions {
  readonly facetRead?: FacetRead | undefined;
  readonly expectedUserId: string;
  readonly request: ListCloudTasksRequest;
  readonly cursor: string | undefined;
  readonly abortSignal: AbortSignal | undefined;
  /** Cursor pages are ordinary settled requests and omit this directive. */
  readonly localFirstPhase: LocalFirstPhase | undefined;
  /**
   * The initial page may wait for a rotating request context to become usable.
   * A cache-owned follow-up must instead fail closed if that context no longer
   * names its query user: it cannot wait across an A -> B transition and then
   * write B's page under A's infinite-lifetime cache key.
   */
  readonly requestContextPolicy: "wait" | "require-current";
}

interface DispatchedHistoryPage {
  readonly response: HistoryListedPage;
  readonly answeringHostId: string | null;
}

export const LIST_CLOUD_TASKS_REQUEST: ListCloudTasksRequest = {
  limit: PAGE_LIMIT,
  filters: null,
  sort: "recent",
  extensionPhaseVersion: String(CURRENT_PHASE_VERSION),
  extensionEpicVersion: String(CURRENT_EPIC_VERSION),
};

export function cloudEpicTasksQueryKey(
  hostId: string,
  fingerprint: string,
  request: ListCloudTasksRequest,
): readonly unknown[] {
  return queryKeys.cloudEpicTasks(hostId, fingerprint, request);
}

export function cloudEpicTasksLastKnownQueryKey(
  hostId: string,
  fingerprint: string,
): readonly unknown[] {
  return queryKeys.cloudEpicTasksLastKnown(hostId, fingerprint);
}

/**
 * Raw dispatch private to this list-specific module. Its exported first-page
 * and cursor delivery functions both cross the delete-admission boundary.
 *
 * Generic host RPC APIs intentionally remain able to dispatch arbitrary
 * methods, including `epic.listTasks`, and return their raw responses. No
 * current production caller uses those APIs for this list; this function's
 * privacy protects this module's list-specific delivery path, not generic RPC.
 */
function fetchCloudEpicTasksScopedPageByHostId(
  hostId: string,
  options: FetchCloudEpicTasksScopedPageOptions,
): Promise<DispatchedHistoryPage> {
  const client = getCloudEpicTasksClient(hostId);
  if (client === null) {
    return Promise.reject(new Error(`No host client registered for ${hostId}`));
  }
  if (options.requestContextPolicy === "require-current") {
    return dispatchScopedPageWithCurrentRequestContext(client, hostId, options);
  }
  return waitForMatchingRequestContext(client, options).then(() =>
    // Waiting is only permission to try the synchronous boundary below; an
    // already-resolved wait still resumes in a microtask, after which the
    // client may represent a different principal.
    dispatchScopedPageWithCurrentRequestContext(client, hostId, options),
  );
}

interface FetchCloudEpicTasksFirstPageOptions {
  readonly facetRead?: FacetRead | undefined;
  readonly request: ListCloudTasksRequest;
  readonly abortSignal: AbortSignal | undefined;
  readonly localFirstPhase: LocalFirstPhase | undefined;
  readonly requestContextPolicy: "wait" | "require-current";
  /**
   * The cache the page is written to, which the deletion fence edits once
   * the page is in it.
   */
  readonly queryClient: QueryClient;
}

function offlineFirstPage(
  { hostId, userId }: { readonly hostId: string; readonly userId: string },
  options: FetchCloudEpicTasksFirstPageOptions,
  composition: Omit<ComposeHistoryPageInput, "page">,
  reason: unknown,
): ListTasksResponse {
  const local = composeHistoryPageWithoutPool(composition);
  // A session without a verdict never sends the pool leg, so the host's
  // answer is the whole page it can have - an empty one included. Any
  // other pool failure with nothing local to show is the page's error.
  if (
    local === null ||
    (local.tasks.length === 0 &&
      !(reason instanceof CloudEpicTasksVerdictWithdrawnError))
  ) {
    throw reason;
  }
  const cached =
    options.request.filters === null
      ? options.queryClient.getQueryData<ListTasksResponse>(
          cloudEpicTasksQueryKey(hostId, userId, options.request),
        )
      : undefined;
  const eligible =
    cached?.tasks.filter((task) =>
      ownedCloudHistoryRow(task, hostId, userId),
    ) ?? [];
  // Keep the pool cache account-scoped. Projection supplies the computer.
  if (hostId === POOL_HOST_ID)
    return { ...UNAVAILABLE_POOL_HISTORY_PAGE, tasks: eligible };
  if (!eligible.length || composition.contribution.kind !== "contributed")
    return local;
  const pending = new Set(composition.contribution.read.syncPendingTaskIds);
  const supplied = new Set(local.tasks.map((row) => row.epic?.light?.id));
  const tasks = eligible.filter(
    (row) =>
      row.epic?.light &&
      pending.has(row.epic.light.id) &&
      !supplied.has(row.epic.light.id),
  );
  if (!tasks.length) return local;
  return composeHistoryPage({
    ...composition,
    page: historyPageFromAddress(
      { ...UNAVAILABLE_POOL_HISTORY_PAGE, tasks },
      hostId,
    ),
  });
}

/**
 * Fetches one first page and admits it before exposing it to any Query writer.
 * This is the public first-page delivery API for History.
 *
 * Under a pool key this delivers the account outcome. The History view
 * applies the current computer's contribution, including when the account
 * page was unavailable. Under a computer key the read delivers the composed
 * page. A last-known replica keeps the serving tier's settled page alone so
 * the contribution, including any newer deletions, applies on paint.
 */
export function fetchCloudEpicTasksFirstPageByHostId(
  hostId: string,
  userId: string,
  options: FetchCloudEpicTasksFirstPageOptions,
): Promise<ListTasksResponse> {
  const applyTitles =
    options.request.filters === null ? beginTabTitleRead(userId) : null;
  const readSequence = historyReadSequence(options.queryClient);
  const observedAt = Date.now();
  const localTarget = historyLocalTarget(hostId);
  const contribution = readHistoryContributionForPage(localTarget, userId, {
    filters: options.request.filters,
    abortSignal: options.abortSignal,
    requestContextPolicy: options.requestContextPolicy,
  });
  const pool = fetchCloudEpicTasksScopedPageByHostId(hostId, {
    expectedUserId: userId,
    request: options.request,
    facetRead: options.facetRead,
    cursor: undefined,
    abortSignal: options.abortSignal,
    localFirstPhase: options.localFirstPhase,
    requestContextPolicy: options.requestContextPolicy,
  });
  return Promise.allSettled([pool, contribution]).then(
    ([poolResult, contributionResult]) => {
      // Other callers can cancel a read; a late transport must not write its replica.
      options.abortSignal?.throwIfAborted();
      if (contributionResult.status === "rejected") {
        throw contributionResult.reason;
      }
      const kept =
        contributionResult.value.kind === "absent"
          ? keptHistoryContribution(localTarget, userId, {
              filters: options.request.filters,
              abortSignal: options.abortSignal,
            })
          : null;
      const composition: Omit<ComposeHistoryPageInput, "page"> = {
        contribution: kept ?? contributionResult.value,
        contributingPeerId: localTarget?.hostId ?? null,
        sort: options.request.sort,
        query: options.request.filters?.query,
        placement: hasOrganizationFilters(options.request.filters)
          ? "unprovable-filter"
          : "admit",
      };
      if (poolResult.status === "rejected") {
        if (poolResult.reason instanceof HistoryPagePeerChangedError) {
          throw poolResult.reason;
        }
        const fallback = offlineFirstPage(
          { hostId, userId },
          options,
          composition,
          poolResult.reason,
        );
        return trackHistoryRead(
          options.queryClient,
          readSequence,
          admitCloudEpicTasksFirstPage(fallback, { hostId, userId }),
        );
      }
      const { response, answeringHostId } = poolResult.value;
      const page = trackHistoryRead(
        options.queryClient,
        readSequence,
        admitCloudEpicTasksFirstPage(response, {
          hostId,
          userId,
        }),
      );
      fenceDeletionsAfterPoolPage(hostId, userId, {
        localTarget,
        filters: options.request.filters,
        abortSignal: options.abortSignal,
        queryClient: options.queryClient,
        firstRead: composition.contribution,
      });
      rememberAfterAdmission(options, {
        accountId: userId,
        hostId: answeringHostId,
        request: options.request,
        page,
        observedAt,
      });
      // Only a fresh, unfiltered local read can rule out a local home whose
      // cloud copy still carries an older title. Keep the pool cache independent.
      const updateTabs =
        applyTitles !== null && contributionResult.value.kind === "contributed";
      if (hostId === POOL_HOST_ID && !updateTabs) return page;
      const composed = admitCloudEpicTasksFirstPage(
        composeComputerPage(
          { ...composition, page: historyPageFromAddress(page, hostId) },
          kept !== null,
        ),
        { hostId, userId },
      );
      if (updateTabs) applyTitles(composed);
      if (hostId === POOL_HOST_ID) return page;
      return trackHistoryRead(options.queryClient, readSequence, composed);
    },
  );
}

/**
 * A computer's own page with its contribution. One only kept from before gives
 * way to a settled page that says which local rows there are now, or none.
 */
function composeComputerPage(
  input: ComposeHistoryPageInput,
  isKept: boolean,
): HistoryListedPage {
  const stated = input.page.completeness;
  const statesLocalRows =
    stated?.cloudPage === "settled" &&
    (stated.localRows === "none" || stated.localRows === "present");
  return isKept && statesLocalRows ? input.page : composeHistoryPage(input);
}

/**
 * What ONE host holds locally, as a page (`hostLocalHistoryPage`), with no
 * serving tier involved. For the readers that ask a specific host about its
 * own local-homed rows: the tab reconciler's exemption and the local pin
 * reading. A local read, so it spends no cloud verdict.
 */
export function fetchHostLocalHistoryPageByHostId(
  hostId: string,
  userId: string,
  options: {
    readonly filters: ListCloudTasksRequest["filters"];
    readonly abortSignal: AbortSignal | undefined;
    readonly requestContextPolicy: "wait" | "require-current";
  },
): Promise<ListTasksResponse> {
  return readHistoryContributionForPage(
    { hostId, client: getCloudEpicTasksClient(hostId) },
    userId,
    options,
  ).then((contribution) => {
    // These readers ask one host what it holds, so a host that could not
    // answer is their failure, not an empty answer: the reconciler then
    // closes nothing.
    if (contribution.kind === "absent") {
      throw new HostLocalHistoryUnavailableError();
    }
    return admitCloudEpicTasksFirstPage(
      hostLocalHistoryPage(contribution.read, hostId),
      {
        hostId,
        userId,
      },
    );
  });
}

/** The host named by a host-local read did not answer it completely. */
export class HostLocalHistoryUnavailableError extends Error {
  constructor() {
    super("The host's local History could not be read.");
    this.name = "HostLocalHistoryUnavailableError";
  }
}

/**
 * The deletion fence, run by every page that reads the host's contribution
 * beside the pool's page. A task the host deletes after that read and before
 * the cloud learns of it is on the pool's page with no tombstone to remove
 * it. A second read, dispatched only once the pool's page has arrived, sees
 * every deletion up to then; what it tombstones that the first did not goes
 * through `removeDeletedEpicsFromCloudTaskCaches`, which edits the History
 * caches and the retained cursor pages and records the deletion ledger, so a
 * page still on its way to a cache is fenced too. The page never waits on
 * this read. A deletion after the fence is any later deletion.
 */
function fenceDeletionsAfterPoolPage(
  hostId: string,
  userId: string,
  input: {
    readonly localTarget: HistoryLocalTarget | null;
    readonly filters: ListCloudTasksRequest["filters"];
    readonly abortSignal: AbortSignal | undefined;
    readonly queryClient: QueryClient;
    readonly firstRead: HistoryHostContribution;
  },
): void {
  const applied = new Set(
    input.firstRead.kind === "contributed"
      ? input.firstRead.read.tombstonedEpicIds
      : [],
  );
  readHistoryContributionForPage(input.localTarget, userId, {
    filters: input.filters,
    abortSignal: input.abortSignal,
    requestContextPolicy: "require-current",
  }).then(
    (fence) => {
      if (fence.kind !== "contributed") return;
      // The pool's cache is the account page. Its current computer's
      // tombstones are applied by the contribution projection.
      if (hostId === POOL_HOST_ID) return;
      removeDeletedEpicsFromCloudTaskCaches(
        input.queryClient,
        { hostId, userId },
        fence.read.tombstonedEpicIds.filter((id) => !applied.has(id)),
      );
    },
    // A fence that cannot be read leaves the page as the first read made it.
    () => undefined,
  );
}

interface HistoryLocalTarget {
  readonly hostId: string;
  readonly client: HostClient<HostRpcRegistry> | null;
}

/** The local leg must retain its computer across the first read and fence. */
function historyLocalTarget(listHostId: string): HistoryLocalTarget | null {
  const client = getCloudEpicTasksClient(listHostId);
  if (readProcessHostRpcTierPlan().pool === null) {
    return { hostId: listHostId, client };
  }
  const peer = useSelectionAuthorityStore.getState().servingPeer;
  if (peer?.kind !== "computer") return null;
  return {
    hostId: peer.hostId,
    client:
      peer.hostId === listHostId
        ? client
        : (client?.createRequesterForHostId(peer.hostId) ?? null),
  };
}

/**
 * The local contribution can arrive before its cloud page. Check the same
 * holds before it can independently replace rows in the list.
 */
const firstPageBlocks = new WeakMap<AbortSignal, () => boolean>();

function firstPageBlocked(signal: AbortSignal | undefined): boolean {
  return signal !== undefined && firstPageBlocks.get(signal)?.() === true;
}

/**
 * What the computer contributed before a read nobody asked for that could not
 * ask it. Such a failure says nothing about its rows, so they stay.
 */
function keptHistoryContribution(
  target: HistoryLocalTarget | null,
  userId: string,
  options: {
    readonly filters: ListCloudTasksRequest["filters"];
    readonly abortSignal: AbortSignal | undefined;
  },
): HistoryHostContribution | null {
  const { filters, abortSignal } = options;
  if (
    target === null ||
    abortSignal === undefined ||
    unaskedReaderOf(abortSignal) === null
  ) {
    return null;
  }
  const last = lastHistoryContribution(userId, target.hostId, filters);
  return last?.kind === "contributed" ? last : null;
}

/**
 * The host's contribution to one History page, read under the same
 * request-context rule as the page: it waits for, or requires, a context
 * naming the page's user and refuses one that names anyone else, exactly as
 * the page's own leg does. The unfiltered listing's answer is also recorded
 * for the replica's paint gate.
 */
async function readHistoryContributionForPage(
  target: HistoryLocalTarget | null,
  userId: string,
  options: {
    readonly filters: ListCloudTasksRequest["filters"];
    readonly abortSignal: AbortSignal | undefined;
    readonly requestContextPolicy: "wait" | "require-current";
  },
): Promise<HistoryHostContribution> {
  if (target === null) return { kind: "absent" };
  const { hostId, client } = target;
  if (client !== null && options.requestContextPolicy === "wait") {
    await waitForMatchingRequestContext(client, {
      expectedUserId: userId,
      abortSignal: options.abortSignal,
    });
  }
  if (client !== null && !hasMatchingRequestContext(client, userId)) {
    throw new Error(
      "Cloud task request context no longer matches its cache user.",
    );
  }
  const unfiltered = options.filters === null;
  const keepsLast = (): boolean =>
    keptHistoryContribution(target, userId, options) !== null;
  const held: { abandon: (() => void) | null } = { abandon: null };
  const readStartedAt = startUnfilteredHistoryContributionRead();
  try {
    const contribution = await readHistoryHostContribution({
      client,
      filters: options.filters,
      signal: options.abortSignal,
      onIncomplete: unfiltered
        ? () => {
            if (keepsLast()) return;
            held.abandon = noteUnfilteredHistoryContributionPending(
              userId,
              hostId,
            );
          }
        : null,
    });
    // Its page will be dropped, and these rows would change the list alone.
    if (firstPageBlocked(options.abortSignal)) return contribution;
    if (contribution.kind === "absent" && keepsLast()) return contribution;
    if (unfiltered || readProcessHostRpcTierPlan().pool !== null) {
      noteHistoryContribution(userId, hostId, {
        filters: options.filters,
        contribution,
        readStartedAt,
      });
    }
    return contribution;
  } finally {
    // Its own hold only, whatever the outcome: an answer older than one that
    // settled meanwhile is dropped without clearing a hold this read took
    // after that settle.
    held.abandon?.();
  }
}

interface FetchCloudEpicTasksCursorPageOptions {
  readonly request: ListCloudTasksRequest;
  readonly cursor: string;
  readonly abortSignal: AbortSignal | undefined;
  /** The cache the deletion fence edits; see `fenceDeletionsAfterPoolPage`. */
  readonly queryClient: QueryClient;
}

/**
 * Fetches one cursor page and applies the same ledger before the retained-tail
 * store receives it. `appendPage` repeats the ledger check to fence a delete
 * that lands after this page settles but before it is committed.
 */
export function fetchCloudEpicTasksCursorPageByHostId(
  hostId: string,
  userId: string,
  options: FetchCloudEpicTasksCursorPageOptions,
): Promise<ListTasksResponse> {
  // A cursor page carries no local rows, but the host's tombstones apply to
  // it too: a pool page further down can still list a task deleted here.
  const localTarget = historyLocalTarget(hostId);
  const contribution = readHistoryContributionForPage(localTarget, userId, {
    filters: options.request.filters,
    abortSignal: options.abortSignal,
    requestContextPolicy: "require-current",
  });
  return Promise.all([
    fetchCloudEpicTasksScopedPageByHostId(hostId, {
      expectedUserId: userId,
      request: options.request,
      cursor: options.cursor,
      abortSignal: options.abortSignal,
      localFirstPhase: undefined,
      requestContextPolicy: "require-current",
    }),
    contribution,
  ]).then(([{ response }, hostContribution]) => {
    if (
      readHistoryPagePeerId(
        getCloudEpicTasksClient(hostId),
        hostId,
        options.request,
      ) !== hostId
    ) {
      throw new HistoryPagePeerChangedError();
    }
    fenceDeletionsAfterPoolPage(hostId, userId, {
      localTarget,
      filters: options.request.filters,
      abortSignal: options.abortSignal,
      queryClient: options.queryClient,
      firstRead: hostContribution,
    });
    if (hostId === POOL_HOST_ID) {
      return admitCloudEpicTasksFirstPage(response, { hostId, userId });
    }
    const hasOrgFilters = hasOrganizationFilters(options.request.filters);
    const cachedFirstPage = hasOrgFilters
      ? undefined
      : options.queryClient.getQueryData<ListTasksResponse>(
          cloudEpicTasksQueryKey(hostId, userId, options.request),
        );
    return admitCloudEpicTasksFirstPage(
      composeHistoryPage({
        page: response,
        contribution: hostContribution,
        contributingPeerId: localTarget?.hostId ?? null,
        sort: options.request.sort,
        query: options.request.filters?.query,
        placement: hasOrgFilters ? "unprovable-filter" : "cursor-page",
        retainedFirstPageLocalHomeIds:
          cachedFirstPage === undefined
            ? undefined
            : collectLocalHomeEpicIds(cachedFirstPage.tasks),
      }),
      { hostId, userId },
    );
  });
}

function collectLocalHomeEpicIds(
  tasks: readonly ListTaskLight[],
): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const task of tasks) {
    const epicId = task.epic?.light?.id;
    if (
      task.home === "local" &&
      typeof epicId === "string" &&
      epicId.length > 0
    ) {
      ids.add(epicId);
    }
  }
  return ids;
}

/** The local contribution has its own query identity in a filtered pool listing. */
export function filteredHistoryContributionQueryOptions(input: {
  readonly computerId: string | null;
  readonly userId: string | null;
  readonly filters: ListCloudTasksRequest["filters"];
}) {
  const { computerId, userId, filters } = input;
  return queryOptions({
    queryKey: [
      ...queryKeys.hostMethod<HostRpcRegistry, "epic.localHistory.read">(
        computerId,
        "epic.localHistory.read",
        { filters, awaitComplete: false },
      ),
      userId,
    ],
    queryFn: ({ signal }): Promise<HistoryHostContribution> => {
      const poolClient = getCloudEpicTasksClient(POOL_HOST_ID);
      if (computerId === null || userId === null || poolClient === null) {
        return Promise.resolve({ kind: "absent" });
      }
      return readHistoryContributionForPage(
        {
          hostId: computerId,
          client: poolClient.createRequesterForHostId(computerId),
        },
        userId,
        {
          filters,
          abortSignal: signal,
          requestContextPolicy: "require-current",
        },
      );
    },
    enabled: computerId !== null && userId !== null && filters !== null,
    // The computer may have changed its local rows while it wasn't serving.
    staleTime: 0,
  });
}

// A cancelled or refused answer must not come back through the replica.
// A carried count has no freshness record outside its query.
const pendingReplicas = new WeakMap<
  AbortSignal,
  Parameters<typeof rememberHistoryFirstPage>[0]
>();

function rememberAfterAdmission(
  options: FetchCloudEpicTasksFirstPageOptions,
  snapshot: Parameters<typeof rememberHistoryFirstPage>[0],
): void {
  if (options.facetRead?.mode === "rows") return;
  if (options.facetRead && options.abortSignal)
    pendingReplicas.set(options.abortSignal, snapshot);
  else rememberHistoryFirstPage(snapshot);
}

interface PendingFirstPageCommit {
  readonly signal: AbortSignal;
  readonly facetRead: FacetRead | undefined;
  readonly queryClient: QueryClient;
  readonly queryKey: readonly unknown[];
  readonly identity: string;
  readonly keptPages: {
    readonly generation: number;
    readonly previousFirstPage: ListTasksResponse;
  } | null;
  readonly pendingReopenSeq: number | null;
}

/**
 * Links every first-page fetch's freshly wrapped response envelope to its
 * commit bookkeeping so reopen-mark completion, displaced-row reconciliation,
 * and uncovered-marker follow-ups run strictly at TanStack's actual `setData`
 * write boundary (after the retryer has resolved and can no longer be
 * cancelled or reverted).
 */
const pendingFirstPageCommits = new WeakMap<
  ListTasksResponse,
  PendingFirstPageCommit
>();

function applyPendingFirstPageCommit(
  incoming: unknown,
  admitted: unknown,
): void {
  if (!isListTasksResponse(incoming)) return;
  const pending = pendingFirstPageCommits.get(incoming);
  if (pending === undefined) return;
  pendingFirstPageCommits.delete(incoming);
  const query = pending.queryClient
    .getQueryCache()
    .find({ queryKey: pending.queryKey, exact: true });
  if (query && firstPageBlocks.has(pending.signal)) {
    checkFirstPageCommit(
      pending.identity,
      query,
      firstPageBlocked(pending.signal),
    );
  }
  const snapshot = pendingReplicas.get(pending.signal);
  if (snapshot) rememberHistoryFirstPage(snapshot);
  if (pending.facetRead) {
    pending.facetRead.carried = pending.facetRead.mode === "rows";
    if (
      query &&
      !pending.facetRead.carried &&
      (incoming.completeness?.cloudPage ?? "settled") === "settled"
    )
      completeFirstPageRefresh(query);
  }
  completeCloudEpicTasksFirstPageFetch(pending.identity, {
    coveredReopenSeq: pending.pendingReopenSeq,
    kept: pending.keptPages !== null,
  });
  if (pending.keptPages !== null && isListTasksResponse(admitted)) {
    keepCloudEpicTasksRowsLeavingFirstPage(
      pending.identity,
      pending.keptPages.generation,
      pending.keptPages.previousFirstPage,
      admitted,
    );
  }
  if (cloudEpicTasksHasPendingReopen(pending.identity)) {
    queueMicrotask(() => {
      followUpUncoveredHistoryInvalidation(
        pending.queryClient,
        pending.queryKey,
        pending.identity,
      );
    });
  }
}

/** Omit only on orders which can still replace page one after Show more. */
function facetReadForPage(
  query: Query | undefined,
  identity: string,
  request: ListCloudTasksRequest,
  heldForTick: ListTasksResponse | null,
): FacetRead | undefined {
  if (!query) return undefined;
  const counts =
    heldForTick?.completeness?.cloudPage === "settled" &&
    request.filters === null &&
    cloudEpicTasksRequestKeepsPages(request) &&
    !query.state.isInvalidated &&
    !cloudEpicTasksHasPendingReopen(identity)
      ? heldForTick.facets
      : undefined;
  return beginFacetRead(query, counts);
}

export function cloudEpicTasksFirstPageQueryOptions(
  hostId: string,
  userId: string,
  request: ListCloudTasksRequest,
) {
  return queryOptions<ListTasksResponse>({
    queryKey: cloudEpicTasksQueryKey(hostId, userId, request),
    queryFn: ({ signal, client }) => {
      const queryKey = cloudEpicTasksQueryKey(hostId, userId, request);
      const identity = cloudEpicTasksPageIdentity(hostId, userId, request);
      const pendingReopenSeq = cloudEpicTasksPendingReopenSeq(identity);
      const held = client.getQueryData<ListTasksResponse>(queryKey);
      // Query dispatch, not a consumer-owned wrapper, defines this page's
      // replacement boundary. Any active invalidation or raw Query.refetch
      // therefore clears retained cursor pages before either its first page or
      // a late cursor response can reintroduce old rows. A kept-pages read is
      // the exception, and it needs the page it replaces to say which rows
      // leave it.
      const replacedPage = cloudEpicTasksFirstPageDispatchKeepsPages(identity)
        ? held
        : undefined;
      if (replacedPage === undefined) {
        resetCloudEpicTasksPageIdentity(identity);
      }
      const generation = cloudEpicTasksPageGeneration(identity);
      // The local-first episode is likewise owned by query dispatch so no raw
      // refetch can leave a prior follow-up eligible to overwrite this page.
      const effectiveKeptPages = beginLocalFirstRevalidationEpisode(
        client,
        queryKey,
        replacedPage === undefined
          ? null
          : {
              pageIdentity: identity,
              pageGeneration: generation,
              previousFirstPage: replacedPage,
            },
      );
      // A read nobody asked for waits for the whole answer: the local half
      // alone is less than the page on screen, and its cloud half can fail.
      const unaskedReader = unaskedReaderOf(signal);
      // Keep explicit refetches (including invalidations after a mutation)
      // on their existing replacement path. Holds govern automatic reads.
      if (held !== undefined && unaskedReader !== null) {
        const yieldsToCursor =
          unaskedReader === "list" || unaskedReader === "tick";
        const steps = cloudEpicTasksCursorReadSteps(identity);
        firstPageBlocks.set(
          signal,
          () =>
            firstPageHeld(identity, yieldsToCursor) ||
            (yieldsToCursor &&
              cloudEpicTasksCursorReadSteps(identity) !== steps),
        );
      }
      const keptUnlessReplaced =
        unaskedReader !== null &&
        held !== undefined &&
        held.completeness?.cloudPage !== "pending"
          ? held
          : null;
      const cache = client.getQueryCache();
      const pageQuery = cache.find({ queryKey, exact: true });
      if (pageQuery) trackFirstPageRead(cache, pageQuery, unaskedReader);
      const facetRead = facetReadForPage(
        pageQuery,
        identity,
        request,
        unaskedReader === "tick" ? keptUnlessReplaced : null,
      );
      const answer = fetchCloudEpicTasksFirstPageByHostId(hostId, userId, {
        request,
        facetRead,
        abortSignal: signal,
        localFirstPhase: keptUnlessReplaced === null ? "initial" : "revalidate",
        requestContextPolicy: "wait",
        queryClient: client,
      });
      const firstPage =
        keptUnlessReplaced === null
          ? answer
          : answerReplacing(keptUnlessReplaced, answer, {
              signal,
              isStale: () =>
                client.getQueryState(queryKey)?.isInvalidated === true,
            });
      return firstPage.then((page) => {
        // Fresh unaliased wrapper so only this fetch's own `setData` write
        // triggers `applyPendingFirstPageCommit`, never a manual patch or an
        // aborted fetch that reverted before committing.
        const taggedPage: ListTasksResponse = { ...page };
        pendingFirstPageCommits.set(taggedPage, {
          signal,
          facetRead,
          queryClient: client,
          queryKey,
          identity,
          keptPages:
            effectiveKeptPages === null
              ? null
              : {
                  generation,
                  previousFirstPage: effectiveKeptPages.previousFirstPage,
                },
          pendingReopenSeq,
        });
        return taggedPage;
      });
    },
    // First-page delivery admits the response before it reaches TanStack so
    // callers see a fenced value. Re-apply that ledger at TanStack's actual
    // write boundary as well: a delete can land in the microtask between that
    // early admission and either an initial fetch or revalidation replacement
    // committing this query. The custom hook must also retain TanStack's
    // default identity behavior, so deep-share the admitted page against the
    // prior cache value rather than unconditionally adopting the new object.
    structuralSharing: (previous, incoming) => {
      const admitted = isListTasksResponse(incoming)
        ? admitCloudEpicTasksFirstPage(incoming, {
            hostId,
            userId,
          })
        : incoming;
      applyPendingFirstPageCommit(incoming, admitted);
      return replaceEqualDeep(previous, admitted);
    },
    // A pending kept or resetting reopen mark keeps the query stale even if a
    // manual `setQueryData` (e.g., an older local-first follow-up or title
    // patch) cleared TanStack's `isInvalidated` flag while History was closed.
    staleTime: () =>
      cloudEpicTasksHasPendingReopen(
        cloudEpicTasksPageIdentity(hostId, userId, request),
      )
        ? 0
        : Infinity,
    gcTime: Infinity,
    // Cached pages stay fresh until explicitly invalidated. If that happens
    // while History is closed, refresh when it is opened again.
    refetchOnMount: true,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}
export function listCloudTasksRequestForHistorySearch(
  search: HistorySearchState,
): ListCloudTasksRequest {
  // Selection order in `search` reflects toggle order, not display order (the
  // ambient modal state is never re-sorted the way a URL round-trip through
  // `parseHistorySearch` sorts it). Canonicalize every set-like member here so
  // two semantically identical filter selections - regardless of the order the
  // user picked them in - always produce the same request, and therefore the
  // same query key / accumulated-page identity.
  const repoIdentifiers = sortRepoIdentifiers(
    search.repos.flatMap(parseRepoLabel),
  );
  const query = search.query.trim();
  const filters: CloudTaskFilters = {};
  const taskKinds = Array.from(new Set(search.taskKinds ?? [])).sort(
    (left, right) => left.localeCompare(right),
  );
  const labelNames = normalizeTrimmedSortedStrings(search.labelNames);
  const environmentIds = normalizeTrimmedSortedStrings(search.environmentIds);
  if (taskKinds.length > 0) {
    filters.taskKinds = taskKinds;
  }
  if (labelNames.length > 0) {
    filters.labelNames = [...labelNames];
    filters.labelMatchMode = search.labelMode ?? "any";
  }
  if (taskKinds.length > 0 && (labelNames.length > 0 || taskKinds.length > 1)) {
    filters.taskKindsMatchSeparate = true;
  }
  if (environmentIds.length > 0) {
    filters.environmentIds = [...environmentIds];
  }
  if (query.length > 0) filters.query = query;
  if (repoIdentifiers.length > 0) {
    filters.repoIdentifiers = repoIdentifiers;
    filters.repoMatchMode = search.repoMode;
  }
  if (search.workspaces.length > 0) {
    filters.workspaceIdentifiers = [...dedupSortWorkspaces(search.workspaces)];
    filters.workspaceMatchMode = search.workspaceMode;
  }
  if (search.chatHosts.length > 0) {
    filters.chatHostIds = Array.from(new Set(search.chatHosts)).sort(
      (left, right) => left.localeCompare(right),
    );
    filters.chatHostMatchMode = search.chatHostMode;
  }
  if (search.ownershipScopes.length > 0) {
    filters.ownershipScopes = sortOwnershipScopes(search.ownershipScopes);
  }
  return {
    ...LIST_CLOUD_TASKS_REQUEST,
    filters: Object.keys(filters).length > 0 ? filters : null,
    sort: search.sort,
  };
}

function sortRepoIdentifiers(
  identifiers: ReadonlyArray<TaskRepoIdentifier>,
): TaskRepoIdentifier[] {
  const unique = new Map<string, TaskRepoIdentifier>();
  for (const identifier of identifiers) {
    unique.set(formatRepoIdentifier(identifier), identifier);
  }
  return Array.from(unique.values()).sort((left, right) =>
    formatRepoIdentifier(left).localeCompare(formatRepoIdentifier(right)),
  );
}

export function isListTasksResponse(
  value: unknown,
): value is ListTasksResponse {
  return (
    typeof value === "object" &&
    value !== null &&
    "tasks" in value &&
    Array.isArray(value.tasks) &&
    "hasMore" in value &&
    typeof value.hasMore === "boolean"
  );
}

function sortOwnershipScopes(
  scopes: ReadonlyArray<TaskOwnershipScope>,
): TaskOwnershipScope[] {
  return Array.from(new Set(scopes)).sort((left, right) =>
    left.localeCompare(right),
  );
}

function buildListTasksRequest(
  request: ListCloudTasksRequest,
  cursor: string | undefined,
): ListTasksRequest {
  if (cursor === undefined) {
    return request;
  }
  return { ...request, cursor };
}

function parseRepoLabel(label: string): TaskRepoIdentifier[] {
  const separatorIndex = label.indexOf("/");
  if (
    separatorIndex <= 0 ||
    separatorIndex !== label.lastIndexOf("/") ||
    separatorIndex === label.length - 1
  ) {
    return [];
  }
  return [
    {
      owner: label.slice(0, separatorIndex),
      repo: label.slice(separatorIndex + 1),
    },
  ];
}

function waitForMatchingRequestContext(
  client: HostClient<HostRpcRegistry>,
  options: Pick<
    FetchCloudEpicTasksScopedPageOptions,
    "expectedUserId" | "abortSignal"
  >,
): Promise<void> {
  if (hasMatchingRequestContext(client, options.expectedUserId)) {
    return Promise.resolve();
  }
  if (options.abortSignal?.aborted === true) {
    return Promise.reject(createAbortError());
  }
  return new Promise((resolve, reject) => {
    let timeoutId: number | null = null;
    const unsubscribe = client.onChange(() => {
      if (!hasMatchingRequestContext(client, options.expectedUserId)) {
        return;
      }
      cleanup();
      resolve();
    });
    const onAbort = () => {
      cleanup();
      reject(createAbortError());
    };
    const cleanup = () => {
      unsubscribe();
      options.abortSignal?.removeEventListener("abort", onAbort);
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
        timeoutId = null;
      }
    };
    options.abortSignal?.addEventListener("abort", onAbort, { once: true });
    timeoutId = window.setTimeout(() => {
      cleanup();
      reject(
        new CloudEpicTasksRequestContextTimeoutError(
          REQUEST_CONTEXT_WAIT_TIMEOUT_MS,
        ),
      );
    }, REQUEST_CONTEXT_WAIT_TIMEOUT_MS);
  });
}

// Negotiate after the context wait, against the actual answering tier.
function omitFacetsForPeer(
  read: FacetRead | undefined,
  peerId: string,
): boolean {
  if (read?.mode !== "eligible") return false;
  const version = getNegotiatedHostMethodVersion(peerId, "epic.listTasks");
  const omit = version?.major === 1 && version.minor >= 13;
  read.mode = omit ? "rows" : "full";
  return omit;
}

/**
 * Couples the final RequestContext check and HostClient capture in one stack.
 * Both request policies converge here: `wait` may resume after an identity
 * transition, while `require-current` must never wait at all.
 */
async function dispatchScopedPageWithCurrentRequestContext(
  client: HostClient<HostRpcRegistry>,
  hostId: string,
  options: FetchCloudEpicTasksScopedPageOptions,
): Promise<DispatchedHistoryPage> {
  if (!hasMatchingRequestContext(client, options.expectedUserId)) {
    throw new Error(
      "Cloud task request context no longer matches its cache user.",
    );
  }
  // The verdict, re-read at the POST-WAIT dispatch boundary rather than
  // trusted from the render that started the fetch: `wait` may resume after
  // the session was demoted to `unverified`, and the request-context check
  // above is about the USER, not the verdict. Without one this leg - a cloud
  // read - is not sent at all; an unverified session's first page is the
  // host's own contribution (`epic.localHistory.read`), read beside it.
  if (!authorizesCloudCapability(useAuthStore.getState().status)) {
    throw new CloudEpicTasksVerdictWithdrawnError();
  }
  const answeringHostId = readHistoryPagePeerId(
    client,
    hostId,
    options.request,
  );
  if (answeringHostId !== hostId) {
    throw new HistoryPagePeerChangedError();
  }
  if (historyPageMethod(options.request) === "organization.history") {
    return fetchOrganizationHistory(client, hostId, options);
  }
  const request = buildListTasksRequest(options.request, options.cursor);
  const rowsOnly = omitFacetsForPeer(options.facetRead, answeringHostId);
  const response = await client.requestWithSignal(
    "epic.listTasks",
    {
      ...request,
      ...(options.localFirstPhase === undefined
        ? {}
        : { localFirstPhase: options.localFirstPhase }),
      ...(rowsOnly ? { omitFacets: "all" } : {}),
    },
    options.abortSignal,
  );
  if (options.facetRead && response.facets !== undefined)
    options.facetRead.mode = "full";
  const page =
    rowsOnly &&
    response.facets === undefined &&
    response.completeness?.cloudPage === "settled"
      ? { ...response, facets: options.facetRead?.counts }
      : response;
  return {
    response: historyPageFromAddress(page, answeringHostId),
    answeringHostId,
  };
}

/**
 * Whether `peerId` can order `request` by creation date (`created-desc`),
 * checking the exact RPC method (`organization.history@1.2+` vs
 * `epic.listTasks`) that will serve `request`.
 */
export function historyCreatedSortSupported(
  peerId: string | null,
  request: ListCloudTasksRequest,
): boolean {
  if (peerId === null) return false;
  if (historyPageMethod(request) === "organization.history") {
    return negotiatedOrganizationHistorySortsByCreated(
      getNegotiatedHostMethodVersion(peerId, "organization.history"),
    );
  }
  return negotiatedListTasksSortsByCreated(
    getNegotiatedHostMethodVersion(peerId, "epic.listTasks"),
  );
}

export { hasOrganizationFilters };

function v14RefusalReason(
  filters: CloudTaskFilters | null,
): UnsupportedHistoryFilterReason {
  if (filters?.environmentIds?.length) return "environment";
  if (filters?.labelNames?.length) return "combined-type-labels";
  return "task-kinds";
}

interface OrganizationHistoryDispatchPlan {
  readonly requiresV14: boolean;
  readonly requiredFloor: typeof ORGANIZATION_HISTORY_V14_FLOOR | null;
  readonly refusalReason: UnsupportedHistoryFilterReason;
}

function planOrganizationHistoryRequirements(
  filters: CloudTaskFilters | null,
): OrganizationHistoryDispatchPlan {
  const environmentIds = filters?.environmentIds ?? [];
  if (environmentIds.length > MAX_HISTORY_ENVIRONMENT_IDS) {
    throw new UnsupportedHistoryFilterError("too-many-environments");
  }
  const hasTaskKindsFilter = Boolean(filters?.taskKinds?.length);
  const requiresV14 =
    environmentIds.length > 0 || filters?.taskKindsMatchSeparate === true;
  let requiredFloor: typeof ORGANIZATION_HISTORY_V14_FLOOR | null = null;
  if (requiresV14) requiredFloor = ORGANIZATION_HISTORY_V14_FLOOR;
  else if (hasTaskKindsFilter) {
    requiredFloor = ORGANIZATION_HISTORY_TASK_KINDS_FLOOR;
  }
  return {
    requiresV14,
    requiredFloor,
    refusalReason: requiresV14 ? v14RefusalReason(filters) : "task-kinds",
  };
}

function validateOrganizationHistoryDispatch(
  hostId: string,
  request: ListCloudTasksRequest,
): OrganizationHistoryDispatchPlan {
  const plan = planOrganizationHistoryRequirements(request.filters);
  const version = getNegotiatedHostMethodVersion(
    hostId,
    "organization.history",
  );
  if (plan.requiresV14 && !negotiatedOrganizationHistorySupportsV14(version)) {
    throw new UnsupportedHistoryFilterError(plan.refusalReason);
  }
  if (
    plan.requiredFloor === ORGANIZATION_HISTORY_TASK_KINDS_FLOOR &&
    !negotiatedOrganizationHistorySupportsTaskKinds(version)
  ) {
    throw new UnsupportedHistoryFilterError("task-kinds");
  }
  // The tier that serves `organization.history` (the pool, in a build with
  // one), whose manifest is the one that says whether it is there.
  if (!getNegotiatedHostMethods(hostId)?.has("organization.history")) {
    throw new Error("Update this device to filter by labels or groups.");
  }
  // The tier serving labels and groups can be older than the host that let
  // History offer this sort.
  if (
    request.sort === "created-desc" &&
    !negotiatedOrganizationHistorySortsByCreated(version)
  ) {
    throw new Error(
      "Update this device to use Newest created with labels or groups.",
    );
  }
  return plan;
}

async function fetchOrganizationHistory(
  client: HostClient<HostRpcRegistry>,
  hostId: string,
  options: FetchCloudEpicTasksScopedPageOptions,
): Promise<DispatchedHistoryPage> {
  const plan = validateOrganizationHistoryDispatch(hostId, options.request);
  const params: CloudListTasksRequest = {
    ...options.request,
    ...(options.cursor ? { cursor: options.cursor } : {}),
  };
  const response = await dispatchOrganizationHistory({
    client,
    params,
    abortSignal: options.abortSignal,
    requiredFloor: plan.requiredFloor,
    refusalReason: plan.refusalReason,
  });
  // Fail closed when an older cloud server silently stripped `@1.4` fields and
  // omitted the `appliedFilterContract: "v1.4"` acknowledgement. Checked before
  // the page reaches TanStack cache, cursor accumulation, or bulk selection.
  if (plan.requiresV14 && response.appliedFilterContract !== "v1.4") {
    throw new UnsupportedHistoryFilterError(
      v14RefusalReason(options.request.filters),
    );
  }
  return {
    response: historyPageFromAddress(response, hostId),
    answeringHostId: hostId,
  };
}

async function dispatchOrganizationHistory(input: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly params: CloudListTasksRequest;
  readonly abortSignal: AbortSignal | undefined;
  readonly requiredFloor: typeof ORGANIZATION_HISTORY_V14_FLOOR | null;
  readonly refusalReason: UnsupportedHistoryFilterReason;
}): Promise<CloudListTasksResponse> {
  if (input.requiredFloor === null) {
    return input.client.requestWithSignal(
      "organization.history",
      input.params,
      input.abortSignal,
    );
  }
  // Bind the strongest required minor floor (`@1.4` or `@1.3`) to the wire
  // dispatch itself so a host/pool rollback after the last handshake refuses
  // pre-send instead of stripping filter fields.
  try {
    return await input.client.requestWithSignalRequiringHostMethodVersion(
      "organization.history",
      input.params,
      input.abortSignal,
      input.requiredFloor,
    );
  } catch (error) {
    if (error instanceof HostMethodVersionUnsatisfiedError) {
      throw new UnsupportedHistoryFilterError(input.refusalReason);
    }
    throw error;
  }
}

function hasMatchingRequestContext(
  client: HostClient<HostRpcRegistry>,
  expectedUserId: string,
): boolean {
  return client.getRequestContextUserId() === expectedUserId;
}

function createAbortError(): Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException("The operation was aborted.", "AbortError");
  }
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  return error;
}
