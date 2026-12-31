import { holdFirstPage } from "@/lib/cloud-epic-tasks-query/first-page-refresh";
import { create } from "zustand";
import { hashKey } from "@tanstack/react-query";
import type {
  ListTaskLight,
  ListTasksResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { ListCloudTasksRequest } from "@/lib/cloud-epic-tasks-query/query";
import { isCloudEpicTasksQueryKey, queryKeys } from "@/lib/query-keys";
import {
  removeDeletedEpicsFromCloudTasksResponse,
  setEpicLocalHomeInCloudTasksResponse,
  setEpicPinnedInCloudTasksResponse,
} from "@/lib/cloud-epic-tasks-query/response-patches";

/**
 * Accumulated "Show more" pages for the cloud epic-tasks list, keyed by the
 * query identity (`host | user | request scope`).
 *
 * The first page lives in the TanStack Query cache, but the cursor-paginated
 * extra pages are accumulated here rather than in `useCloudEpicTasksQuery`'s
 * component state. Holding them in component state meant they were discarded the
 * moment the host surface unmounted - closing the History overlay collapsed the
 * list back to the first page on every reopen. Owning them in this module-level
 * store lets the loaded pages survive unmount/remount for the whole app session.
 *
 * Keyed by identity so distinct surfaces/filters don't clobber each other, and
 * so reopening with the same scope restores exactly the pages that were loaded.
 * In-memory only: a full reload starts a fresh list (cursors and page snapshots
 * are not worth persisting across reloads); search/filter/sort persistence is
 * owned separately by `useHistorySearchStore`.
 *
 * Each identity also carries a monotonic generation. `resetIdentity` advances
 * it whenever retained cursor pages are invalidated: a first-page dispatch,
 * successful delete, pin/reorder, last-viewed update, host-store rebind, or
 * explicit refresh. Background first-page reads of append-at-top orders
 * (`recent` and `created-desc` without organization filters) keep retained
 * pages instead: activity reconciliation (`readCloudEpicTasksFirstPageKeepingPages`)
 * and account History invalidation markers (active kept-pages refetches and
 * inactive reopen marks via `markCloudEpicTasksNextDispatchKeepsPages`).
 * `appendPage` ignores any page tagged with an older
 * generation. That guards the cursor race where a "Show more" fetch resolves
 * after any reset - without it, the in-flight response would re-create
 * `pagesByIdentity[identity]` with stale rows on top of the current first page.
 * The next-page fetch (a principal-bound TanStack mutation) captures the
 * generation when it starts and hands it back here on success.
 *
 * `registerIdentity` must run before that first fetch is dispatched, even
 * though no page or reset has touched the identity yet. Without an explicit
 * `generationByIdentity` entry, `resetCloudEpicTasksPagesForScope` only
 * iterates identities already present in `pagesByIdentity` /
 * `generationByIdentity` - a scope reset that lands while the *first*
 * "Show more" request for an identity is still in flight would find no entry
 * to bump, so the stale response's captured generation `0` would still equal
 * the (never-advanced) current generation `0` and get accepted.
 *
 * This cursor generation deliberately differs from the QueryClient-owned
 * local-first revalidation episode. The episode controls exactly one
 * asynchronous replacement of the first page; this generation controls every
 * retained cursor snapshot, including deletes and tail-only invalidations that
 * need not cancel a valid first-page revalidation. Both are advanced by a
 * first-page dispatch, their one shared reset boundary.
 */
interface CloudEpicTasksPagesStoreState {
  readonly pagesByIdentity: Readonly<
    Record<string, readonly ListTasksResponse[]>
  >;
  readonly generationByIdentity: Readonly<Record<string, number>>;
  /**
   * Identities whose first retained page is the one `keepRowsLeavingFirstPage`
   * built, so a later kept-pages read extends it instead of stacking another.
   */
  readonly identitiesWithDisplacedRowsPage: ReadonlySet<string>;
  /**
   * Session-scoped delete facts keyed by host/user scope. They are retained
   * after a list reset because a cursor started after the delete may still be
   * served from a cloud page that predates it.
   */
  readonly deletedEpicIdsByScope: Readonly<Record<string, readonly string[]>>;
  readonly registerIdentity: (identity: string) => void;
  readonly appendPage: (
    identity: string,
    generation: number,
    page: ListTasksResponse,
  ) => void;
  readonly resetIdentity: (identity: string) => void;
  /**
   * Keeps the rows a kept-pages read moved off the first page, in one page
   * ahead of the retained tails: under the Recent order a row newer activity
   * displaced belongs directly below the first page, and no retained cursor
   * page holds it. Without retained tails it keeps nothing and refuses any
   * cursor page already in flight, whose rows would follow the displaced ones.
   * A no-op for a read that began before the identity's latest reset.
   */
  readonly keepRowsLeavingFirstPage: (
    identity: string,
    generation: number,
    previousFirstPage: ListTasksResponse,
    nextFirstPage: ListTasksResponse,
  ) => void;
  readonly recordDeletedEpicIdsForScope: (
    hostId: string | null,
    userId: string,
    epicIds: ReadonlyArray<string>,
  ) => void;
  readonly setTaskPinned: (
    identityPrefix: string,
    epicId: string,
    pinned: boolean,
  ) => void;
  readonly setTaskLocalHome: (
    identityPrefix: string,
    epicId: string,
    localHome: boolean,
  ) => void;
  /**
   * `setTaskLocalHome` over every identity the user holds, whichever host
   * served it. Where an epic is durable is a property of the EPIC, and the
   * History list can be served by a host other than the one the open epic's
   * session lives on.
   */
  readonly setTaskLocalHomeForUser: (
    userId: string,
    epicId: string,
    localHome: boolean,
  ) => void;
}

export const useCloudEpicTasksPagesStore =
  create<CloudEpicTasksPagesStoreState>()((set) => ({
    pagesByIdentity: {},
    generationByIdentity: {},
    identitiesWithDisplacedRowsPage: new Set<string>(),
    deletedEpicIdsByScope: {},
    registerIdentity: (identity) => {
      set((state) => {
        if (identity in state.generationByIdentity) return state;
        return {
          generationByIdentity: {
            ...state.generationByIdentity,
            [identity]: 0,
          },
        };
      });
    },
    appendPage: (identity, generation, page) => {
      set((state) => {
        // A response tagged with a superseded generation belongs to a list
        // that was reset (e.g. by a refresh) after the fetch started - drop it
        // so late results can't revive a cleared identity.
        if (generation !== currentGeneration(state, identity)) return state;
        const pageWithoutDeletedEpics =
          removeDeletedEpicsFromCloudTasksResponse(
            page,
            deletedEpicIdsForIdentity(state, identity),
            userIdFromIdentity(identity),
          );
        const current = state.pagesByIdentity[identity] ?? [];
        return {
          pagesByIdentity: {
            ...state.pagesByIdentity,
            [identity]: [...current, pageWithoutDeletedEpics],
          },
        };
      });
    },
    resetIdentity: (identity) => {
      endCloudEpicTasksKeptPagesRead(identity);
      set((state) => {
        const generationByIdentity = {
          ...state.generationByIdentity,
          [identity]: currentGeneration(state, identity) + 1,
        };
        if (!(identity in state.pagesByIdentity)) {
          return { generationByIdentity };
        }
        const pagesByIdentity = { ...state.pagesByIdentity };
        delete pagesByIdentity[identity];
        const identitiesWithDisplacedRowsPage = new Set(
          state.identitiesWithDisplacedRowsPage,
        );
        identitiesWithDisplacedRowsPage.delete(identity);
        return {
          pagesByIdentity,
          generationByIdentity,
          identitiesWithDisplacedRowsPage,
        };
      });
    },
    keepRowsLeavingFirstPage: (
      identity,
      generation,
      previousFirstPage,
      nextFirstPage,
    ) => {
      set((state) =>
        applyKeepRowsLeavingFirstPage({
          state,
          identity,
          generation,
          previousFirstPage,
          nextFirstPage,
        }),
      );
    },
    recordDeletedEpicIdsForScope: (hostId, userId, epicIds) => {
      set((state) => {
        const scope = deletedEpicIdsScopeIdentity(hostId, userId);
        const current = state.deletedEpicIdsByScope[scope] ?? [];
        const next = new Set(current);
        for (const epicId of epicIds) next.add(epicId);
        if (next.size === current.length) return state;
        return {
          deletedEpicIdsByScope: {
            ...state.deletedEpicIdsByScope,
            [scope]: [...next],
          },
        };
      });
    },
    setTaskPinned: (identityPrefix, epicId, pinned) => {
      set((state) => {
        // In-place optimistic pin patch across every retained tail in the
        // scope. Identity-preserving on both levels (page and identity
        // bucket) so untouched scopes never re-render, and deliberately
        // generation-neutral: the patch only updates what is displayed. The
        // pin mutation's success handler resets the scope's pagination
        // afterwards - a pin reorders rows across server page boundaries,
        // so every retained cursor goes stale on commit.
        const entries = Object.entries(state.pagesByIdentity).map(
          ([identity, pages]): [string, readonly ListTasksResponse[]] => {
            if (!identity.startsWith(identityPrefix)) {
              return [identity, pages];
            }
            const nextPages = pages.map((page) =>
              setEpicPinnedInCloudTasksResponse(page, epicId, pinned),
            );
            const identityChanged = nextPages.some(
              (page, index) => page !== pages[index],
            );
            return [identity, identityChanged ? nextPages : pages];
          },
        );
        const scopeChanged = entries.some(
          ([identity, pages]) => pages !== state.pagesByIdentity[identity],
        );
        return scopeChanged
          ? { pagesByIdentity: Object.fromEntries(entries) }
          : state;
      });
    },
    setTaskLocalHome: (identityPrefix, epicId, localHome) => {
      // The home-marker twin of `setTaskPinned`, added because promotion
      // completing patched only the TanStack first page: a row loaded
      // through "Show more" lives here, kept `home: "local"`, and its
      // cloud-only actions (pin) stayed disabled until a reset or refresh.
      // Same identity-preserving, generation-neutral contract as the pin
      // patch.
      set((state) =>
        patchPagesAcrossIdentities(
          state,
          (identity) => identity.startsWith(identityPrefix),
          (page) =>
            setEpicLocalHomeInCloudTasksResponse(page, epicId, localHome),
        ),
      );
    },
    setTaskLocalHomeForUser: (userId, epicId, localHome) => {
      set((state) =>
        patchPagesAcrossIdentities(
          state,
          (identity) => userIdFromIdentity(identity) === userId,
          (page) =>
            setEpicLocalHomeInCloudTasksResponse(page, epicId, localHome),
        ),
      );
    },
  }));

function currentGeneration(
  state: Pick<CloudEpicTasksPagesStoreState, "generationByIdentity">,
  identity: string,
): number {
  return state.generationByIdentity[identity] ?? 0;
}

function taskId(task: ListTaskLight): string | undefined {
  return task.epic?.light?.id ?? task.phase?.light?.id;
}

function isSettledCloudPage(page: ListTasksResponse): boolean {
  const cloudPage = page.completeness?.cloudPage;
  return cloudPage === undefined || cloudPage === "settled";
}

function collectTaskIds(tasks: readonly ListTaskLight[]): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const task of tasks) {
    const id = taskId(task);
    if (id !== undefined) ids.add(id);
  }
  return ids;
}

function hasAnySurvivingTask(
  tasks: readonly ListTaskLight[],
  onFirstPage: ReadonlySet<string>,
): boolean {
  return tasks.some((task) => {
    const id = taskId(task);
    return id !== undefined && onFirstPage.has(id);
  });
}

/**
 * Finds the bottom row of `nextFirstPage` in `previousFirstPage` with an
 * unchanged pin bit. Because both pages are sorted descending by a
 * monotonically non-decreasing key within each pin band, every row strictly
 * after this index in `previousFirstPage` had a lower key and belongs below
 * `nextFirstPage` if it left page 1, whereas any row before this index that
 * left page 1 was deleted, revoked, or unpinned.
 */
type BoundarySort = "recent" | "created-desc";

function boundarySortForIdentity(identity: string): BoundarySort {
  const firstSeparator = identity.indexOf("|");
  if (firstSeparator < 0) return "recent";
  const secondSeparator = identity.indexOf("|", firstSeparator + 1);
  if (secondSeparator < 0) return "recent";
  try {
    const parsed: unknown = JSON.parse(identity.slice(secondSeparator + 1));
    const request: unknown = Array.isArray(parsed) ? parsed[3] : parsed;
    if (
      typeof request === "object" &&
      request !== null &&
      "sort" in request &&
      request.sort === "created-desc"
    ) {
      return "created-desc";
    }
  } catch {
    // Synthetic test identities such as "host-a|user-a|recent" are not JSON.
  }
  return "recent";
}

function taskActivityAt(task: ListTaskLight): number {
  return (
    task.recentAt ??
    task.epic?.light?.updatedAt ??
    task.phase?.light?.updatedAt ??
    0
  );
}

function taskCreatedAt(task: ListTaskLight): number {
  return task.epic?.light?.createdAt ?? task.phase?.light?.createdAt ?? 0;
}

/**
 * Whether `previousTask` occupies the same sort position as `nextTask` under
 * `boundarySort`: same id, same pin status, and (for unpinned rows) unchanged
 * timestamp for the active sort key. A tail row whose activity moved it onto
 * page 1 in `recent` does NOT match its old tail position, while an
 * activity-only update in `created-desc` still matches because creation time
 * did not move.
 */
function matchesBoundaryRow(
  previousTask: ListTaskLight,
  nextTask: ListTaskLight,
  boundarySort: BoundarySort,
): boolean {
  const nextId = taskId(nextTask);
  if (nextId === undefined || taskId(previousTask) !== nextId) return false;
  const nextPinned = nextTask.pinned ?? false;
  if ((previousTask.pinned ?? false) !== nextPinned) return false;
  if (nextPinned) {
    return (previousTask.home === "local") === (nextTask.home === "local");
  }
  return boundarySort === "created-desc"
    ? taskCreatedAt(previousTask) === taskCreatedAt(nextTask)
    : taskActivityAt(previousTask) === taskActivityAt(nextTask);
}

function findOrderBoundaryIndex(
  previousTasks: readonly ListTaskLight[],
  lastNextRow: ListTaskLight | undefined,
  boundarySort: BoundarySort,
): number {
  if (lastNextRow === undefined) return -1;
  return previousTasks.findIndex((task) =>
    matchesBoundaryRow(task, lastNextRow, boundarySort),
  );
}

function isRowInPages(
  pages: readonly ListTasksResponse[],
  lastNextRow: ListTaskLight | undefined,
  boundarySort: BoundarySort,
): boolean {
  if (lastNextRow === undefined) return false;
  return pages.some((page) =>
    page.tasks.some((task) =>
      matchesBoundaryRow(task, lastNextRow, boundarySort),
    ),
  );
}

function collectDisplacedRows(input: {
  readonly previousTasks: readonly ListTaskLight[];
  readonly boundaryIndex: number;
  readonly survivingDisplaced: readonly ListTaskLight[];
  readonly onFirstPage: ReadonlySet<string>;
}): readonly ListTaskLight[] {
  const pushedDown =
    input.boundaryIndex >= 0
      ? input.previousTasks.slice(input.boundaryIndex + 1)
      : [];
  const displaced = new Map<string, ListTaskLight>();
  for (const task of [...pushedDown, ...input.survivingDisplaced]) {
    const id = taskId(task);
    if (id === undefined || input.onFirstPage.has(id) || displaced.has(id)) {
      continue;
    }
    displaced.set(id, task);
  }
  return [...displaced.values()];
}

function resetPagesOnBoundaryChange(input: {
  readonly state: CloudEpicTasksPagesStoreState;
  readonly identity: string;
  readonly generation: number;
  readonly pages: readonly ListTasksResponse[];
  readonly shouldBumpWithoutTails: boolean;
}): Partial<CloudEpicTasksPagesStoreState> {
  const { state, identity, generation, pages, shouldBumpWithoutTails } = input;
  if (pages.length === 0) {
    if (!shouldBumpWithoutTails) return state;
    return {
      generationByIdentity: {
        ...state.generationByIdentity,
        [identity]: generation + 1,
      },
    };
  }
  const pagesByIdentity = { ...state.pagesByIdentity };
  delete pagesByIdentity[identity];
  const identitiesWithDisplacedRowsPage = new Set(
    state.identitiesWithDisplacedRowsPage,
  );
  identitiesWithDisplacedRowsPage.delete(identity);
  return {
    pagesByIdentity,
    generationByIdentity: {
      ...state.generationByIdentity,
      [identity]: generation + 1,
    },
    identitiesWithDisplacedRowsPage,
  };
}

function removeEmptyDisplacedPage(
  state: CloudEpicTasksPagesStoreState,
  identity: string,
  pages: readonly ListTasksResponse[],
): Partial<CloudEpicTasksPagesStoreState> {
  const remaining = pages.slice(1);
  const pagesByIdentity = { ...state.pagesByIdentity };
  if (remaining.length === 0) {
    delete pagesByIdentity[identity];
  } else {
    pagesByIdentity[identity] = remaining;
  }
  const identitiesWithDisplacedRowsPage = new Set(
    state.identitiesWithDisplacedRowsPage,
  );
  identitiesWithDisplacedRowsPage.delete(identity);
  return { pagesByIdentity, identitiesWithDisplacedRowsPage };
}

function updateDisplacedPages(input: {
  readonly state: CloudEpicTasksPagesStoreState;
  readonly identity: string;
  readonly generation: number;
  readonly pages: readonly ListTasksResponse[];
  readonly extendsDisplacedPage: boolean;
  readonly displaced: readonly ListTaskLight[];
}): Partial<CloudEpicTasksPagesStoreState> {
  const {
    state,
    identity,
    generation,
    pages,
    extendsDisplacedPage,
    displaced,
  } = input;
  if (displaced.length === 0 && !extendsDisplacedPage) return state;
  if (pages.length === 0) {
    // No tail to keep the displaced rows ahead of, but a "Show more"
    // may already be in flight on the replaced page's cursor; its page
    // would follow the rows this read displaced and land without them.
    // Advance the generation so that page is refused, as a reset would.
    return {
      generationByIdentity: {
        ...state.generationByIdentity,
        [identity]: generation + 1,
      },
    };
  }
  if (displaced.length === 0) {
    return removeEmptyDisplacedPage(state, identity, pages);
  }
  // Spread from a retained page, never from the first page: the first
  // page's completeness can still be a pending local-first statement,
  // which this page would then repeat for as long as it is held.
  const displacedPage: ListTasksResponse = {
    ...pages[0],
    tasks: [...displaced],
  };
  return {
    pagesByIdentity: {
      ...state.pagesByIdentity,
      [identity]: [
        displacedPage,
        ...(extendsDisplacedPage ? pages.slice(1) : pages),
      ],
    },
    identitiesWithDisplacedRowsPage: new Set([
      ...state.identitiesWithDisplacedRowsPage,
      identity,
    ]),
  };
}

function applyKeepRowsLeavingFirstPage(input: {
  readonly state: CloudEpicTasksPagesStoreState;
  readonly identity: string;
  readonly generation: number;
  readonly previousFirstPage: ListTasksResponse;
  readonly nextFirstPage: ListTasksResponse;
}): Partial<CloudEpicTasksPagesStoreState> {
  const { state, identity, generation, previousFirstPage, nextFirstPage } =
    input;
  if (generation !== currentGeneration(state, identity)) return state;
  // A pending local-first or cloud-unavailable page omits cloud rows;
  // comparing overlap against it cannot distinguish push-down or removal.
  if (
    !isSettledCloudPage(previousFirstPage) ||
    !isSettledCloudPage(nextFirstPage)
  ) {
    return state;
  }
  const pages = state.pagesByIdentity[identity] ?? [];
  const extendsDisplacedPage =
    state.identitiesWithDisplacedRowsPage.has(identity);
  const previousIds = collectTaskIds(previousFirstPage.tasks);
  const onFirstPage = collectTaskIds(nextFirstPage.tasks);
  const disjointFirstPages =
    previousIds.size > 0 &&
    !hasAnySurvivingTask(previousFirstPage.tasks, onFirstPage);
  const lastNextRow = nextFirstPage.tasks.at(-1);
  const boundarySort = boundarySortForIdentity(identity);
  const boundaryIndex = findOrderBoundaryIndex(
    previousFirstPage.tasks,
    lastNextRow,
    boundarySort,
  );
  // If the new bottom of page 1 came from neither the replaced first page nor
  // any retained page (e.g., an older task newly matching a `created-desc`
  // search landed at the bottom boundary and pushed the prior bottom row into
  // the gap ahead of page 2), the cursor chain cannot be reconciled without
  // dropping live rows - reset so "Show more" resumes from page 1's cursor.
  const unknownBoundary =
    boundaryIndex < 0 && !isRowInPages(pages, lastNextRow, boundarySort);
  // A complete page that joins none of the loaded ones says the list has moved
  // on. Refusing it to keep them would leave every later read refused as well.
  if (!nextFirstPage.hasMore || disjointFirstPages || unknownBoundary) {
    return resetPagesOnBoundaryChange({
      state,
      identity,
      generation,
      pages,
      shouldBumpWithoutTails: disjointFirstPages || previousFirstPage.hasMore,
    });
  }
  const survivingDisplaced = extendsDisplacedPage
    ? remainingDisplacedRows({
        pages,
        lastNextRow,
        lastNextIsSurvivor: boundaryIndex >= 0,
        boundarySort,
      })
    : [];
  const displaced = collectDisplacedRows({
    previousTasks: previousFirstPage.tasks,
    boundaryIndex,
    survivingDisplaced,
    onFirstPage,
  });
  return updateDisplacedPages({
    state,
    identity,
    generation,
    pages,
    extendsDisplacedPage,
    displaced,
  });
}

/**
 * Keeps only previously displaced rows that still sit below the new first
 * page's bottom. When a row from below old page 1 rose to become the new
 * bottom (`!lastNextIsSurvivor`), any displaced row above it (or all of them
 * if the new bottom came from a real cursor tail) was skipped over and is
 * dropped.
 */
function remainingDisplacedRows(input: {
  readonly pages: readonly ListTasksResponse[];
  readonly lastNextRow: ListTaskLight | undefined;
  readonly lastNextIsSurvivor: boolean;
  readonly boundarySort: BoundarySort;
}): readonly ListTaskLight[] {
  const { pages, lastNextRow, lastNextIsSurvivor, boundarySort } = input;
  const previousDisplaced = pages[0].tasks;
  if (lastNextIsSurvivor || lastNextRow === undefined) return previousDisplaced;
  const risenIndex = previousDisplaced.findIndex((task) =>
    matchesBoundaryRow(task, lastNextRow, boundarySort),
  );
  if (risenIndex >= 0) return previousDisplaced.slice(risenIndex + 1);
  for (let pageIndex = 1; pageIndex < pages.length; pageIndex += 1) {
    if (
      pages[pageIndex].tasks.some((task) =>
        matchesBoundaryRow(task, lastNextRow, boundarySort),
      )
    ) {
      return [];
    }
  }
  return previousDisplaced;
}

/**
 * Current generation for an identity, read imperatively so the next-page fetch
 * can tag its request and `appendPage` can reject responses from before the
 * latest reset.
 */
export function cloudEpicTasksPageGeneration(identity: string): number {
  return currentGeneration(useCloudEpicTasksPagesStore.getState(), identity);
}

/** Canonical identity shared by first-page dispatch and cursor-page storage. */
export function cloudEpicTasksPageIdentity(
  hostId: string,
  userId: string,
  request: ListCloudTasksRequest,
): string {
  // TanStack identifies the first-page query by canonicalizing object-key
  // order with `hashKey`. Cursor tails must name that same semantic request:
  // a raw JSON serialization makes two equivalent filters one first page but
  // two retained-tail buckets, so a first-page reset can miss an old tail.
  return `${cloudEpicTasksPageIdentityPrefix(hostId, userId)}${hashKey(
    queryKeys.cloudEpicTasks(hostId, userId, request),
  )}`;
}

/** Derives the page-store identity directly from a `cloud.listTasks` query key. */
export function cloudEpicTasksPageIdentityFromQueryKey(
  queryKey: readonly unknown[],
): string | null {
  if (
    !isCloudEpicTasksQueryKey(queryKey) ||
    queryKey[0] !== "host" ||
    typeof queryKey[1] !== "string" ||
    typeof queryKey[5] !== "string"
  ) {
    return null;
  }
  return `${cloudEpicTasksPageIdentityPrefix(queryKey[1], queryKey[5])}${hashKey(queryKey)}`;
}

/**
 * The `<host>|<user>|` prefix every identity in a scope shares, with each
 * segment ENCODED so a `|` inside a host or user id cannot be read as the
 * boundary by the scope parsers below. Spelled once, because a prefix built
 * by hand at a call site is what let an unencoded `a|b` host pass a scope
 * reset and a delete-tombstone lookup under host `a`, user `b`.
 */
export function cloudEpicTasksPageIdentityPrefix(
  hostId: string,
  userId: string,
): string {
  return `${encodeIdentitySegment(hostId)}|${encodeIdentitySegment(userId)}|`;
}

function encodeIdentitySegment(segment: string): string {
  return encodeURIComponent(segment);
}

function decodeIdentitySegment(segment: string): string {
  return decodeURIComponent(segment);
}

/**
 * A first-page dispatch supersedes every retained cursor for its exact query.
 * Keeping this next to the generation store makes raw TanStack `refetch` as
 * safe as the History callback that used to remember this reset itself.
 */
export function resetCloudEpicTasksPageIdentity(identity: string): void {
  useCloudEpicTasksPagesStore.getState().resetIdentity(identity);
}

/** Each kept-pages read in flight, per identity; a read releases only its own. */
const keptPagesReadsByIdentity = new Map<string, Set<symbol>>();
/** Each "Show more" cursor fetch in flight, per identity, shared across hooks. */
const inFlightNextPageReadsByIdentity = new Map<string, Set<symbol>>();
/** Moves as each of those fetches starts, and again as it ends. */
const cursorReadStepsByIdentity = new Map<string, number>();
interface PendingReopenIntent {
  readonly kind: "kept" | "reset";
  readonly seq: number;
}

/**
 * Reopen intent for queries marked stale while History is closed, after a
 * failed marker refresh (`kind: "kept"`), or after an explicit resetting
 * invalidation (`kind: "reset"`). Maps each identity to a monotonic sequence
 * so only a fetch dispatched at or after the latest mark (never an older
 * `setQueryData`, title patch, or superseded fetch) clears it; also drives
 * `staleTime` so manual cache writes cannot hide a pending refresh on reopen.
 */
const pendingReopenIntentByIdentity = new Map<string, PendingReopenIntent>();
let nextPendingReopenSeq = 0;
const keptFetchCommitCountByIdentity = new Map<string, number>();
let globalKeptPagesResetEpoch = 0;
const keptPagesResetEpochByIdentity = new Map<string, number>();
const keptPagesResetEpochByUser = new Map<string, number>();
const keptPagesResetEpochByHost = new Map<string, number>();

function bumpMapEpoch(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function hostIdFromIdentity(identity: string): string {
  const firstSeparator = identity.indexOf("|");
  return firstSeparator < 0
    ? ""
    : decodeIdentitySegment(identity.slice(0, firstSeparator));
}

/**
 * Monotonic counter that advances whenever any reset or kept-pages end covers
 * `identity`, allowing async follow-up loops to stop without reviving a
 * superseded kept-pages refresh.
 */
export function cloudEpicTasksKeptPagesResetEpoch(identity: string): number {
  return (
    globalKeptPagesResetEpoch +
    (keptPagesResetEpochByIdentity.get(identity) ?? 0) +
    (keptPagesResetEpochByUser.get(userIdFromIdentity(identity)) ?? 0) +
    (keptPagesResetEpochByHost.get(hostIdFromIdentity(identity)) ?? 0)
  );
}

/**
 * Monotonic counter of kept-pages first-page fetches that actually resolved
 * for `identity`, used to distinguish a committed refetch from an observer
 * unmount cancellation even when an unrelated `setQueryData` ran in between.
 */
export function cloudEpicTasksKeptFetchCommits(identity: string): number {
  return keptFetchCommitCountByIdentity.get(identity) ?? 0;
}

/**
 * Runs `read` - a first-page refetch of `identity` - with its retained cursor
 * pages kept: the dispatch skips the reset every other first-page dispatch
 * performs, and pushed-down rows stay listed below page 1.
 */
export async function readCloudEpicTasksFirstPageKeepingPages<Result>(
  identity: string,
  read: () => Promise<Result>,
): Promise<Result> {
  const token = Symbol(identity);
  const reads = keptPagesReadsByIdentity.get(identity) ?? new Set<symbol>();
  reads.add(token);
  keptPagesReadsByIdentity.set(identity, reads);
  try {
    return await read();
  } finally {
    reads.delete(token);
    if (reads.size === 0 && keptPagesReadsByIdentity.get(identity) === reads) {
      keptPagesReadsByIdentity.delete(identity);
    }
  }
}

/**
 * Tracks a "Show more" cursor fetch in flight, or a walk through every cursor
 * page, across every hook observing `identity`, so a background first-page
 * reader in another hook (such as the tray source) knows not to bypass
 * `keepRowsLeavingFirstPage` while a further page is still on the wire.
 */
export function beginCloudEpicTasksNextPageRead(identity: string): () => void {
  const token = Symbol(identity);
  const release = holdFirstPage(identity, "cursor");
  const reads =
    inFlightNextPageReadsByIdentity.get(identity) ?? new Set<symbol>();
  reads.add(token);
  inFlightNextPageReadsByIdentity.set(identity, reads);
  bumpMapEpoch(cursorReadStepsByIdentity, identity);
  return () => {
    reads.delete(token);
    bumpMapEpoch(cursorReadStepsByIdentity, identity);
    if (
      reads.size === 0 &&
      inFlightNextPageReadsByIdentity.get(identity) === reads
    ) {
      inFlightNextPageReadsByIdentity.delete(identity);
    }
    release();
  };
}

/** Unchanged between two readings only if no cursor read started or ended. */
export function cloudEpicTasksCursorReadSteps(identity: string): number {
  return cursorReadStepsByIdentity.get(identity) ?? 0;
}

export function hasInFlightCloudEpicTasksNextPage(identity: string): boolean {
  return (inFlightNextPageReadsByIdentity.get(identity)?.size ?? 0) > 0;
}

/** Whether pages loaded with "Show more" follow the first page of `identity`. */
export function hasCloudEpicTasksCursorPages(identity: string): boolean {
  const { pagesByIdentity } = useCloudEpicTasksPagesStore.getState();
  return identity in pagesByIdentity && pagesByIdentity[identity].length > 0;
}

function deleteKeptReopenIntent(identity: string): void {
  if (pendingReopenIntentByIdentity.get(identity)?.kind === "kept") {
    pendingReopenIntentByIdentity.delete(identity);
  }
}

/**
 * Marks the next committing first-page dispatch of `identity` (e.g. a mount
 * refetch after an inactive query was marked stale by a History token move, or
 * a recovery read after a failed marker refresh) as needing a refresh. Never
 * downgrades an unsatisfied `"reset"` reopen intent to `"kept"`: it advances
 * the freshness sequence while preserving reset priority until a resetting
 * fetch actually commits.
 */
export function markCloudEpicTasksNextDispatchKeepsPages(
  identity: string,
): void {
  nextPendingReopenSeq += 1;
  const existing = pendingReopenIntentByIdentity.get(identity);
  pendingReopenIntentByIdentity.set(identity, {
    kind: existing?.kind === "reset" ? "reset" : "kept",
    seq: nextPendingReopenSeq,
  });
}

/**
 * Marks `identity` as requiring a resetting first-page refetch, independently
 * of TanStack's `isInvalidated` flag so intervening manual `setQueryData`
 * patches (e.g. title edits) or older local-first follow-ups cannot consume
 * the reset before a post-reset fetch commits.
 */
export function markCloudEpicTasksNextDispatchResetsPages(
  identity: string,
): void {
  keptPagesReadsByIdentity.delete(identity);
  bumpMapEpoch(keptPagesResetEpochByIdentity, identity);
  nextPendingReopenSeq += 1;
  pendingReopenIntentByIdentity.set(identity, {
    kind: "reset",
    seq: nextPendingReopenSeq,
  });
}

/**
 * Whether `identity` carries any unsatisfied reopen mark (kept or resetting),
 * driving `staleTime` so manual `setQueryData` patches cannot hide it.
 */
export function cloudEpicTasksHasPendingReopen(identity: string): boolean {
  return pendingReopenIntentByIdentity.has(identity);
}

/**
 * Whether `identity` carries an unsatisfied kept-pages reopen mark.
 */
export function cloudEpicTasksHasPendingKeptReopen(identity: string): boolean {
  return pendingReopenIntentByIdentity.get(identity)?.kind === "kept";
}

/**
 * Whether `identity` carries an unsatisfied resetting reopen mark.
 */
export function cloudEpicTasksHasPendingResetReopen(identity: string): boolean {
  return pendingReopenIntentByIdentity.get(identity)?.kind === "reset";
}

/**
 * Current reopen-mark sequence for `identity` (kept or resetting), captured at
 * query dispatch so commit only clears the mark if no newer mark arrived after
 * dispatch.
 */
export function cloudEpicTasksPendingReopenSeq(
  identity: string,
): number | null {
  return pendingReopenIntentByIdentity.get(identity)?.seq ?? null;
}

/**
 * Whether a first-page dispatch of `identity` currently keeps retained pages
 * (either inside an active kept-pages read or carrying a pending kept reopen
 * mark). Any outstanding `"reset"` reopen intent takes precedence over an
 * active keep hold.
 */
export function cloudEpicTasksFirstPageDispatchKeepsPages(
  identity: string,
): boolean {
  const pending = pendingReopenIntentByIdentity.get(identity);
  if (pending?.kind === "reset") return false;
  return keptPagesReadsByIdentity.has(identity) || pending?.kind === "kept";
}

/**
 * Records that a first-page fetch for `identity` committed to TanStack's query
 * cache, clearing any pending reopen mark covered by that dispatch and
 * counting kept-pages commits for active refresh drivers.
 */
export function completeCloudEpicTasksFirstPageFetch(
  identity: string,
  options: {
    readonly coveredReopenSeq: number | null;
    readonly kept: boolean;
  },
): void {
  if (
    options.coveredReopenSeq !== null &&
    pendingReopenIntentByIdentity.get(identity)?.seq ===
      options.coveredReopenSeq
  ) {
    pendingReopenIntentByIdentity.delete(identity);
  }
  if (options.kept) {
    bumpMapEpoch(keptFetchCommitCountByIdentity, identity);
  }
}

/**
 * Ends any kept-pages read's hold and any pending kept reopen mark on
 * `identity`, so the dispatch that follows resets its pages. A manual refresh
 * calls this first: a person asking for the list again must get it again even
 * while a background read is in flight. Any pending resetting reopen mark is
 * preserved until a post-reset fetch commits.
 */
export function endCloudEpicTasksKeptPagesRead(identity: string): void {
  keptPagesReadsByIdentity.delete(identity);
  deleteKeptReopenIntent(identity);
  bumpMapEpoch(keptPagesResetEpochByIdentity, identity);
}

/**
 * Ends every active kept-pages hold and pending kept reopen mark in
 * `hostId`/`userId` scope before a resetting invalidation or tail reset.
 */
export function endCloudEpicTasksKeptPagesReadsForScope(
  hostId: string | null,
  userId: string,
): void {
  const identities = new Set([
    ...keptPagesReadsByIdentity.keys(),
    ...pendingReopenIntentByIdentity.keys(),
  ]);
  for (const identity of identities) {
    if (cloudEpicTasksPageIdentityMatchesScope(identity, hostId, userId)) {
      keptPagesReadsByIdentity.delete(identity);
      deleteKeptReopenIntent(identity);
      bumpMapEpoch(keptPagesResetEpochByIdentity, identity);
    }
  }
  if (hostId === null) {
    bumpMapEpoch(keptPagesResetEpochByUser, userId);
  } else {
    bumpMapEpoch(keptPagesResetEpochByHost, hostId);
  }
}

/**
 * Ends every active kept-pages hold and pending kept reopen mark for one host
 * (or every host when `hostId` is `null`) before a resetting host-scope
 * invalidation.
 */
export function endCloudEpicTasksKeptPagesReadsForHost(
  hostId: string | null,
): void {
  if (hostId === null) {
    keptPagesReadsByIdentity.clear();
    for (const identity of [...pendingReopenIntentByIdentity.keys()]) {
      deleteKeptReopenIntent(identity);
    }
    globalKeptPagesResetEpoch += 1;
    return;
  }
  const prefix = `${encodeIdentitySegment(hostId)}|`;
  const identities = new Set([
    ...keptPagesReadsByIdentity.keys(),
    ...pendingReopenIntentByIdentity.keys(),
  ]);
  for (const identity of identities) {
    if (identity.startsWith(prefix)) {
      keptPagesReadsByIdentity.delete(identity);
      deleteKeptReopenIntent(identity);
      bumpMapEpoch(keptPagesResetEpochByIdentity, identity);
    }
  }
  bumpMapEpoch(keptPagesResetEpochByHost, hostId);
}

export function keepCloudEpicTasksRowsLeavingFirstPage(
  identity: string,
  generation: number,
  previousFirstPage: ListTasksResponse,
  nextFirstPage: ListTasksResponse,
): void {
  useCloudEpicTasksPagesStore
    .getState()
    .keepRowsLeavingFirstPage(
      identity,
      generation,
      previousFirstPage,
      nextFirstPage,
    );
}

/**
 * Registers an identity's generation entry imperatively, before the fetch
 * that will read it via `cloudEpicTasksPageGeneration` is dispatched. Must be
 * called first so a scope reset landing during that very first in-flight
 * request has an entry to advance - see the store-level doc comment.
 */
export function registerCloudEpicTasksPageIdentity(identity: string): void {
  useCloudEpicTasksPagesStore.getState().registerIdentity(identity);
}

/**
 * Drops every accumulated pagination tail for one host/user and advances
 * their generations so in-flight tails are rejected on arrival. The pin
 * mutation patches rows in place at mutate time (`setCloudEpicTasksPagePinned`)
 * and calls this on success: the committed reorder crosses server page
 * boundaries, so every retained cursor is stale and a later "Show more"
 * against one could silently skip rows.
 */
export function resetCloudEpicTasksPagesForScope(
  hostId: string | null,
  userId: string,
): void {
  endCloudEpicTasksKeptPagesReadsForScope(hostId, userId);
  const state = useCloudEpicTasksPagesStore.getState();
  const identities = new Set([
    ...Object.keys(state.pagesByIdentity),
    ...Object.keys(state.generationByIdentity),
  ]);
  identities.forEach((identity) => {
    if (cloudEpicTasksPageIdentityMatchesScope(identity, hostId, userId)) {
      state.resetIdentity(identity);
    }
  });
}

/**
 * The only retained-tail delete boundary. It first retains the delete fact for
 * future cursor admissions, then clears matching pages and advances each
 * generation for cursor requests already in flight.
 */
export function invalidateCloudEpicTasksPagesForDeletedEpics(
  hostId: string | null,
  userId: string,
  epicIds: ReadonlyArray<string>,
): void {
  useCloudEpicTasksPagesStore
    .getState()
    .recordDeletedEpicIdsForScope(hostId, userId, epicIds);
  resetCloudEpicTasksPagesForScope(hostId, userId);
}

/**
 * Returns every delete fact which reaches this host/user page: a broadcast
 * delete applies to every host for the user, while a host-local delete only
 * applies to that host. The list-specific admission layer uses it for each
 * incoming History first page and last-known fallback write; `appendPage`
 * uses the same facts for cursor tails. Generic host RPC remains outside this
 * module's list-specific delivery contract.
 */
export function deletedCloudEpicTasksPageEpicIdsForScope(
  hostId: string | null,
  userId: string,
): ReadonlySet<string> {
  return deletedEpicIdsForScope(
    useCloudEpicTasksPagesStore.getState(),
    hostId,
    userId,
  );
}

/**
 * Drops every accumulated pagination tail for one HOST, every user. A local
 * store rebind republishes the host's durability store wholesale, so a tail
 * answered by the abandoned store is stale for whoever loaded it - its rows,
 * home markers and cursors all name the old store's world.
 */
export function resetCloudEpicTasksPagesForHost(hostId: string): void {
  const state = useCloudEpicTasksPagesStore.getState();
  const prefix = `${encodeIdentitySegment(hostId)}|`;
  const identities = new Set([
    ...Object.keys(state.pagesByIdentity),
    ...Object.keys(state.generationByIdentity),
  ]);
  identities.forEach((identity) => {
    if (identity.startsWith(prefix)) state.resetIdentity(identity);
  });
}

/**
 * Drops only last-viewed pagination tails for one host/user. Recording a view
 * can move rows across page boundaries for that ordering, but leaves cursors
 * for every other sort valid.
 */
export function resetLastViewedCloudEpicTasksPagesForScope(
  hostId: string,
  userId: string,
): void {
  const state = useCloudEpicTasksPagesStore.getState();
  const prefix = cloudEpicTasksPageIdentityPrefix(hostId, userId);
  const identities = new Set([
    ...Object.keys(state.pagesByIdentity),
    ...Object.keys(state.generationByIdentity),
  ]);
  identities.forEach((identity) => {
    if (
      identity.startsWith(prefix) &&
      identity.includes('"sort":"last-viewed"')
    ) {
      state.resetIdentity(identity);
    }
  });
}

function cloudEpicTasksPageIdentityMatchesScope(
  identity: string,
  hostId: string | null,
  userId: string,
): boolean {
  const firstSeparator = identity.indexOf("|");
  if (firstSeparator < 0) return false;
  const secondSeparator = identity.indexOf("|", firstSeparator + 1);
  if (secondSeparator < 0) return false;
  // Compared ENCODED, the way the identity was written.
  return (
    identity.slice(firstSeparator + 1, secondSeparator) ===
      encodeIdentitySegment(userId) &&
    (hostId === null ||
      identity.slice(0, firstSeparator) === encodeIdentitySegment(hostId))
  );
}

function deletedEpicIdsForIdentity(
  state: Pick<CloudEpicTasksPagesStoreState, "deletedEpicIdsByScope">,
  identity: string,
): ReadonlySet<string> {
  const firstSeparator = identity.indexOf("|");
  const secondSeparator = identity.indexOf("|", firstSeparator + 1);
  if (firstSeparator < 0 || secondSeparator < 0) return new Set<string>();
  const hostId = decodeIdentitySegment(identity.slice(0, firstSeparator));
  const userId = decodeIdentitySegment(
    identity.slice(firstSeparator + 1, secondSeparator),
  );
  return deletedEpicIdsForScope(state, hostId, userId);
}

function deletedEpicIdsForScope(
  state: Pick<CloudEpicTasksPagesStoreState, "deletedEpicIdsByScope">,
  hostId: string | null,
  userId: string,
): ReadonlySet<string> {
  return new Set([
    ...(state.deletedEpicIdsByScope[
      deletedEpicIdsScopeIdentity(null, userId)
    ] ?? []),
    ...(hostId === null
      ? []
      : (state.deletedEpicIdsByScope[
          deletedEpicIdsScopeIdentity(hostId, userId)
        ] ?? [])),
  ]);
}

function deletedEpicIdsScopeIdentity(
  hostId: string | null,
  userId: string,
): string {
  return JSON.stringify([hostId, userId]);
}

export function patchCloudEpicTasksPages(
  hostId: string | null,
  userId: string,
  patch: (page: ListTasksResponse) => ListTasksResponse,
): void {
  useCloudEpicTasksPagesStore.setState((state) =>
    patchPagesAcrossIdentities(
      state,
      (identity) =>
        cloudEpicTasksPageIdentityMatchesScope(identity, hostId, userId),
      patch,
    ),
  );
}

function patchPagesAcrossIdentities(
  state: CloudEpicTasksPagesStoreState,
  matches: (identity: string) => boolean,
  patch: (page: ListTasksResponse) => ListTasksResponse,
):
  | CloudEpicTasksPagesStoreState
  | Pick<CloudEpicTasksPagesStoreState, "pagesByIdentity"> {
  const entries = Object.entries(state.pagesByIdentity).map(
    ([identity, pages]): [string, readonly ListTasksResponse[]] => {
      if (!matches(identity)) return [identity, pages];
      const nextPages = pages.map(patch);
      const identityChanged = nextPages.some(
        (page, index) => page !== pages[index],
      );
      return [identity, identityChanged ? nextPages : pages];
    },
  );
  const scopeChanged = entries.some(
    ([identity, pages]) => pages !== state.pagesByIdentity[identity],
  );
  return scopeChanged
    ? { pagesByIdentity: Object.fromEntries(entries) }
    : state;
}

function userIdFromIdentity(identity: string): string {
  const firstSeparator = identity.indexOf("|");
  const secondSeparator = identity.indexOf("|", firstSeparator + 1);
  return secondSeparator < 0
    ? ""
    : decodeIdentitySegment(
        identity.slice(firstSeparator + 1, secondSeparator),
      );
}

/**
 * Flips one epic's `pinned` bit inside every retained "Show more" tail for
 * one host/user - the pages-store half of the optimistic pin patch (the
 * cached first page lives in TanStack Query and is patched by
 * `setEpicPinnedInCloudTaskCaches`).
 */
export function setCloudEpicTasksPagePinned(
  hostId: string,
  userId: string,
  epicId: string,
  pinned: boolean,
): void {
  useCloudEpicTasksPagesStore
    .getState()
    .setTaskPinned(
      cloudEpicTasksPageIdentityPrefix(hostId, userId),
      epicId,
      pinned,
    );
}

/**
 * Flips one epic's `home` marker inside every retained "Show more" tail for
 * one host/user - the pages-store half of the promotion home patch (the
 * cached first page lives in TanStack Query and is patched by
 * `setEpicLocalHomeInCloudTaskCaches`).
 */
export function setCloudEpicTasksPageLocalHome(
  hostId: string,
  userId: string,
  epicId: string,
  localHome: boolean,
): void {
  useCloudEpicTasksPagesStore
    .getState()
    .setTaskLocalHome(
      cloudEpicTasksPageIdentityPrefix(hostId, userId),
      epicId,
      localHome,
    );
}

/**
 * The home patch for every host's retained tails the user holds. The open
 * epic's session reports the fact, and it lives on ONE host, while the
 * History list showing the row may be served by another - the app-wide
 * (effective) host, in a tab pinned elsewhere. Scoping the patch to the
 * session's host left the other host's rows `home: "local"`.
 */
export function setCloudEpicTasksPageLocalHomeForUser(
  userId: string,
  epicId: string,
  localHome: boolean,
): void {
  useCloudEpicTasksPagesStore
    .getState()
    .setTaskLocalHomeForUser(userId, epicId, localHome);
}
