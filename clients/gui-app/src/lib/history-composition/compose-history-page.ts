import type { LocalHistoryReadResponse } from "@traycer/protocol/host/epic/local-history";
import type {
  ListTaskLight,
  ListTasksCompleteness,
  ListTasksSort,
  PermissionDto,
} from "@traycer/protocol/host/epic/unary-schemas";
import {
  defineComposedView,
  intersectRole,
} from "@/lib/view-composition/composed-view";
import {
  withHistoryRowPeer,
  withHistorySyncPending,
  type HistoryListedPage,
  type HistoryListedTask,
} from "./history-row-peer";

/**
 * History as the app composes it: the server pool's page, with what only the
 * person's host knows. Both contributors are registered bridges, so their
 * rows arrive as this client's canonical DTOs whatever minor each peer runs.
 */
export const HISTORY_COMPOSED_VIEW = defineComposedView("history", [
  { id: "pool-page", kind: "unary", method: "epic.listTasks" },
  { id: "host-local", kind: "unary", method: "epic.localHistory.read" },
]);

/**
 * What the host contributes to one page.
 *
 * - `contributed` - a complete contribution: its rows and tombstones are the
 *   host's truth for this request.
 * - `absent` - no host can contribute: there is none, it refused the method,
 *   it could not be reached, or its local store cannot be read. The page is
 *   then the pool's alone and SAYS so (`localRows: "truncated"`), since rows
 *   and deletions only that host holds may be missing from it.
 *
 * A contribution that may still complete is neither: no page is composed
 * from it, and a cached page waits (see `history-local-contribution`).
 */
export type HistoryHostContribution =
  | {
      readonly kind: "contributed";
      readonly read: LocalHistoryReadResponse;
    }
  | { readonly kind: "absent" };

/**
 * Whether the host's positive rows belong on this page. Tombstones apply
 * whatever this says.
 *
 * - `admit` - the first page of a listing the host answered its filters for.
 * - `cursor-page` - a later page: local rows sit outside cursor paging.
 * - `unprovable-filter` - a first page filtered by something only the server
 *   can judge (labels, groups), so no local row can be shown as matching it.
 */
export type HistoryLocalRowsPlacement =
  | "admit"
  | "cursor-page"
  | "unprovable-filter";

export interface ComposeHistoryPageInput {
  readonly page: HistoryListedPage;
  readonly contribution: HistoryHostContribution;
  readonly contributingPeerId: string | null;
  readonly sort: ListTasksSort | undefined;
  readonly query: string | undefined;
  readonly placement: HistoryLocalRowsPlacement;
  /**
   * Optional set of local-home epic IDs already displayed on the retained
   * first page. When supplied on an unfiltered `cursor-page`, only IDs already
   * shown on page 1 are deduplicated out of the cursor page so a task that
   * became local-home after page 1 loaded is not dropped from both pages. On
   * `unprovable-filter` (and when omitted) all `localHomeRows` IDs are
   * suppressed.
   */
  readonly retainedFirstPageLocalHomeIds?: ReadonlySet<string> | undefined;
}

/**
 * The composition rules, as the host's own History arm applied them when it
 * merged its local rows into the cloud page (`epic-list-tasks-resolver.ts`):
 *
 * - a tombstone removes its id from every page, cursor pages included;
 * - a LOCAL HOME wins its id over the pool's row (its home is the routing
 *   truth while the cloud copy may still be uploading), shown with the
 *   intersection of the two rows' roles;
 * - a PRESERVED ORPHAN only fills a gap: a pool row for the same id stands;
 * - local rows join only a first page whose filters the host could judge,
 *   and sit outside cursor paging and totals: `hasMore` and
 *   `nextCursor` stay the pool's;
 * - the completeness statement describes the composed page, and a page the
 *   host could not contribute to states reduced coverage rather than
 *   silently shrinking.
 */
export function composeHistoryPage(
  input: ComposeHistoryPageInput,
): HistoryListedPage {
  const { page, contribution, contributingPeerId } = input;
  const completeness = page.completeness ?? SETTLED_SERVER_PAGE;
  if (contribution.kind === "absent" || contributingPeerId === null) {
    return {
      ...page,
      completeness: {
        ...completeness,
        facets: "partial",
        localRows: "truncated",
      },
    };
  }
  const read = contribution.read;
  const pending = new Set(read.syncPendingTaskIds);
  const tombstones = new Set(read.tombstonedEpicIds);
  const poolRows = page.tasks.filter((task) => {
    const epicId = epicIdOf(task);
    return epicId === null || !tombstones.has(epicId);
  });
  const localHomeIds = collectEpicIds(read.localHomeRows);
  const suppressedLocalHomeIds = resolveSuppressedLocalHomeIds(
    localHomeIds,
    input.placement,
    input.retainedFirstPageLocalHomeIds,
  );
  const admitted = input.placement === "admit";
  const localHomeRows = admitted ? read.localHomeRows : [];
  const preservedRows = admitted ? read.preservedRows : [];
  const poolRowsById = new Map<string, ListTaskLight>();
  for (const task of poolRows) {
    const epicId = epicIdOf(task);
    if (epicId !== null) poolRowsById.set(epicId, task);
  }
  const composedLocalHomes = localHomeRows.map((row) => {
    const supplied = withHistoryRowPeer(row, contributingPeerId);
    const epicId = epicIdOf(supplied);
    if (epicId === null) return supplied;
    const poolRow = poolRowsById.get(epicId);
    return poolRow === undefined
      ? supplied
      : withIntersectedRole(supplied, poolRow);
  });
  const poolWithoutLocalHomes = poolRows.filter((task) => {
    const epicId = epicIdOf(task);
    return epicId === null || !suppressedLocalHomeIds.has(epicId);
  });
  const removedPoolRows =
    poolRows.length !== page.tasks.length ||
    (!admitted && poolWithoutLocalHomes.length !== poolRows.length);
  const gapFillers = preservedRows
    .filter((row) => {
      const epicId = epicIdOf(row);
      return epicId !== null && !poolRowsById.has(epicId);
    })
    .map((row) => withHistoryRowPeer(row, contributingPeerId));
  const injected = composedLocalHomes.length + gapFillers.length > 0;
  const tasks = injected
    ? orderComposedRows(
        [...composedLocalHomes, ...poolWithoutLocalHomes, ...gapFillers],
        input.sort,
        input.query,
      )
    : poolWithoutLocalHomes;
  return {
    ...page,
    syncPendingTaskIds: read.syncPendingTaskIds,
    tasks: tasks.map((row) => withHistorySyncPending(row, pending)),
    completeness: {
      cloudPage: completeness.cloudPage,
      facets:
        completeness.facets === "server" && !injected && !removedPoolRows
          ? "server"
          : "partial",
      localRows: localRowsStatement(input.placement, read),
      sort: injected ? "loaded-union" : completeness.sort,
    },
  };
}

/**
 * The page when the pool did not answer: what the host contributed, stated as
 * a page whose cloud half is missing. `null` when the host gave no complete
 * answer. An empty page is the caller's to judge: a local arm is an alternate
 * answer, never a conversion of a pool failure into an empty success.
 */
export function composeHistoryPageWithoutPool(
  input: Omit<ComposeHistoryPageInput, "page">,
): HistoryListedPage | null {
  const { contributingPeerId } = input;
  if (
    input.contribution.kind === "absent" ||
    contributingPeerId === null ||
    input.placement !== "admit"
  ) {
    return null;
  }
  const read = input.contribution.read;
  const pending = new Set(read.syncPendingTaskIds);
  const rows = [...read.localHomeRows, ...read.preservedRows].map((row) =>
    withHistorySyncPending(
      withHistoryRowPeer(row, contributingPeerId),
      pending,
    ),
  );
  return {
    syncPendingTaskIds: read.syncPendingTaskIds,
    tasks: orderComposedRows(rows, input.sort, input.query),
    hasMore: false,
    completeness: {
      cloudPage: "unavailable",
      facets: "partial",
      localRows: read.localRows,
      sort: "loaded-union",
    },
  };
}

function localRowsStatement(
  placement: HistoryLocalRowsPlacement,
  read: LocalHistoryReadResponse,
): ListTasksCompleteness["localRows"] {
  switch (placement) {
    case "admit":
      return read.localRows;
    case "cursor-page":
      return "none";
    case "unprovable-filter":
      // A host that holds no such row left none out: its own word stands.
      return read.localHomeRows.length + read.preservedRows.length > 0
        ? "suppressed-unprovable-filter"
        : read.localRows;
  }
}

/**
 * One host's complete answer on its own, as a page: the rows only that host
 * holds, for readers that ask a SPECIFIC host what it holds locally (the tab
 * reconciler's exemption, the local pin reading). Its `localRows` says what
 * the host claims about them.
 */
export function hostLocalHistoryPage(
  read: LocalHistoryReadResponse,
  hostId: string,
): HistoryListedPage {
  const pending = new Set(read.syncPendingTaskIds);
  return {
    syncPendingTaskIds: read.syncPendingTaskIds,
    tasks: [...read.localHomeRows, ...read.preservedRows].map((row) =>
      withHistorySyncPending(withHistoryRowPeer(row, hostId), pending),
    ),
    hasMore: false,
    completeness: {
      cloudPage: "unavailable",
      facets: "partial",
      localRows: read.localRows,
      sort: "loaded-union",
    },
  };
}

/**
 * Whether the listing states reduced coverage: rows that may belong on it are
 * missing for a reason the person cannot see - the host could not add the
 * tasks only it holds, a filter is one those tasks cannot be judged against,
 * or the serving tier did not answer (the host's rows alone, or a cached page
 * standing in for a failed request). The list says so instead of silently
 * shrinking.
 */
export function historyCoverageIsReduced(
  completeness: ListTasksCompleteness | null,
): boolean {
  return (
    completeness?.cloudPage === "unavailable" ||
    completeness?.localRows === "truncated" ||
    completeness?.localRows === "suppressed-unprovable-filter"
  );
}

const SETTLED_SERVER_PAGE: ListTasksCompleteness = {
  cloudPage: "settled",
  facets: "server",
  localRows: "none",
  sort: "server",
};

function withIntersectedRole(
  local: HistoryListedTask,
  pool: ListTaskLight,
): HistoryListedTask {
  const localPermission = local.epic?.permission ?? null;
  const poolPermission = pool.epic?.permission ?? null;
  if (
    local.epic === null ||
    local.epic === undefined ||
    localPermission === null ||
    poolPermission === null
  ) {
    return local;
  }
  const role = intersectRole(localPermission.role, poolPermission.role);
  if (role === localPermission.role) return local;
  const permission: PermissionDto = { ...localPermission, role };
  return { ...local, epic: { ...local.epic, permission } };
}

/**
 * Recent or created order over the composed rows, exactly as the host ordered
 * its merged page: pinned first (keeping pin order, with local pins after
 * cloud pins), then the sort's time key, then id. Any other sort keeps the
 * rows where the composition put them - the order is then honest about the
 * rows present and is not a global ranking, which the completeness
 * statement's `sort: "loaded-union"` says.
 */
function orderComposedRows(
  rows: readonly HistoryListedTask[],
  sort: ListTasksSort | undefined,
  query: string | undefined,
): HistoryListedTask[] {
  if (sort === "created-desc") {
    return rows.toSorted((left, right) =>
      compareByTimeKey(left, right, createdAt),
    );
  }
  const recent =
    sort === "recent" ||
    ((sort === undefined || sort === "relevance") &&
      (query === undefined || query.trim().length === 0));
  if (!recent) return [...rows];
  return rows.toSorted((left, right) =>
    compareByTimeKey(left, right, activityAt),
  );
}

function compareByTimeKey(
  left: ListTaskLight,
  right: ListTaskLight,
  timeKey: (row: ListTaskLight) => number,
): number {
  const leftPinned = left.pinned === true;
  const rightPinned = right.pinned === true;
  if (leftPinned !== rightPinned) return leftPinned ? -1 : 1;
  if (leftPinned && rightPinned) {
    // Pinned rows keep the order they came in: the server's pin order,
    // with this host's not-yet-uploaded pins after it.
    return Number(left.home === "local") - Number(right.home === "local");
  }
  const leftAt = timeKey(left);
  const rightAt = timeKey(right);
  if (leftAt !== rightAt) return rightAt - leftAt;
  // Code-unit order, descending, as the host's merged page broke ties.
  const leftId = rowId(left);
  const rightId = rowId(right);
  if (leftId === rightId) return 0;
  return leftId < rightId ? 1 : -1;
}

function createdAt(row: ListTaskLight): number {
  return row.epic?.light?.createdAt ?? row.phase?.light?.createdAt ?? 0;
}

function rowId(row: ListTaskLight): string {
  return row.epic?.light?.id ?? row.phase?.light?.id ?? "";
}

function activityAt(row: ListTaskLight): number {
  return (
    row.recentAt ??
    row.epic?.light?.updatedAt ??
    row.phase?.light?.updatedAt ??
    0
  );
}

function resolveSuppressedLocalHomeIds(
  localHomeIds: ReadonlySet<string>,
  placement: HistoryLocalRowsPlacement,
  retainedFirstPageLocalHomeIds: ReadonlySet<string> | undefined,
): ReadonlySet<string> {
  if (
    placement !== "cursor-page" ||
    retainedFirstPageLocalHomeIds === undefined
  ) {
    return localHomeIds;
  }
  const result = new Set<string>();
  for (const value of localHomeIds) {
    if (retainedFirstPageLocalHomeIds.has(value)) result.add(value);
  }
  return result;
}

function collectEpicIds(rows: readonly ListTaskLight[]): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const row of rows) {
    const epicId = epicIdOf(row);
    if (epicId !== null) ids.add(epicId);
  }
  return ids;
}

function epicIdOf(task: ListTaskLight): string | null {
  const epicId = task.epic?.light?.id;
  return typeof epicId === "string" && epicId.length > 0 ? epicId : null;
}
