import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { ListTasksCompleteness } from "@traycer/protocol/host/epic/unary-schemas";
import type { WorktreeHostEntryV12 } from "@traycer/protocol/host/worktree-schemas";
import type { DeleteTasksDialogProps } from "@/components/epics/delete-tasks-dialog";
import {
  retryHistoryDelete,
  takeHistoryDeleteRetries,
  type HistoryDeleteRetry,
} from "@/components/epics/history-delete-retry";
import { historyItemDisplayTitle } from "@/components/epics/history-item-title";
import type { PanelSelectionControls } from "@/components/epics/history-task-controls";
import {
  countTaskWorktrees,
  namesHostOutsideSurface,
  sweepOpeningHostId,
} from "@/components/epics/sweep-host-model";
import type { SweepWorktreesFlow } from "@/components/epics/sweep-worktrees-flow";
import type { DeleteTasksRequest } from "@/components/epics/use-delete-tasks-summary";
import { usePaneFocused } from "@/components/epic-tabs/pane-visibility-context";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import { canDeleteHistoryItem } from "@/components/home/data/home-page.data";
import {
  readPendingDeleteEpicIds,
  useEpicBatchDelete,
  useEpicDeleteDestination,
  useEpicDeleteRequestUserId,
  usePendingDeleteEpicIds,
} from "@/hooks/epic/use-epic-batch-delete-mutation";
import { useTaskDeleteWorktreeCandidates } from "@/hooks/epic/use-task-delete-worktree-candidates-query";
import type { UseHistoryQueryResult } from "@/hooks/home/use-history-query";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useWorktreeHostIndexForClient } from "@/hooks/worktree/use-task-worktree-metadata-query";
import type { UnsupportedHistoryFilterReason } from "@/lib/cloud-epic-tasks-query/environment-filter-admission";
import {
  historyActionScopeMatches,
  historyRowEvidence,
  historyRowPeerId,
  type HistoryActionScope,
  type HistoryRowEvidence,
} from "@/lib/history-composition/history-row-peer";
import {
  normalizeTrimmedSortedStrings,
  type HistorySearchState,
} from "@/lib/history-search";
import { useOptionalHostClient } from "@/lib/host/runtime";
import { servingPeerHostIdOf } from "@/lib/host/serving-decision";
import { withMemberToggled } from "@/lib/immutable-set";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";

const EMPTY_WORKTREES: readonly WorktreeHostEntryV12[] = [];
const NO_ITEMS: readonly HistoryItem[] = [];

/**
 * Select all's walk through the pages that are not loaded yet. `incomplete` is
 * one that ended by itself with pages missing, which the person is told; one
 * they ended themselves goes back to `idle`.
 */
type SelectAllWalk = "idle" | "running" | "incomplete";

interface SelectAllControllerSlot {
  current: AbortController | null;
}

function abortSelectAllController(slot: SelectAllControllerSlot): void {
  slot.current?.abort();
  slot.current = null;
}

function setSelectAllController(
  slot: SelectAllControllerSlot,
  controller: AbortController,
): void {
  slot.current = controller;
}

function clearSelectAllController(
  slot: SelectAllControllerSlot,
  controller: AbortController,
): void {
  if (slot.current === controller) slot.current = null;
}

export interface HistorySelectionInput {
  /** False for the read-only picker: nothing here can start. */
  readonly selectionEnabled: boolean;
  readonly items: ReadonlyArray<HistoryItem>;
  readonly worktreesByEpicId: ReadonlyMap<
    string,
    readonly WorktreeHostEntryV12[]
  >;
  readonly search: HistorySearchState;
  readonly filterUnsupported: UnsupportedHistoryFilterReason | null;
  /** The filter's rows are withheld, so there is no matching set to select. */
  readonly rowsWithheld: boolean;
  /** What the list says it holds; null while it says nothing. */
  readonly completeness: ListTasksCompleteness | null;
  readonly poolConfigured: boolean;
  readonly deletePeerId: string | null;
  readonly history: Pick<
    UseHistoryQueryResult,
    | "isFetching"
    | "hostId"
    | "readPagePeerId"
    | "sort"
    | "fetchAllItems"
    | "hasNextPage"
    | "hasUnloadedItems"
    | "isFetchingNextPage"
    | "cloudPagePending"
    | "isCountPending"
    | "error"
    | "currentUserId"
    | "localContextMatchKey"
  >;
}

export interface HistorySelection {
  readonly selectionMode: boolean;
  readonly selectedIds: ReadonlySet<string>;
  readonly selectAllPending: boolean;
  readonly controls: PanelSelectionControls;
  readonly toggleSelection: (id: string) => void;
  readonly requestDelete: (ids: ReadonlyArray<string>) => void;
  readonly requestSweep: (epicId: string) => void;
  readonly abortSelectAll: () => void;
  /** Whether an action chosen under `scope` would still act in that scope. */
  readonly matchesHistoryScope: (scope: HistoryActionScope) => boolean;
  readonly deleteDialog: DeleteTasksDialogProps;
  readonly sweepFlow: ComponentProps<typeof SweepWorktreesFlow>;
}

type PendingHistoryDelete = HistoryActionScope & {
  readonly ids: ReadonlyArray<string>;
  readonly selectedRows: ReadonlyMap<string, HistoryRowEvidence>;
  /** The rows as they were when the delete was asked for. */
  readonly rows: ReadonlyMap<string, HistoryItem>;
  readonly fromSelectAll: boolean;
  /** The computer the delete goes to. A pool decides it for each row. */
  readonly deletingHostId: string | null;
};

function useHistoryDeleteConfirmation(
  items: ReadonlyArray<HistoryItem>,
  pendingDelete: PendingHistoryDelete | null,
  scope: {
    readonly hostId: string | null;
    readonly deletePeerId: string | null;
    readonly poolConfigured: boolean;
  },
) {
  const { hostId, deletePeerId, poolConfigured } = scope;
  const itemsByEpicId = useMemo(
    () => new Map(items.map((item) => [item.epicId, item])),
    [items],
  );
  const pendingRows = useMemo(() => {
    const rows = new Map<string, HistoryRowEvidence>();
    if (!poolConfigured || pendingDelete === null) return rows;
    for (const id of pendingDelete.ids) {
      const item = itemsByEpicId.get(id);
      const row =
        item === undefined
          ? pendingDelete.selectedRows.get(id)
          : historyRowEvidence(item);
      if (row !== undefined) rows.set(id, row);
    }
    return rows;
  }, [itemsByEpicId, pendingDelete, poolConfigured]);
  // The computer that deletes each task, so the dialog and the worktree check
  // name the same one.
  const rowPeerIds = useMemo(() => {
    const peers = new Map<string, string | null>();
    if (!poolConfigured || pendingDelete === null) return peers;
    const { ids, listPeerId, peerId } = pendingDelete;
    for (const id of ids) {
      peers.set(
        id,
        historyRowPeerId(listPeerId, peerId, pendingRows.get(id), false),
      );
    }
    return peers;
  }, [pendingDelete, pendingRows, poolConfigured]);
  const worktreeDeleteIds = useMemo(() => {
    if (pendingDelete === null) return null;
    if (!poolConfigured) return pendingDelete.ids;
    const { ids: pendingIds, listPeerId, peerId } = pendingDelete;
    if (peerId === null || peerId === POOL_HOST_ID) return null;
    if (deletePeerId !== peerId || hostId !== listPeerId) return null;
    const ids = pendingIds.filter((id) => rowPeerIds.get(id) === peerId);
    return ids.length === 0 ? null : ids;
  }, [deletePeerId, hostId, pendingDelete, rowPeerIds, poolConfigured]);
  const request = useMemo<DeleteTasksRequest | null>(() => {
    if (pendingDelete === null) return null;
    const { ids, rows, peerId } = pendingDelete;
    return {
      ids,
      tasks: ids.flatMap((id) => {
        const item = itemsByEpicId.get(id) ?? rows.get(id);
        if (item === undefined) return [];
        const deletingHostId = poolConfigured
          ? (rowPeerIds.get(id) ?? null)
          : pendingDelete.deletingHostId;
        return [{ item, deletingHostId }];
      }),
      fromSelectAll: pendingDelete.fromSelectAll,
      worktreeHostId: poolConfigured ? peerId : hostId,
    };
  }, [hostId, itemsByEpicId, pendingDelete, rowPeerIds, poolConfigured]);
  return {
    itemsByEpicId,
    request,
    pendingRows,
    worktreeDeleteIds,
    worktreeHostId: poolConfigured ? (pendingDelete?.peerId ?? null) : null,
  };
}

/**
 * Select all needs something to select, and every retained page reachable when
 * some are not loaded yet, and no page read in flight.
 */
function canSelectAllHistory(args: {
  readonly selectableCount: number;
  readonly hasUnloadedItems: boolean;
  readonly hasNextPage: boolean;
  /** No row is on screen, whatever the list holds. */
  readonly rowsHidden: boolean;
  readonly isBusy: boolean;
}): boolean {
  if (args.isBusy || args.rowsHidden) return false;
  if (args.hasUnloadedItems) return args.hasNextPage;
  return args.selectableCount > 0;
}

/** "Deselect all" only once every matching Task is loaded and selected. */
function isEveryHistoryItemSelected(args: {
  readonly selectableCount: number;
  readonly selectedCount: number;
  readonly hasUnloadedItems: boolean;
}): boolean {
  return (
    !args.hasUnloadedItems &&
    args.selectableCount > 0 &&
    args.selectedCount === args.selectableCount
  );
}

function canEnterHistorySelection(args: {
  readonly selectableCount: number;
  readonly hasUnloadedItems: boolean;
  readonly hasNextPage: boolean;
  /** No row is on screen, whatever the list holds. */
  readonly rowsHidden: boolean;
  readonly isFetching: boolean;
}): boolean {
  if (args.isFetching || args.rowsHidden) return false;
  return (
    args.selectableCount > 0 || (args.hasUnloadedItems && args.hasNextPage)
  );
}

/**
 * Identifies which Tasks the search matches, ignoring how they are ordered.
 * `sort` and `sortExplicit` are left out on purpose: re-sorting shows the same
 * Tasks, so it keeps the selection and any select-all in flight.
 */
function historyMatchingSetKey(search: HistorySearchState): string {
  return JSON.stringify({
    taskKinds: search.taskKinds ?? null,
    labelNames: search.labelNames ?? null,
    labelMode: search.labelMode ?? null,
    environmentIds: normalizeTrimmedSortedStrings(search.environmentIds),
    query: search.query,
    repos: search.repos,
    repoMode: search.repoMode,
    workspaces: search.workspaces,
    workspaceMode: search.workspaceMode,
    chatHosts: search.chatHosts,
    chatHostMode: search.chatHostMode,
    ownershipScopes: search.ownershipScopes,
  });
}

/**
 * History's selection, Select all, and the delete and sweep they lead to.
 * Every admission a delete passes - the row's permission, a delete or move
 * already in flight, the account and computer it was chosen under - is asked
 * here, again at each step up to the confirmation.
 */
export function useHistorySelection(
  input: HistorySelectionInput,
): HistorySelection {
  const {
    selectionEnabled,
    items,
    worktreesByEpicId,
    search,
    filterUnsupported,
    completeness,
    poolConfigured,
    deletePeerId,
  } = input;
  const {
    isFetching,
    hostId,
    readPagePeerId,
    sort,
    fetchAllItems,
    hasNextPage,
    hasUnloadedItems,
    isFetchingNextPage,
    cloudPagePending,
    isCountPending,
    error,
    currentUserId,
    localContextMatchKey,
  } = input.history;
  // A read error is drawn in place of the rows, which stay in `items`.
  const rowsHidden = input.rowsWithheld || error !== null;
  const shownItems = rowsHidden ? NO_ITEMS : items;

  const selectAllController = useRef<AbortController | null>(null);
  const [selectAllWalk, setSelectAllWalk] = useState<SelectAllWalk>("idle");
  // Ending a walk keeps what it has selected so far.
  const abortSelectAll = useCallback(() => {
    abortSelectAllController(selectAllController);
    setSelectAllWalk((walk) => (walk === "running" ? "idle" : walk));
  }, []);
  const interruptSelectAll = useCallback(() => {
    if (selectAllController.current === null) return;
    abortSelectAllController(selectAllController);
    setSelectAllWalk("incomplete");
  }, []);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [selectionMode, setSelectionMode] = useState(false);
  // Keyed on the matching SET, not the whole search: a sort change reorders
  // the same Tasks, so it must not cancel a select-all or drop the selection.
  const matchingSetKey = historyMatchingSetKey(search);
  useEffect(
    () => abortSelectAll,
    [abortSelectAll, matchingSetKey, hostId, currentUserId, filterUnsupported],
  );
  useEffect(
    () => interruptSelectAll,
    [interruptSelectAll, localContextMatchKey],
  );
  // A fetch that starts for the same request (a refetch of the first page,
  // the search contexts or PR activity) can change what the walk is
  // collecting, so it cancels the walk. The one exemption is the run where
  // the sort itself just changed: a re-sort keeps the matching set, and any
  // fetch it starts is for the re-sorted request.
  const sortRef = useRef(sort);
  useEffect(() => {
    const resorted = sortRef.current !== sort;
    sortRef.current = sort;
    if (isFetching && !resorted) interruptSelectAll();
  }, [interruptSelectAll, isFetching, sort]);
  const [pendingDelete, setPendingDelete] =
    useState<PendingHistoryDelete | null>(null);
  // Explicit user overrides of the per-worktree checkbox. Absent entries fall
  // back to the default: only PROVEN-removable candidates (clean + a non-null
  // branch status that is merged or has no local-only commits) start checked;
  // unproven (null status) and dirty rows start unchecked. Cleared when the
  // dialog closes so a reopened dialog starts from defaults again.
  const [worktreeCheckOverrides, setWorktreeCheckOverrides] = useState<
    ReadonlyMap<string, boolean>
  >(() => new Map());
  const deleteMutation = useEpicBatchDelete();
  // The account the delete would be sent as, read from the client
  // `useEpicBatchDelete` sends through.
  const readDeleteRequestUserId = useEpicDeleteRequestUserId();
  const readDeleteDestination = useEpicDeleteDestination();
  // The account a selection was started under, read at the click that starts
  // it (`bindSelectionAccountIfStarting`). A delete of the selection is bound
  // to it, not to whoever is signed in when the dialog opens: a selection made
  // as one account and confirmed as another is refused at send
  // (`admitEpicDeleteRequest`). Stale once the selection empties, and unread
  // then: only a delete of selected ids takes it. `null` is "not bound yet";
  // a selection started with no account signed in is bound to
  // `{ userId: null }`, which no request matches, so signing in before the
  // dialog opens cannot hand that selection to the new account.
  const selectionAccountRef = useRef<{
    readonly userId: string | null;
    readonly peerId: string | null;
    readonly listPeerId: string | null;
  } | null>(null);
  const selectedRowsRef = useRef(new Map<string, HistoryRowEvidence>());
  // Whether Select all had a part in the selection, which can then hold tasks
  // the person never looked at.
  const usedSelectAllRef = useRef(false);
  const matchesHistoryScope = useCallback(
    (scope: HistoryActionScope): boolean => {
      const currentPeerId = servingPeerHostIdOf(
        useSelectionAuthorityStore.getState().servingPeer,
      );
      const currentListPeerId =
        readPagePeerId === undefined ? hostId : readPagePeerId();
      return historyActionScopeMatches(scope, {
        userId: readDeleteRequestUserId(),
        peerId: currentPeerId,
        listPeerId: currentListPeerId,
      });
    },
    [hostId, readDeleteRequestUserId, readPagePeerId],
  );

  const {
    itemsByEpicId,
    request: deleteRequest,
    pendingRows,
    worktreeDeleteIds,
    worktreeHostId,
  } = useHistoryDeleteConfirmation(items, pendingDelete, {
    hostId,
    deletePeerId,
    poolConfigured,
  });
  const {
    candidates: worktreeCandidates,
    isFetching: worktreeCandidatesFetching,
  } = useTaskDeleteWorktreeCandidates(worktreeDeleteIds, worktreeHostId);
  const defaultCheckedByPath = useMemo(
    () =>
      new Map(
        worktreeCandidates.map((candidate) => [
          candidate.worktreePath,
          candidate.provenRemovable,
        ]),
      ),
    [worktreeCandidates],
  );
  const isWorktreePathChecked = useCallback(
    (worktreePath: string): boolean => {
      const override = worktreeCheckOverrides.get(worktreePath);
      if (override !== undefined) return override;
      return defaultCheckedByPath.get(worktreePath) ?? false;
    },
    [defaultCheckedByPath, worktreeCheckOverrides],
  );
  const checkWorktreePaths = useCallback(
    (worktreePaths: ReadonlyArray<string>, checked: boolean) => {
      setWorktreeCheckOverrides((prev) => {
        const next = new Map(prev);
        for (const worktreePath of worktreePaths)
          next.set(worktreePath, checked);
        return next;
      });
    },
    [],
  );
  const closeDeleteDialog = useCallback(() => {
    setPendingDelete(null);
    setWorktreeCheckOverrides(new Map());
  }, []);

  // Deletion of a cloud-backed row is a capability spend on the account, and
  // History renders under `unverified` where no verdict is held. Read once for
  // the whole panel and hand it to `canDeleteHistoryItem` at each of the three
  // admission points below - selection, the row control, and the confirmation.
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );

  // A sweep target is a SET: one id from a row action, the whole selection
  // from the bulk action. The set is load-bearing - a worktree shared between
  // two SELECTED tasks is no longer "shared" and becomes an ordinary
  // candidate.
  const [sweepEpicIds, setSweepEpicIds] =
    useState<ReadonlyArray<string> | null>(null);
  const previousScope = useRef({
    hostId,
    currentUserId,
    deletePeerId,
    filterUnsupported,
  });
  useEffect(() => {
    if (
      previousScope.current.hostId === hostId &&
      previousScope.current.currentUserId === currentUserId &&
      previousScope.current.deletePeerId === deletePeerId &&
      previousScope.current.filterUnsupported === filterUnsupported
    )
      return;
    previousScope.current = {
      hostId,
      currentUserId,
      deletePeerId,
      filterUnsupported,
    };
    abortSelectAll();
    setSelectAllWalk("idle");
    setSelectedIds(new Set());
    setSelectionMode(false);
    closeDeleteDialog();
    setSweepEpicIds(null);
  }, [
    abortSelectAll,
    closeDeleteDialog,
    currentUserId,
    deletePeerId,
    filterUnsupported,
    hostId,
  ]);
  // A filter or a search keeps the selection and takes out what it hides. Only
  // the finished list can tell: until its last page is in, a selected task that
  // is not listed is remembered, and neither counted nor deleted.
  const [narrowing, setNarrowing] = useState({
    key: matchingSetKey,
    done: true,
  });
  const listFinished = ![
    isCountPending,
    rowsHidden,
    hasUnloadedItems,
    // The cloud or the computer did not answer for all of its tasks. Those a
    // filter cannot be checked against are not awaited: it always hides them.
    completeness?.cloudPage === "unavailable",
    completeness?.localRows === "truncated",
  ].some(Boolean);
  if (narrowing.key !== matchingSetKey) {
    setNarrowing({ key: matchingSetKey, done: false });
  } else if (!narrowing.done && listFinished) {
    setNarrowing({ key: matchingSetKey, done: true });
    const listed = new Set(items.map((item) => item.epicId));
    setSelectedIds(new Set([...selectedIds].filter((id) => listed.has(id))));
  }
  // The tasks of a delete or sweep asked for while the rows were still a guess
  // from the last request. It closes if the rows that arrive leave one out.
  const [guessedTargetIds, setGuessedTargetIds] =
    useState<ReadonlyArray<string> | null>(null);
  if (guessedTargetIds !== null && !isCountPending) {
    setGuessedTargetIds(null);
    const shown = new Set(shownItems.map((item) => item.epicId));
    if (!guessedTargetIds.every((id) => shown.has(id))) {
      closeDeleteDialog();
      setSweepEpicIds(null);
    }
  }
  const previousMatchingSetKey = useRef(matchingSetKey);
  useEffect(() => {
    if (previousMatchingSetKey.current === matchingSetKey) return;
    previousMatchingSetKey.current = matchingSetKey;
    abortSelectAll();
    setSelectAllWalk("idle");
    closeDeleteDialog();
    setSweepEpicIds(null);
  }, [abortSelectAll, closeDeleteDialog, matchingSetKey]);
  const sweepHostClient = useHostClientForHostId(null);
  const openSweep = useCallback(
    (ids: ReadonlyArray<string>) => {
      setGuessedTargetIds(isCountPending ? ids : null);
      setSweepEpicIds(ids);
    },
    [isCountPending],
  );
  const requestSweep = useCallback(
    (epicId: string) => {
      if (selectionEnabled) openSweep([epicId]);
    },
    [openSweep, selectionEnabled],
  );
  const sweepTaskTitle = useMemo(() => {
    if (sweepEpicIds === null || sweepEpicIds.length !== 1) return null;
    const item = items.find(
      (candidate) => candidate.epicId === sweepEpicIds[0],
    );
    return item === undefined ? null : historyItemDisplayTitle(item);
  }, [items, sweepEpicIds]);
  // The history query's own index read, observed for its settledness: an
  // empty list is "owns nothing" only from a completed listing - not one in
  // flight, failed, or never started (a disabled read). Through the optional client: History can mount with no
  // host runtime above it, and the history query's own read tolerates that.
  const surfaceWorktreeIndex = useWorktreeHostIndexForClient(
    useOptionalHostClient(),
    true,
  );
  const surfaceWorktreesUnsettled =
    !surfaceWorktreeIndex.isSuccess ||
    surfaceWorktreeIndex.isFetching ||
    surfaceWorktreeIndex.error !== null;
  // Asked of the whole sweep target: one other machine has to account for
  // every selected Task's agents, and a Task whose hosts are unknown makes the
  // answer unknown.
  const sweepPreferredHostId = useMemo(() => {
    if (sweepEpicIds === null || surfaceWorktreesUnsettled) return null;
    const hostIds = new Set<string>();
    for (const epicId of sweepEpicIds) {
      const chatHostIds =
        items.find((candidate) => candidate.epicId === epicId)?.chatHostIds ??
        null;
      if (chatHostIds === null) return null;
      for (const chatHostId of chatHostIds) hostIds.add(chatHostId);
    }
    // Counted from the listing itself rather than the history map, which
    // covers only the base page and misses optimistic activity rows.
    return sweepOpeningHostId({
      hostIds,
      surfaceHostId: hostId,
      surfaceWorktreeCount: countTaskWorktrees(
        surfaceWorktreeIndex.worktrees,
        new Set(sweepEpicIds),
      ),
    });
  }, [
    hostId,
    items,
    surfaceWorktreeIndex.worktrees,
    surfaceWorktreesUnsettled,
    sweepEpicIds,
  ]);
  // A Task whose deletion is still in flight is not deletable AGAIN: the
  // dialog closes at kickoff, so its row renders with its controls back while
  // the host is still working, and nothing on the wire deduplicates a second
  // `epic.batchDelete` for the same id. Excluded here so the row action, the
  // bulk selection and the confirm re-filter all refuse it from one set.
  const pendingDeleteEpicIds = usePendingDeleteEpicIds();
  // A moving task's row refuses delete (`useHistoryRowDeleteGate`), so the
  // bulk selection and the confirm re-filter refuse it from the same set.
  const movingTasks = useTaskMoveDialogStore((state) => state.frozenTasks);
  const queryClient = useQueryClient();
  const selectableItemIds = useMemo(
    () =>
      shownItems
        .filter(
          (item) =>
            canDeleteHistoryItem(item, cloudAuthorized) &&
            !pendingDeleteEpicIds.has(item.epicId) &&
            !movingTasks.has(item.epicId),
        )
        .map((item) => item.epicId),
    [cloudAuthorized, movingTasks, pendingDeleteEpicIds, shownItems],
  );
  const selectableIdSet = useMemo(
    () => new Set(selectableItemIds),
    [selectableItemIds],
  );
  // The rows on screen when the walk lands, read then rather than from the
  // render that started it. They include the active-Task backfill the
  // durable pages may not list yet, which the walk itself never reads.
  const visibleItemsRef = useRef(items);
  useEffect(() => {
    visibleItemsRef.current = items;
  });
  const selectAllMutation = useMutation({
    mutationFn: (controller: AbortController) =>
      fetchAllItems(controller.signal),
    onSuccess: (loadedItems, controller) => {
      if (controller.signal.aborted) return;
      if (loadedItems === null) {
        setSelectAllWalk("incomplete");
        return;
      }
      setSelectAllWalk("idle");
      const currentPendingDeleteEpicIds = readPendingDeleteEpicIds(queryClient);
      const { frozenTasks } = useTaskMoveDialogStore.getState();
      const eligible = [...loadedItems, ...visibleItemsRef.current].filter(
        (item) =>
          canDeleteHistoryItem(item, cloudAuthorized) &&
          !currentPendingDeleteEpicIds.has(item.epicId) &&
          !frozenTasks.has(item.epicId),
      );
      if (poolConfigured) {
        for (const item of eligible)
          selectedRowsRef.current.set(item.epicId, historyRowEvidence(item));
      }
      setSelectedIds(new Set(eligible.map((item) => item.epicId)));
    },
    onSettled: (_data, _error, controller) => {
      clearSelectAllController(selectAllController, controller);
    },
  });
  const selectAllPending = selectAllWalk === "running";
  const selectAll = selectAllMutation.mutate;
  // The walk selects each page as it lands, so the count moves with it and
  // stopping keeps what is already there.
  useEffect(() => {
    if (!selectAllPending || selectAllController.current === null) return;
    if (poolConfigured) {
      for (const item of items) {
        if (selectableIdSet.has(item.epicId))
          selectedRowsRef.current.set(item.epicId, historyRowEvidence(item));
      }
    }
    setSelectedIds((prev) =>
      selectableItemIds.every((id) => prev.has(id))
        ? prev
        : new Set([...prev, ...selectableItemIds]),
    );
  }, [
    items,
    poolConfigured,
    selectAllPending,
    selectableIdSet,
    selectableItemIds,
  ]);

  // Binds a selection that is starting now to the account signed in now: at
  // the click, before anything the selection awaits. Select all's page walk
  // can take long enough for the account to change under it, and the
  // selection it lands was still chosen by whoever pressed Select all.
  const bindSelectionAccountIfStarting = useCallback(() => {
    if (selectedIds.size === 0) {
      selectionAccountRef.current = {
        userId: readDeleteRequestUserId(),
        peerId: deletePeerId,
        listPeerId: hostId,
      };
      selectedRowsRef.current.clear();
      usedSelectAllRef.current = false;
      setSelectAllWalk("idle");
    }
  }, [deletePeerId, hostId, readDeleteRequestUserId, selectedIds]);

  const toggleSelection = useCallback(
    (id: string) => {
      if (!selectionEnabled || !selectableIdSet.has(id)) return;
      abortSelectAll();
      bindSelectionAccountIfStarting();
      if (poolConfigured) {
        const item = items.find((row) => row.epicId === id);
        if (item !== undefined)
          selectedRowsRef.current.set(id, historyRowEvidence(item));
      }
      setSelectedIds((prev) => withMemberToggled(prev, id));
      setSelectionMode(true);
    },
    [
      abortSelectAll,
      bindSelectionAccountIfStarting,
      items,
      poolConfigured,
      selectableIdSet,
      selectionEnabled,
    ],
  );

  const requestDelete = useCallback(
    (ids: ReadonlyArray<string>) => {
      if (!selectionEnabled) return;
      const deletableIds = ids.filter((id) => selectableIdSet.has(id));
      if (deletableIds.length === 0) return;
      // A delete of the selection keeps the selection's account; a row's own
      // delete is chosen now, under the account signed in now.
      const selectionAccount = selectionAccountRef.current;
      const fromSelection =
        selectionAccount !== null &&
        deletableIds.every((id) => selectedIds.has(id));
      const selectedRows = new Map<string, HistoryRowEvidence>();
      if (poolConfigured) {
        const observedRows = fromSelection
          ? selectedRowsRef.current
          : new Map<string, HistoryRowEvidence>(
              items.map((row) => [row.epicId, historyRowEvidence(row)]),
            );
        for (const id of deletableIds) {
          const row = observedRows.get(id);
          if (row !== undefined) selectedRows.set(id, row);
        }
      }
      const deleting = new Set(deletableIds);
      setGuessedTargetIds(isCountPending ? deletableIds : null);
      setPendingDelete({
        ids: deletableIds,
        userId: fromSelection
          ? selectionAccount.userId
          : readDeleteRequestUserId(),
        peerId: fromSelection ? selectionAccount.peerId : deletePeerId,
        listPeerId: fromSelection ? selectionAccount.listPeerId : hostId,
        selectedRows,
        rows: new Map(
          items.flatMap((row) =>
            deleting.has(row.epicId) ? [[row.epicId, row]] : [],
          ),
        ),
        fromSelectAll: fromSelection && usedSelectAllRef.current,
        deletingHostId: readDeleteDestination().hostId,
      });
    },
    [
      deletePeerId,
      hostId,
      isCountPending,
      items,
      poolConfigured,
      readDeleteDestination,
      readDeleteRequestUserId,
      selectableIdSet,
      selectedIds,
      selectionEnabled,
    ],
  );

  // The tasks a delete left behind, asked about again under today's rules: the
  // account that chose them must still be the one signed in, and a task that
  // may not be deleted now is left out.
  const requestRetry = useCallback(
    (retry: HistoryDeleteRetry) => {
      const userId = readDeleteRequestUserId();
      if (userId === null || userId !== retry.userId) return false;
      const authorizedNow = authorizesCloudCapability(
        useAuthStore.getState().status,
      );
      const pendingIds = readPendingDeleteEpicIds(queryClient);
      const { frozenTasks } = useTaskMoveDialogStore.getState();
      const rows = new Map<string, HistoryItem>();
      for (const id of retry.ids) {
        const item =
          visibleItemsRef.current.find((row) => row.epicId === id) ??
          retry.rows.get(id);
        if (item === undefined || !canDeleteHistoryItem(item, authorizedNow))
          continue;
        if (pendingIds.has(id) || frozenTasks.has(id)) continue;
        rows.set(id, item);
      }
      if (rows.size === 0) return false;
      setGuessedTargetIds(null);
      setPendingDelete({
        ids: [...rows.keys()],
        userId,
        peerId: deletePeerId,
        listPeerId: hostId,
        selectedRows: new Map(
          poolConfigured
            ? [...rows].map(([id, item]) => [id, historyRowEvidence(item)])
            : [],
        ),
        rows,
        fromSelectAll: false,
        deletingHostId: readDeleteDestination().hostId,
      });
      return true;
    },
    [
      deletePeerId,
      hostId,
      poolConfigured,
      queryClient,
      readDeleteDestination,
      readDeleteRequestUserId,
    ],
  );
  const onScreen = usePaneFocused();
  useEffect(() => {
    if (!selectionEnabled || !onScreen || hostId === null) return;
    return takeHistoryDeleteRetries(requestRetry);
  }, [hostId, onScreen, requestRetry, selectionEnabled]);

  const visibleSelectedIds = useMemo(() => {
    return Array.from(selectedIds).filter((id) => selectableIdSet.has(id));
  }, [selectableIdSet, selectedIds]);
  // What the rows draw as ticked is what the bar counts and a delete sends.
  const tickedIds = useMemo(
    () => new Set(visibleSelectedIds),
    [visibleSelectedIds],
  );
  const selectedCount = visibleSelectedIds.length;
  // Delete-eligible and sweepable are different questions: a selection can be
  // entirely tasks that own no worktrees, and opening Sweep on those shows a
  // dialog with nothing to sweep. The row control already gates on this
  // (`useHistoryRowSweep`); the bulk button has to ask the same question, of
  // the SELECTION rather than of one task, so a mixed selection still sweeps.
  //
  // "Owns worktrees" is asked of THIS host - the only reliable per-host
  // worktree oracle - so the second clause is what keeps the affordance live
  // for a Task whose agents ran elsewhere. Without it the picker behind this
  // button is unreachable for exactly the multi-host selections it exists for.
  const canSweepSelected = useMemo(
    () =>
      visibleSelectedIds.some((id) => {
        if ((worktreesByEpicId.get(id) ?? EMPTY_WORKTREES).length > 0) {
          return true;
        }
        const item = items.find((candidate) => candidate.epicId === id);
        return namesHostOutsideSurface({
          hostIds: item?.chatHostIds ?? null,
          surfaceHostId: hostId,
        });
      }),
    [hostId, items, visibleSelectedIds, worktreesByEpicId],
  );
  const enterSelectionMode = useCallback(() => {
    if (!selectionEnabled) return;
    setSelectAllWalk("idle");
    setSelectedIds(new Set());
    setSelectionMode(true);
  }, [selectionEnabled]);
  const selectAllUnwinding = selectAllMutation.isPending;
  const selectAllVisible = useCallback(() => {
    if (
      selectAllUnwinding ||
      isFetchingNextPage ||
      isCountPending ||
      cloudPagePending
    )
      return;
    if (selectAllController.current !== null) return;
    // With no rows on screen there is no matching set to walk or select.
    if (rowsHidden) return;
    // Bulk selection requires every retained page to be fetchable.
    // Individual loaded rows remain selectable when paging is blocked.
    if (hasUnloadedItems && !hasNextPage) return;
    bindSelectionAccountIfStarting();
    usedSelectAllRef.current = true;
    if (!hasUnloadedItems) {
      setSelectAllWalk("idle");
      if (poolConfigured) {
        for (const item of items) {
          if (selectableIdSet.has(item.epicId))
            selectedRowsRef.current.set(item.epicId, historyRowEvidence(item));
        }
      }
      setSelectedIds(new Set(selectableItemIds));
      return;
    }
    const controller = new AbortController();
    setSelectAllController(selectAllController, controller);
    setSelectAllWalk("running");
    selectAll(controller);
  }, [
    bindSelectionAccountIfStarting,
    selectAll,
    rowsHidden,
    hasUnloadedItems,
    hasNextPage,
    isFetchingNextPage,
    isCountPending,
    cloudPagePending,
    selectAllUnwinding,
    items,
    poolConfigured,
    selectableIdSet,
    selectableItemIds,
  ]);
  const deselectAllVisible = useCallback(() => {
    // Clear every check but stay in selection mode so "Deselect all" is a pure
    // toggle back to "Select all" rather than exiting the selection chrome.
    setSelectedIds(new Set());
    abortSelectAll();
    setSelectAllWalk("idle");
  }, [abortSelectAll]);
  const cancelSelection = useCallback(() => {
    setSelectedIds(new Set());
    abortSelectAll();
    setSelectionMode(false);
  }, [abortSelectAll]);

  const handleConfirmDelete = () => {
    const scope = pendingDelete;
    if (scope === null) return;
    if (poolConfigured && !matchesHistoryScope(scope)) {
      closeDeleteDialog();
      return;
    }
    // The host-wide census is asynchronous. Confirming before it settles lets
    // the Task deletion start with zero approved worktrees, silently skipping
    // rows that were about to be offered. Hold confirmation until the choices
    // the person is approving are stable. A disabled query (host unavailable)
    // is not fetching, so cleanup remains additive and never blocks Task
    // deletion indefinitely.
    if (worktreeCandidatesFetching) return;
    // The verdict is re-read HERE, from the store, rather than trusted from the
    // render that opened this dialog. A confirmation is an unbounded pause with
    // a human in it, and `unverified` arrives asynchronously - a wake, a failed
    // refresh, an authn outage - so the session that opened the dialog is not
    // necessarily the session that confirms it. Gating only at selection time
    // leaves an already-open dialog dispatching `epic.batchDelete` on a bearer
    // the cloud stopped vouching for a minute ago.
    //
    // Re-FILTERED rather than refused wholesale, because the local-home rows in
    // a mixed selection are still deletable: they reclaim this machine's disk
    // and spend nothing. A pending id whose row is no longer in `items` cannot
    // be proven local-home, so it survives only while authorized - the one arm
    // that has to fail closed, since "unknown row" is exactly what a withdrawn
    // verdict must not be allowed to wave through.
    const authorizedNow = authorizesCloudCapability(
      useAuthStore.getState().status,
    );
    const ids = scope.ids.filter((id) => {
      if (pendingDeleteEpicIds.has(id)) return false;
      // Read now: a move can start after the selection was made.
      if (useTaskMoveDialogStore.getState().frozenTasks.has(id)) return false;
      const item = itemsByEpicId.get(id);
      if (item === undefined) return authorizedNow;
      return canDeleteHistoryItem(item, authorizedNow);
    });
    if (ids.length === 0) {
      closeDeleteDialog();
      return;
    }
    const approvedWorktrees = worktreeCandidates
      .filter((candidate) => isWorktreePathChecked(candidate.worktreePath))
      .map((candidate) => ({
        worktreePath: candidate.worktreePath,
        ownerEpicIds: candidate.ownerEpicIds,
      }));
    deleteMutation.mutate({
      ids: [...ids],
      // Asked when the request is built, from the rows on screen then: a row
      // that was local here can finish promotion to cloud before it is sent.
      // A task asked about again may not be loaded here, and then the row it
      // was chosen from answers.
      isLocalHomedNow: (epicId) =>
        (
          visibleItemsRef.current.find((item) => item.epicId === epicId) ??
          scope.rows.get(epicId)
        )?.isLocalHome === true,
      // Checked against the account the request is sent as, when it is sent.
      // An account change also clears the selection and closes this dialog
      // (the scope reset above), but that reset follows History's own
      // identity, and the send is where the account it would act as is known.
      boundUserId: scope.userId,
      ...(poolConfigured && scope.peerId !== null && scope.listPeerId !== null
        ? {
            history: {
              acceptedPeerId: scope.peerId,
              listPeerId: scope.listPeerId,
              acceptedRows: pendingRows,
            },
          }
        : {}),
      worktreeCleanup:
        approvedWorktrees.length > 0 ? { candidates: approvedWorktrees } : null,
      leftBehind: {
        titleOf: (epicId) => {
          const item = itemsByEpicId.get(epicId) ?? scope.rows.get(epicId);
          return item === undefined ? null : historyItemDisplayTitle(item);
        },
        onTryAgain: (epicIds) =>
          retryHistoryDelete({
            ids: epicIds,
            rows: scope.rows,
            userId: scope.userId,
          }),
      },
    });
    // The mutation cache owns the deletion after kickoff, exactly as the
    // Sweep flow's kickoff does. Do not hold the person in the modal while the
    // host deletes the Task(s) and streams the approved worktree cleanup: the
    // hook's own `onSuccess` / `onError` toast the outcome and prune the rows
    // wherever they are by then. No per-call callbacks either - TanStack
    // drops `mutate(vars, { onSuccess })` callbacks on unmount, and this
    // panel can be left before the host answers.
    // Try again can be confirmed over a selection of other tasks, which stays.
    if (scope.ids.some((id) => selectedIds.has(id))) cancelSelection();
    closeDeleteDialog();
  };

  const pendingConfirmation = useMemo(
    () =>
      deleteRequest === null
        ? null
        : {
            request: deleteRequest,
            worktrees: {
              candidates: worktreeCandidates,
              isChecking: worktreeCandidatesFetching,
              isPathChecked: isWorktreePathChecked,
              onCheckPaths: checkWorktreePaths,
            },
          },
    [
      checkWorktreePaths,
      deleteRequest,
      isWorktreePathChecked,
      worktreeCandidates,
      worktreeCandidatesFetching,
    ],
  );

  const selection: PanelSelectionControls = selectionMode
    ? {
        kind: "active",
        canSelect: canSelectAllHistory({
          selectableCount: selectableItemIds.length,
          hasUnloadedItems,
          hasNextPage,
          rowsHidden,
          isBusy: [
            selectAllUnwinding,
            isFetching,
            isCountPending,
            cloudPagePending,
            isFetchingNextPage,
          ].some(Boolean),
        }),
        selectedCount,
        isSelectAllPending: selectAllPending,
        // Nothing is missing any more once the rest has been scrolled into.
        isSelectAllIncomplete:
          selectAllWalk === "incomplete" && hasUnloadedItems,
        allSelected: isEveryHistoryItemSelected({
          selectableCount: selectableItemIds.length,
          selectedCount,
          hasUnloadedItems,
        }),
        isDeletePending: deleteMutation.isPending,
        canSweepSelected,
        onSelectAll: selectAllVisible,
        onStopSelectAll: abortSelectAll,
        onDeselectAll: deselectAllVisible,
        onCancel: cancelSelection,
        onDeleteSelected: () => {
          requestDelete(visibleSelectedIds);
        },
        onSweepSelected: () => {
          // The whole selection goes in as ONE set so a worktree
          // shared between two selected tasks is judged against the
          // selection, not one task, and stops reading as "shared".
          if (!canSweepSelected) return;
          openSweep(visibleSelectedIds);
        },
      }
    : {
        kind: "idle",
        canSelect: canEnterHistorySelection({
          selectableCount: selectableItemIds.length,
          hasUnloadedItems,
          hasNextPage,
          rowsHidden,
          isFetching,
        }),
        onStart: enterSelectionMode,
      };
  return {
    selectionMode,
    selectedIds: tickedIds,
    selectAllPending,
    controls: selection,
    toggleSelection,
    requestDelete,
    requestSweep,
    abortSelectAll,
    matchesHistoryScope,
    deleteDialog: {
      pending: pendingConfirmation,
      onClose: closeDeleteDialog,
      onConfirm: handleConfirmDelete,
    },
    sweepFlow: {
      epicIds: sweepEpicIds,
      // The Epics list is app chrome: its sweep proves and sweeps the
      // app-wide host's worktrees (the following client - `null` resolves
      // to the effective host's requester, the same seam the landing
      // composer's following state uses). On a fleet with more than one
      // dialable host the flow asks WHICH first and resolves that pick
      // instead; at one host this is byte-for-byte the previous wiring.
      surfaceHostClient: sweepHostClient,
      // The host this panel is ALREADY reading from, so the picker opens
      // marked where Sweep used to go without a second app-wide read. It is
      // the same client family: the list's `hostId` is what the app-wide
      // client currently addresses, which is what `useHostClientForHostId(null)`
      // follows.
      surfaceHostId: hostId,
      preferredHostId: sweepPreferredHostId,
      taskTitle: sweepTaskTitle,
      onOpenChange: (open) => {
        if (!open) setSweepEpicIds(null);
      },
    },
  };
}
