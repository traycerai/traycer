import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useTaskMoveFreeze } from "@/hooks/task-move/use-task-move-progress";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";
import { TASK_MOVING_REASON } from "@/lib/task-move/task-move-progress";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  servingPeerHostIdOf,
  useServingPeerHostId,
} from "@/lib/host/serving-decision";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { historyCoverageIsReduced } from "@/lib/history-composition/compose-history-page";
import {
  historyActionScopeMatches,
  historyRowEvidence,
  historyRowPeerId,
  type HistoryActionScope,
  type HistoryRowEvidence,
} from "@/lib/history-composition/history-row-peer";
import { useWorktreeHostIndexForClient } from "@/hooks/worktree/use-task-worktree-metadata-query";
import { useHostBinding, useOptionalHostClient } from "@/lib/host/runtime";
import { HistoryTaskOrganizationMenu } from "@/components/organization/task-organization-menu";
import {
  memo,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useShallow } from "zustand/react/shallow";
import { Check, Paintbrush, Pencil, Search, Trash2, X } from "lucide-react";
import { ContextMenuItem } from "@/components/ui/context-menu";
import { HistoryOpenMenuItems } from "@/components/epics/history-row-open-menu-items";
import { openHistoryItemInBackground } from "@/components/epics/open-history-item-in-background";
import {
  useHistoryOpenInNewWindowFlow,
  type HistoryNewWindowFlow,
} from "@/components/epics/use-history-open-in-new-window";
import { UnsyncedEpicMoveDialog } from "@/components/layout/dialogs/unsynced-epic-move-dialog";
import { Button } from "@/components/ui/button";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { DeleteTasksDialog } from "@/components/epics/delete-tasks-dialog";
import { SweepWorktreesFlow } from "@/components/epics/sweep-worktrees-flow";
import {
  countTaskWorktrees,
  namesHostOutsideSurface,
  sweepOpeningHostId,
} from "@/components/epics/sweep-host-model";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  readPendingDeleteEpicIds,
  useEpicBatchDelete,
  useEpicDeleteRequestUserId,
  useIsEpicDeleteInFlight,
  usePendingDeleteEpicIds,
} from "@/hooks/epic/use-epic-batch-delete-mutation";
import { historyRowDeletingLinkProps } from "@/components/epics/history-row-deleting-attributes";
import { DELETE_IN_FLIGHT_TOOLTIP } from "@/components/epics/history-row-deleting-indicator";
import { useTaskDeleteWorktreeCandidates } from "@/hooks/epic/use-task-delete-worktree-candidates-query";
import { resolveHistoryTitleRequester } from "@/lib/epic-title-requester";
import {
  HistoryTitleRenameContext,
  useHistoryTitleRename,
} from "@/components/epics/history-title-rename";
import {
  useEpicSetPinned,
  usePendingSetPinnedEpicIds,
} from "@/hooks/epic/use-epic-set-pinned-mutation";
import { withMemberToggled } from "@/lib/immutable-set";
import { cn } from "@/lib/utils";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { ClearFiltersButton } from "@/components/home/toolbar/clear-filters-button";
import type {
  HistoryItem,
  HistorySortOption,
  HistoryWorkspaceRef,
} from "@/components/home/data/home-page.data";
import type { ListTasksCompleteness } from "@traycer/protocol/host/epic/unary-schemas";
import {
  canDeleteHistoryItem,
  canEditHistoryItemTitle,
  historyRowTimeLabel,
} from "@/components/home/data/home-page.data";
import {
  EpicsListChatHostFilterUnsupported,
  EpicsListError,
  EpicsListFilterUnsupported,
  EpicsListHostRequiresCloudToList,
  EpicsListLoading,
  EpicsListNoRows,
  EpicsListReducedCoverage,
  EpicsListShowMore,
} from "@/components/epics/epics-list-shared";
import type { UnsupportedHistoryFilterReason } from "@/lib/cloud-epic-tasks-query/environment-filter-admission";
import { HistoryTaskRow } from "@/components/epics/history-task-row";
import { historyItemDisplayTitle } from "@/components/epics/history-item-title";
import { MobileHistoryList } from "@/components/epics/mobile/mobile-history-list";
import { useHistoryOpenItem } from "@/components/epics/use-history-open-item";
import { useOptimisticActivityHistoryItems } from "@/hooks/home/use-optimistic-activity-history-items";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import type { HistoryMessageHitsInputs } from "@/components/epics/history-message-hits";
import {
  HistoryScopedResults,
  type HistoryCount,
} from "@/components/epics/history-scope-bar";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import {
  HistoryTaskControls,
  type HistoryTaskControlsProps,
} from "@/components/epics/history-task-controls";
import type { HistoryScope } from "@/lib/history-scope";
import { useHistoryListKeyboardNav } from "@/components/epics/use-history-list-keyboard-nav";
import { onMiddleClick } from "@/lib/dom/on-middle-click";
import { NotificationIndicatorsProvider } from "@/components/notifications/notification-indicators-provider";
import {
  useHistoryQuery,
  type HistoryFacets,
  type HistoryFetchResult,
} from "@/hooks/home/use-history-query";
import { useNotificationIndicators } from "@/hooks/notifications/use-notification-indicators-query";
import {
  useAmbientHistorySearchState,
  useRouteHistorySearchState,
  type HistorySearchController,
} from "@/hooks/home/use-history-search-state";
import { epicDisplayTitle } from "@/lib/display-title";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  NO_HISTORY_FILTERS,
  DEFAULT_HISTORY_SEARCH,
  hasActiveHistoryFilters,
  normalizeTrimmedSortedStrings,
  patchHistorySearch,
  type HistorySearchPatch,
  type HistorySearchState,
} from "@/lib/history-search";
import type { WorktreeHostEntryV12 } from "@traycer/protocol/host/worktree-schemas";
import {
  HistoryNoMatchClearContext,
  HistorySearchQueryContext,
  type HistoryNoMatchClear,
} from "@/components/epics/history-search-query-context";

const EMPTY_REPOS: ReadonlyArray<string> = [];
const EMPTY_WORKSPACES: ReadonlyArray<HistoryWorkspaceRef> = [];
const EMPTY_ITEMS: ReadonlyArray<HistoryItem> = [];
const EMPTY_WORKTREES: readonly WorktreeHostEntryV12[] = [];
const EMPTY_WORKTREES_BY_EPIC: ReadonlyMap<
  string,
  readonly WorktreeHostEntryV12[]
> = new Map();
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

const NO_DELETE_PERMISSION_TOOLTIP =
  "You don't have permission to delete this task.";
const PRESERVED_ORPHAN_DELETE_TOOLTIP =
  "This task was already deleted. Only its unsynced edits remain, so there is nothing left to delete.";
// States the CONDITION rather than predicting a reconnect, for the same reason
// the pin tooltip does: the session may be unverified because authn refused the
// credential, which no amount of waiting fixes - only signing in again does.
// "Once it is" covers both the transient recovery and the re-sign-in without
// promising either.
const UNVERIFIED_SESSION_DELETE_TOOLTIP =
  "Your sign-in couldn't be confirmed. Deleting this task will work again once it is.";

export type EpicsListPanelVariant = "page" | "picker";

interface EpicsListPanelProps {
  readonly scope: HistoryScope;
  readonly onScopeChange: (scope: HistoryScope) => void;
  readonly variant: EpicsListPanelVariant;
  readonly className: string | undefined;
  /**
   * Called immediately before normal row navigation. The system-tab modal
   * uses this to close its overlay in the same interaction.
   */
  readonly onSelectEpic: ((epicId: string) => void) | null;
  /**
   * Replaces the row's normal navigation when this panel is used in a
   * destination picker. The complete item is provided so callers can preserve
   * the distinct Epic and legacy Phase activation paths.
   */
  readonly onOpenItem: ((item: HistoryItem) => void) | null;
  readonly routeSearch: HistorySearchState | null;
  readonly historyNowMs: number | null;
  /**
   * Focus the search input once on mount. Set by the history modal so
   * opening it drops the caret straight into search; left off for the
   * `/epics` route where a full-page focus
   * grab would be unwelcome.
   */
  readonly autoFocusSearch: boolean;
}

interface RouteEpicsListPanelProps {
  readonly scope: HistoryScope;
  readonly onScopeChange: (scope: HistoryScope) => void;
  readonly variant: EpicsListPanelVariant;
  readonly className: string | undefined;
  readonly onSelectEpic: ((epicId: string) => void) | null;
  readonly onOpenItem: ((item: HistoryItem) => void) | null;
  readonly routeSearch: HistorySearchState;
  readonly historyNowMs: number | null;
  readonly autoFocusSearch: boolean;
}

interface AmbientEpicsListPanelProps {
  readonly scope: HistoryScope;
  readonly onScopeChange: (scope: HistoryScope) => void;
  readonly variant: EpicsListPanelVariant;
  readonly className: string | undefined;
  readonly onSelectEpic: ((epicId: string) => void) | null;
  readonly onOpenItem: ((item: HistoryItem) => void) | null;
  readonly historyNowMs: number | null;
  readonly autoFocusSearch: boolean;
}

interface EpicsListPanelBodyProps {
  readonly scope: HistoryScope;
  readonly onScopeChange: (scope: HistoryScope) => void;
  readonly variant: EpicsListPanelVariant;
  readonly className: string | undefined;
  readonly onSelectEpic: ((epicId: string) => void) | null;
  readonly onOpenItem: ((item: HistoryItem) => void) | null;
  readonly historyNowMs: number | null;
  readonly historySearch: HistorySearchController;
  readonly autoFocusSearch: boolean;
}

/** History and destination-picker task list. */
export function EpicsListPanel(props: EpicsListPanelProps): ReactNode {
  if (props.routeSearch === null) {
    return (
      <AmbientEpicsListPanel
        variant={props.variant}
        scope={props.scope}
        onScopeChange={props.onScopeChange}
        className={props.className}
        onSelectEpic={props.onSelectEpic}
        onOpenItem={props.onOpenItem}
        historyNowMs={props.historyNowMs}
        autoFocusSearch={props.autoFocusSearch}
      />
    );
  }
  return (
    <RouteEpicsListPanel
      variant={props.variant}
      scope={props.scope}
      onScopeChange={props.onScopeChange}
      className={props.className}
      onSelectEpic={props.onSelectEpic}
      onOpenItem={props.onOpenItem}
      routeSearch={props.routeSearch}
      historyNowMs={props.historyNowMs}
      autoFocusSearch={props.autoFocusSearch}
    />
  );
}

export function PickerEpicsListPanel(
  props: Omit<
    AmbientEpicsListPanelProps,
    "variant" | "scope" | "onScopeChange"
  >,
): ReactNode {
  const [search, setSearch] = useState(DEFAULT_HISTORY_SEARCH);
  const update = useCallback((patch: HistorySearchPatch) => {
    setSearch((previous) => patchHistorySearch(previous, patch));
  }, []);
  const historySearch: HistorySearchController = { search, update };
  return (
    <EpicsListPanelBody
      {...props}
      variant="picker"
      scope="tasks"
      onScopeChange={() => {}}
      historySearch={historySearch}
    />
  );
}

function RouteEpicsListPanel(props: RouteEpicsListPanelProps): ReactNode {
  const historySearch = useRouteHistorySearchState(props.routeSearch);
  return (
    <EpicsListPanelBody
      variant={props.variant}
      scope={props.scope}
      onScopeChange={props.onScopeChange}
      className={props.className}
      onSelectEpic={props.onSelectEpic}
      onOpenItem={props.onOpenItem}
      historyNowMs={props.historyNowMs}
      historySearch={historySearch}
      autoFocusSearch={props.autoFocusSearch}
    />
  );
}

function AmbientEpicsListPanel(props: AmbientEpicsListPanelProps): ReactNode {
  const historySearch = useAmbientHistorySearchState();
  return (
    <EpicsListPanelBody
      variant={props.variant}
      scope={props.scope}
      onScopeChange={props.onScopeChange}
      className={props.className}
      onSelectEpic={props.onSelectEpic}
      onOpenItem={props.onOpenItem}
      historyNowMs={props.historyNowMs}
      historySearch={historySearch}
      autoFocusSearch={props.autoFocusSearch}
    />
  );
}

interface HistoryPanelView {
  readonly items: ReadonlyArray<HistoryItem>;
  readonly worktreesByEpicId: ReadonlyMap<
    string,
    readonly WorktreeHostEntryV12[]
  >;
  readonly availableRepos: ReadonlyArray<string>;
  readonly availableWorkspaces: ReadonlyArray<HistoryWorkspaceRef>;
  readonly facets: HistoryFacets | undefined;
  readonly completeness: ListTasksCompleteness | null;
  readonly chatHostFilterUnsupported: boolean;
  readonly filterUnsupported: UnsupportedHistoryFilterReason | null;
}

/** The panel's read of a possibly-absent fetch result, with the no-settled-page
 * defaults stated once. */
function historyPanelView(
  data: HistoryFetchResult | undefined,
): HistoryPanelView {
  if (data === undefined) {
    return {
      items: EMPTY_ITEMS,
      worktreesByEpicId: EMPTY_WORKTREES_BY_EPIC,
      availableRepos: EMPTY_REPOS,
      availableWorkspaces: EMPTY_WORKSPACES,
      facets: undefined,
      completeness: null,
      chatHostFilterUnsupported: false,
      filterUnsupported: null,
    };
  }
  return {
    items: data.items,
    worktreesByEpicId: data.worktreesByEpicId,
    availableRepos: data.availableRepos,
    availableWorkspaces: data.availableWorkspaces,
    facets: data.facets,
    // `?? null` rather than a straight read: `completeness` is declared
    // non-optional but arrives absent from partial fixtures, and the body
    // below dereferences it. The previous `data?.completeness ?? null` carried
    // that same coercion, so dropping it turned an omitted field into a render
    // crash.
    completeness: data.completeness ?? null,
    chatHostFilterUnsupported: data.chatHostFilterUnsupported,
    filterUnsupported: data.filterUnsupported,
  };
}

type PendingHistoryDelete = HistoryActionScope & {
  readonly ids: ReadonlyArray<string>;
  readonly selectedRows: ReadonlyMap<string, HistoryRowEvidence>;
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
  const worktreeDeleteIds = useMemo(() => {
    if (pendingDelete === null) return null;
    if (!poolConfigured) return pendingDelete.ids;
    const { ids: pendingIds, listPeerId, peerId } = pendingDelete;
    if (peerId === null || peerId === POOL_HOST_ID) return null;
    if (deletePeerId !== peerId || hostId !== listPeerId) return null;
    const ids = pendingIds.filter(
      (id) =>
        historyRowPeerId(listPeerId, peerId, pendingRows.get(id), false) ===
        peerId,
    );
    return ids.length === 0 ? null : ids;
  }, [deletePeerId, hostId, pendingDelete, pendingRows, poolConfigured]);
  return {
    itemsByEpicId,
    pendingDeleteIds: pendingDelete?.ids ?? null,
    pendingRows,
    worktreeDeleteIds,
    worktreeHostId: poolConfigured ? (pendingDelete?.peerId ?? null) : null,
  };
}

/**
 * "Clear": the query with the filters. The sort stays, as its own menu shows
 * it; the filter menu's own Clear filters keeps the query too. Not for a query
 * alone, which its field clears, nor beside the same thing under "No tasks
 * match". The phone's puts the sort back as well, and is offered for that.
 */
function historyClear(input: {
  readonly search: HistorySearchState;
  readonly noMatchClears: HistoryNoMatchClear;
  readonly phone: boolean;
}): { readonly active: boolean; readonly patch: HistorySearchPatch } {
  const { search, noMatchClears, phone } = input;
  if (phone) {
    return {
      active: offersPhoneClear(search, noMatchClears),
      patch: DEFAULT_HISTORY_SEARCH,
    };
  }
  return {
    active: noMatchClears !== "filters" && hasActiveHistoryTaskFilters(search),
    patch: { ...NO_HISTORY_FILTERS, query: "" },
  };
}

function offersPhoneClear(
  search: HistorySearchState,
  noMatchClears: HistoryNoMatchClear,
): boolean {
  if (!hasActiveHistoryFilters(search)) return false;
  return (
    search.sortExplicit ||
    hasActiveHistoryFilters({
      ...search,
      ...(noMatchClears === "filters" ? NO_HISTORY_FILTERS : {}),
      query: "",
    })
  );
}

function EpicsListPanelBody(props: EpicsListPanelBodyProps): ReactNode {
  const { variant, onSelectEpic, onOpenItem, historySearch } = props;
  // Destructure the stable `update` function (the hook returns a fresh
  // wrapper object each render, so closing over `historySearch.update` would
  // give the compiler an unstable dependency and re-create every handler each
  // render -> the whole chrome re-renders on each list update). Holding the
  // stable function directly lets the compiler memoize the handlers, so
  // PanelChromeBar / PanelSearchInput / EpicsSortMenu bail unless their own
  // data actually changes.
  const { search, update: updateSearch } = historySearch;
  const phone = useIsMobileViewport();
  const openInNewWindowFlow = useHistoryOpenInNewWindowFlow();
  const openEpicIds = useEpicCanvasStore(
    useShallow((state) =>
      state.openTabOrder.flatMap((tabId) => {
        const tab = state.tabsById[tabId];
        return tab === undefined ? [] : [tab.epicId];
      }),
    ),
  );
  const openEpicIdSet = useMemo(() => new Set(openEpicIds), [openEpicIds]);

  const {
    data,
    isPending,
    isFetching,
    error,
    hostId,
    readPagePeerId,
    sort,
    createdSortAvailable,
    refetch,
    refetchTasks,
    fetchNextPage,
    fetchAllItems,
    hasNextPage,
    hasUnloadedItems,
    isFetchingNextPage,
    cloudPagePending,
    isCountPending,
    currentUserId,
    localContextMatchKey,
    activityRefreshScope,
  } = useHistoryQuery({
    search,
    nowMs: props.historyNowMs,
  });

  const poolConfigured = readProcessHostRpcTierPlan().pool !== null;
  const servingPeerId = useServingPeerHostId();
  const deletePeerId = poolConfigured ? servingPeerId : null;

  // Read at gesture time so pull-to-refresh can install its listeners once,
  // rather than re-attaching a non-passive touch handler whenever the query
  // hands back a fresh `refetch`.
  const refetchRef = useRef(refetch);
  const selectAllController = useRef<AbortController | null>(null);
  const abortSelectAll = useCallback(() => {
    abortSelectAllController(selectAllController);
  }, []);
  useEffect(() => {
    refetchRef.current = refetch;
  });
  const refreshHistory = useCallback(() => {
    abortSelectAll();
    return refetchRef.current();
  }, [abortSelectAll]);

  // One read of the fetch result rather than six independent `data?.x ?? d`
  // sites: the empty-state defaults belong together (they all describe "no
  // settled page yet"), and spreading them through the body made the panel
  // body's branch count grow with every field the query gained.
  const view = historyPanelView(data);
  const pageItems = view.items;
  // Judged on the sort the rows are in: a saved Newest created that this host
  // serves as Most recent narrows nothing.
  const hasActiveFilters = hasActiveHistoryFilters({ ...search, sort });
  const [noMatchClears, setNoMatchClears] = useState<HistoryNoMatchClear>(null);
  // The same bounded activity projection drives this panel and the drawer.
  // Its active edge covers the short gap before the cloud record stamp lands.
  const items = useOptimisticActivityHistoryItems({
    items: pageItems,
    userId: currentUserId,
    hostId,
    enabled: variant !== "picker" && !hasActiveFilters && sort === "recent",
    refreshEnabled: sort === "recent",
    refreshScope: activityRefreshScope,
    refetch: refetchTasks,
  });
  const worktreesByEpicId = view.worktreesByEpicId;
  const indicatorEpicIds = useMemo(
    () => items.map((item) => item.epicId),
    [items],
  );
  const notificationIndicators = useNotificationIndicators({
    // Epic ids only - see the header tab strip's note: the app-wide active
    // host is the right scope for a shared cloud entity.
    hostId: null,
    epicIds: indicatorEpicIds,
    chatIds: [],
    enabled: indicatorEpicIds.length > 0,
  });
  const chatHostFilterUnsupported = view.chatHostFilterUnsupported;
  const filterUnsupported = view.filterUnsupported;
  const rowsWithheld = chatHostFilterUnsupported || filterUnsupported !== null;
  // `=== true` rather than a straight read, for the reason `historyPanelView`
  // spells out about `completeness`: this field is declared non-optional but
  // partial fixtures omit it, and an `undefined` must read as "not refused"
  // rather than being coerced into the branch that suppresses every row.
  const hostRequiresCloudToList = data?.hostRequiresCloudToList === true;
  const availableRepos = view.availableRepos;
  const availableWorkspaces = view.availableWorkspaces;
  const facets = view.facets;

  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [selectionMode, setSelectionMode] = useState(false);
  // Keyed on the matching SET, not the whole search: a sort change reorders
  // the same Tasks, so it must not cancel a select-all or drop the selection.
  const matchingSetKey = historyMatchingSetKey(search);
  useEffect(
    () => abortSelectAll,
    [
      abortSelectAll,
      matchingSetKey,
      hostId,
      currentUserId,
      localContextMatchKey,
      filterUnsupported,
    ],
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
    if (isFetching && !resorted) abortSelectAll();
  }, [abortSelectAll, isFetching, sort]);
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
  const historyBinding = useHostBinding();
  const historyRenameRoute = useMemo(
    () => ({
      scope: {
        userId: currentUserId,
        peerId: servingPeerId,
        listPeerId: hostId,
      },
      resolveRequester: (scope: HistoryActionScope, item: HistoryItem) => {
        if (!matchesHistoryScope(scope)) return null;
        return resolveHistoryTitleRequester(
          historyBinding,
          scope,
          historyRowEvidence(item),
        );
      },
    }),
    [currentUserId, historyBinding, hostId, matchesHistoryScope, servingPeerId],
  );
  const setPinnedMutation = useEpicSetPinned();
  const setPinned = setPinnedMutation.mutate;
  const pendingSetPinnedEpicIds = usePendingSetPinnedEpicIds();
  const handleSetPinned = useCallback(
    (epicId: string, pinned: boolean) => {
      const item = items.find((row) => row.epicId === epicId);
      if (
        poolConfigured &&
        (item === undefined ||
          !matchesHistoryScope({
            userId: currentUserId,
            peerId: servingPeerId,
            listPeerId: hostId,
          }))
      )
        return;
      const row = item === undefined ? undefined : historyRowEvidence(item);
      const rowPeerId = historyRowPeerId(hostId, servingPeerId, row, false);
      if (poolConfigured && rowPeerId === null) return;
      setPinned({
        epicId,
        pinned,
        isLocalHome: row?.home === "local",
        hostId: poolConfigured ? rowPeerId : null,
      });
    },
    [
      currentUserId,
      hostId,
      items,
      matchesHistoryScope,
      poolConfigured,
      servingPeerId,
      setPinned,
    ],
  );

  const {
    itemsByEpicId,
    pendingDeleteIds,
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
  const toggleWorktreePathChecked = useCallback(
    (worktreePath: string, checked: boolean) => {
      setWorktreeCheckOverrides((prev) => {
        const next = new Map(prev);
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

  // `variant="picker"` embeds this panel as a read-only destination browser
  // (the split chooser's History section) - it must never expose the
  // select/delete/sweep flow, so every entry point into it is gated here
  // rather than in the chrome that merely renders it.
  const selectionEnabled = variant !== "picker";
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
    matchingSetKey,
    hostId,
    currentUserId,
    deletePeerId,
    filterUnsupported,
  });
  useEffect(() => {
    if (
      previousScope.current.matchingSetKey === matchingSetKey &&
      previousScope.current.hostId === hostId &&
      previousScope.current.currentUserId === currentUserId &&
      previousScope.current.deletePeerId === deletePeerId &&
      previousScope.current.filterUnsupported === filterUnsupported
    )
      return;
    previousScope.current = {
      matchingSetKey,
      hostId,
      currentUserId,
      deletePeerId,
      filterUnsupported,
    };
    abortSelectAll();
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
    matchingSetKey,
  ]);
  const sweepHostClient = useHostClientForHostId(null);
  const requestSweep = useCallback(
    (epicId: string) => {
      if (!selectionEnabled) return;
      setSweepEpicIds([epicId]);
    },
    [selectionEnabled],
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
      items
        .filter(
          (item) =>
            canDeleteHistoryItem(item, cloudAuthorized) &&
            !pendingDeleteEpicIds.has(item.epicId) &&
            !movingTasks.has(item.epicId),
        )
        .map((item) => item.epicId),
    [cloudAuthorized, items, movingTasks, pendingDeleteEpicIds],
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
      if (loadedItems === null || controller.signal.aborted) return;
      const currentPendingDeleteEpicIds = readPendingDeleteEpicIds(queryClient);
      const eligible = [...loadedItems, ...visibleItemsRef.current].filter(
        (item) =>
          canDeleteHistoryItem(item, cloudAuthorized) &&
          !currentPendingDeleteEpicIds.has(item.epicId),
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
  const selectAllPending = selectAllMutation.isPending;
  const selectAll = selectAllMutation.mutate;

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
      setPendingDelete({
        ids: deletableIds,
        userId: fromSelection
          ? selectionAccount.userId
          : readDeleteRequestUserId(),
        peerId: fromSelection ? selectionAccount.peerId : deletePeerId,
        listPeerId: fromSelection ? selectionAccount.listPeerId : hostId,
        selectedRows,
      });
    },
    [
      deletePeerId,
      hostId,
      items,
      poolConfigured,
      readDeleteRequestUserId,
      selectableIdSet,
      selectedIds,
      selectionEnabled,
    ],
  );

  const visibleSelectedIds = useMemo(() => {
    return Array.from(selectedIds).filter((id) => selectableIdSet.has(id));
  }, [selectableIdSet, selectedIds]);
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
    setSelectedIds(new Set());
    setSelectionMode(true);
  }, [selectionEnabled]);
  const selectAllVisible = useCallback(() => {
    if (
      selectAllPending ||
      isFetchingNextPage ||
      isCountPending ||
      cloudPagePending
    )
      return;
    if (selectAllController.current !== null) return;
    // An unsupported filter withholds its rows: there is no matching set on
    // screen to walk or select.
    if (rowsWithheld) return;
    // Bulk selection requires every retained page to be fetchable.
    // Individual loaded rows remain selectable when paging is blocked.
    if (hasUnloadedItems && !hasNextPage) return;
    bindSelectionAccountIfStarting();
    if (!hasUnloadedItems) {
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
    selectAll(controller);
  }, [
    bindSelectionAccountIfStarting,
    selectAll,
    rowsWithheld,
    hasUnloadedItems,
    hasNextPage,
    isFetchingNextPage,
    isCountPending,
    cloudPagePending,
    selectAllPending,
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
      isLocalHomedNow: (epicId) =>
        visibleItemsRef.current.find((item) => item.epicId === epicId)
          ?.isLocalHome === true,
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
    });
    // The mutation cache owns the deletion after kickoff, exactly as the
    // Sweep flow's kickoff does. Do not hold the person in the modal while the
    // host deletes the Task(s) and streams the approved worktree cleanup: the
    // hook's own `onSuccess` / `onError` toast the outcome and prune the rows
    // wherever they are by then. No per-call callbacks either - TanStack
    // drops `mutate(vars, { onSuccess })` callbacks on unmount, and this
    // panel can be left before the host answers.
    setSelectedIds((prev) => {
      let next: Set<string> | null = null;
      for (const id of ids) {
        if (!prev.has(id)) continue;
        if (next === null) next = new Set(prev);
        next.delete(id);
      }
      return next ?? prev;
    });
    setSelectionMode(false);
    closeDeleteDialog();
  };

  const handleRetry = () => {
    void refreshHistory();
  };

  const showPageSearch = variant === "page";
  const showToolbarSearch = variant === "picker";

  // ArrowDown out of the search box walks the results; ArrowUp off the first
  // row lands back in the query. At most one of the two search placements is
  // ever mounted, so a single ref covers whichever one is live.
  const searchInputRef = useRef<HTMLInputElement>(null);
  // The SCROLL CONTAINER, not one `<ul>`: preserved-orphan rows render in a
  // second list above the ordinary results, and arrow traversal has to cover
  // both. See `rowTargets`.
  const rowsScopeRef = useRef<HTMLDivElement>(null);
  const keyboardNav = useHistoryListKeyboardNav(searchInputRef, rowsScopeRef);

  // The message-hit section under the list. `null` withholds it entirely:
  // `picker` is a task picker, where a message is not a destination. Selection
  // derives Tasks scope below; the message controller still answers its badge.
  const messageHits: HistoryMessageHitsInputs | null =
    variant === "picker"
      ? null
      : {
          query: search.query,
          filtersActive: hasActiveHistoryTaskFilters(search),
          taskListSettled: !isPending,
          onRowKeyDown: keyboardNav.onRowKeyDown,
        };

  const pageSearch = showPageSearch ? (
    <PanelSearchInput
      inputRef={searchInputRef}
      value={search.query}
      onChange={(next) => {
        updateSearch({ query: next });
      }}
      onKeyDown={keyboardNav.onSearchKeyDown}
      clearOnEscape={!selectionMode}
      clearable={noMatchClears !== "search"}
      isFetching={isFetching}
      focusOnMount={props.autoFocusSearch}
      scope={selectionMode ? "tasks" : props.scope}
      hostId={hostId}
      placement="page"
      placeholder="Search by title, repo, branch, or PR"
      ariaLabel="Search tasks"
    />
  ) : null;
  const clear = historyClear({
    search: { ...search, sort },
    noMatchClears,
    phone,
  });
  const controls: HistoryTaskControlsProps = {
    filters: {
      active: clear.active,
      onClear: () => {
        updateSearch(clear.patch);
        // The button goes with what it cleared.
        if (!phone) searchInputRef.current?.focus();
      },
    },
    showSelection: selectionEnabled,
    selection: selectionMode
      ? {
          kind: "active",
          canSelect: canSelectAllHistory({
            selectableCount: selectableItemIds.length,
            hasUnloadedItems,
            hasNextPage,
            rowsWithheld,
            isBusy: [
              isFetching,
              isCountPending,
              cloudPagePending,
              isFetchingNextPage,
            ].some(Boolean),
          }),
          selectedCount,
          isSelectAllPending: selectAllPending,
          allVisibleSelected: isEveryHistoryItemSelected({
            selectableCount: selectableItemIds.length,
            selectedCount,
            hasUnloadedItems,
          }),
          isDeletePending: deleteMutation.isPending,
          canSweepSelected,
          onSelectAll: selectAllVisible,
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
            setSweepEpicIds(visibleSelectedIds);
          },
        }
      : {
          kind: "idle",
          canSelect: canEnterHistorySelection({
            selectableCount: selectableItemIds.length,
            hasUnloadedItems,
            hasNextPage,
            rowsWithheld,
            isFetching,
          }),
          onStart: enterSelectionMode,
        },
    sort,
    onSortChange: (next) => {
      updateSearch({ sort: next, sortExplicit: true });
    },
    createdSortAvailable,
    availableRepos: availableRepos,
    availableWorkspaces: availableWorkspaces,
    search: search,
    onSearchChange: updateSearch,
    facets: facets,
    refresh: { isFetching, hostId, onRefetch: refreshHistory },
  };

  return (
    <TooltipProvider>
      <section
        className={cn(
          "flex min-h-0 w-full flex-col",
          variant === "page"
            ? "mx-auto max-w-5xl flex-1 px-4 pt-4 md:px-6 md:pt-6"
            : "mt-8",
          props.className,
        )}
      >
        <HistoryTitleRenameContext.Provider value={historyRenameRoute}>
          <HistorySearchQueryContext value={search.query}>
            <HistoryNoMatchClearContext value={setNoMatchClears}>
              <NotificationIndicatorsProvider
                indicators={notificationIndicators}
              >
                <HistoryListBody
                  sort={sort}
                  isCountPending={isCountPending}
                  isBulkSelectionPending={selectAllPending}
                  scope={selectionMode ? "tasks" : props.scope}
                  onScopeChange={selectionMode ? () => {} : props.onScopeChange}
                  pageSearch={pageSearch}
                  chrome={
                    <PanelChromeBar
                      leading={
                        showToolbarSearch ? (
                          <PanelSearchInput
                            inputRef={searchInputRef}
                            value={search.query}
                            onChange={(next) => {
                              updateSearch({ query: next });
                            }}
                            onKeyDown={keyboardNav.onSearchKeyDown}
                            clearOnEscape={!selectionMode}
                            clearable={noMatchClears !== "search"}
                            isFetching={isFetching}
                            focusOnMount={props.autoFocusSearch}
                            scope="tasks"
                            hostId={hostId}
                            placement="toolbar"
                            placeholder="Search by title, repo, branch, or PR"
                            ariaLabel="Search tasks"
                          />
                        ) : null
                      }
                      controls={controls}
                    />
                  }
                  controls={controls}
                  variant={variant}
                  error={error}
                  isPending={isPending}
                  isFetching={isFetching}
                  hasActiveFilters={hasActiveFilters}
                  query={search.query}
                  onSearchChange={updateSearch}
                  chatHostFilterUnsupported={chatHostFilterUnsupported}
                  filterUnsupported={filterUnsupported}
                  hostRequiresCloudToList={hostRequiresCloudToList}
                  items={items}
                  onRetry={handleRetry}
                  selectionMode={selectionMode}
                  selectionEnabled={selectionEnabled}
                  selectedIds={selectedIds}
                  onToggleSelection={toggleSelection}
                  onRequestDelete={requestDelete}
                  onRequestSweep={requestSweep}
                  onSetPinned={handleSetPinned}
                  pendingSetPinnedEpicIds={pendingSetPinnedEpicIds}
                  hasNextPage={hasNextPage}
                  isFetchingNextPage={isFetchingNextPage}
                  onLoadMore={fetchNextPage}
                  onSelectEpic={onSelectEpic}
                  onOpenItem={onOpenItem}
                  onOpenInNewWindow={openInNewWindowFlow.requestOpen}
                  openInNewWindowAvailable={openInNewWindowFlow.isAvailable}
                  worktreesByEpicId={worktreesByEpicId}
                  surfaceHostId={hostId}
                  openEpicIds={openEpicIdSet}
                  completeness={view.completeness}
                  cloudPagePending={cloudPagePending}
                  rowsScopeRef={rowsScopeRef}
                  onRowKeyDown={keyboardNav.onRowKeyDown}
                  messageHits={messageHits}
                  onRefresh={refreshHistory}
                />
              </NotificationIndicatorsProvider>
            </HistoryNoMatchClearContext>
          </HistorySearchQueryContext>
        </HistoryTitleRenameContext.Provider>
      </section>
      <DeleteTasksDialog
        open={pendingDeleteIds !== null}
        onOpenChange={(open) => {
          if (!open) closeDeleteDialog();
        }}
        title={describeDeleteTitle(pendingDeleteIds, items)}
        description={describeDeleteDescription(pendingDeleteIds)}
        taskIds={pendingDeleteIds}
        isCheckingWorktrees={worktreeCandidatesFetching}
        onConfirm={handleConfirmDelete}
        candidates={worktreeCandidates}
        isPathChecked={isWorktreePathChecked}
        onTogglePath={toggleWorktreePathChecked}
      />
      <SweepWorktreesFlow
        epicIds={sweepEpicIds}
        // The Epics list is app chrome: its sweep proves and sweeps the
        // app-wide host's worktrees (the following client - `null` resolves
        // to the effective host's requester, the same seam the landing
        // composer's following state uses). On a fleet with more than one
        // dialable host the flow asks WHICH first and resolves that pick
        // instead; at one host this is byte-for-byte the previous wiring.
        surfaceHostClient={sweepHostClient}
        // The host this panel is ALREADY reading from, so the picker opens
        // marked where Sweep used to go without a second app-wide read. It is
        // the same client family: the list's `hostId` is what the app-wide
        // client currently addresses, which is what `useHostClientForHostId(null)`
        // follows.
        surfaceHostId={hostId}
        preferredHostId={sweepPreferredHostId}
        taskTitle={sweepTaskTitle}
        onOpenChange={(open) => {
          if (!open) setSweepEpicIds(null);
        }}
      />
      <UnsyncedEpicMoveDialog flow={openInNewWindowFlow.epicFlow} />
    </TooltipProvider>
  );
}

/**
 * Select all needs something to select, and every retained page reachable when
 * some are not loaded yet, and no page read in flight.
 */
function canSelectAllHistory(args: {
  readonly selectableCount: number;
  readonly hasUnloadedItems: boolean;
  readonly hasNextPage: boolean;
  /** The filter's rows are withheld (an unsupported chat-host filter). */
  readonly rowsWithheld: boolean;
  readonly isBusy: boolean;
}): boolean {
  if (args.isBusy || args.rowsWithheld) return false;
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
  /** The filter's rows are withheld (an unsupported chat-host filter). */
  readonly rowsWithheld: boolean;
  readonly isFetching: boolean;
}): boolean {
  if (args.isFetching || args.rowsWithheld) return false;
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
 * The narrower question the message-hit section asks: is History showing a
 * SUBSET of the account's tasks right now?
 *
 * Deliberately not {@link hasActiveHistoryFilters}. The query is not a
 * narrowing the hits ignore - it is the thing they are searching for - and a
 * sort reorders the task list without removing anything from it, so neither
 * belongs in a label that says the hits below were not filtered the same way.
 */
function hasActiveHistoryTaskFilters(search: HistorySearchState): boolean {
  return (
    (search.taskKinds?.length ?? 0) > 0 ||
    (search.labelNames?.length ?? 0) > 0 ||
    (search.environmentIds?.length ?? 0) > 0 ||
    search.repos.length > 0 ||
    search.workspaces.length > 0 ||
    search.chatHosts.length > 0 ||
    search.ownershipScopes.length > 0
  );
}

interface PanelSearchInputProps {
  /** Owned by the panel body so ArrowUp off the first row can return here. */
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly value: string;
  readonly onChange: (next: string) => void;
  readonly onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  readonly clearOnEscape: boolean;
  /** `false` while the list under it offers to clear the search itself. */
  readonly clearable: boolean;
  readonly isFetching: boolean;
  readonly focusOnMount: boolean;
  readonly placement: "page" | "toolbar";
  readonly scope: HistoryScope;
  readonly hostId: string | null;
  readonly placeholder: string;
  readonly ariaLabel: string;
}

function PanelSearchInput(props: PanelSearchInputProps): ReactNode {
  const isMobileViewport = useIsMobileViewport();
  if (props.placement === "page" && !isMobileViewport) {
    return <ScopedPanelSearchInput {...props} />;
  }
  return <PanelSearchInputBody {...props} searchesMessages={false} />;
}

function ScopedPanelSearchInput(props: PanelSearchInputProps): ReactNode {
  const hostEntry = useHostDirectoryEntry(props.hostId);
  const labels: Record<HistoryScope, string> = {
    all: "Search tasks and messages",
    tasks: "Search by title, repo, branch, or PR",
    messages: `Search messages on ${hostEntry?.label ?? "this computer"}`,
  };
  return (
    <PanelSearchInputBody
      {...props}
      placeholder={labels[props.scope]}
      ariaLabel={labels[props.scope]}
      searchesMessages
    />
  );
}

function PanelSearchInputBody(
  props: PanelSearchInputProps & { readonly searchesMessages: boolean },
): ReactNode {
  const { clearOnEscape, inputRef, searchesMessages } = props;
  // Defer the focus to the next frame so it lands after Radix Dialog's
  // own mount focus-trap runs (the modal host wraps this surface). A
  // synchronous focus here would be clobbered by the dialog's
  // ancestor-level focus scope; the rAF wins the race.
  const { focusOnMount } = props;
  useEffect(() => {
    if (!focusOnMount) return;
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [focusOnMount, inputRef]);
  return (
    <div
      className={cn(
        "min-w-0",
        searchesMessages && "w-full flex-1",
        !searchesMessages && props.placement === "page" && "px-2 pb-3",
        props.placement === "toolbar" && "flex-1 sm:max-w-sm",
      )}
    >
      <InputGroup>
        <InputGroupAddon align="inline-start">
          {props.isFetching ? (
            <AgentSpinningDots
              testId="epics-list-search-spinner"
              variant="orbit"
              className={undefined}
              tone="muted"
            />
          ) : (
            <Search />
          )}
        </InputGroupAddon>
        <InputGroupInput
          ref={inputRef}
          type="text"
          role="searchbox"
          value={props.value}
          onChange={(event) => {
            props.onChange(event.target.value);
          }}
          onKeyDown={(event) => {
            if (
              clearOnEscape &&
              event.key === "Escape" &&
              props.value.length > 0
            ) {
              event.preventDefault();
              event.stopPropagation();
              props.onChange("");
              return;
            }
            props.onKeyDown(event);
          }}
          data-history-search-clear-on-escape={clearOnEscape ? "" : undefined}
          aria-keyshortcuts={clearOnEscape ? "Escape" : undefined}
          placeholder={props.placeholder}
          aria-label={props.ariaLabel}
        />
        {props.value.length > 0 && props.clearable ? (
          <InputGroupAddon align="inline-end">
            <InputGroupButton
              size="icon-xs"
              aria-label="Clear search"
              onClick={() => {
                props.onChange("");
                inputRef.current?.focus();
              }}
            >
              <X />
            </InputGroupButton>
          </InputGroupAddon>
        ) : null}
      </InputGroup>
    </div>
  );
}

function PanelChromeBar(props: {
  readonly leading: ReactNode;
  readonly controls: HistoryTaskControlsProps;
}): ReactNode {
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2 px-2 pb-2 max-md:[@media(max-height:240px)]:hidden"
      data-testid="panel-chrome-bar"
    >
      <div className="flex flex-1 items-center gap-2">
        {props.leading}
        {props.controls.filters.active ? (
          <ClearFiltersButton onClick={props.controls.filters.onClear} />
        ) : null}
      </div>
      <HistoryTaskControls {...props.controls} />
    </div>
  );
}

/**
 * Select all can pick Tasks loaded beyond the rows on screen, so a bulk delete
 * says it reaches them too.
 */
function describeDeleteDescription(ids: ReadonlyArray<string> | null): string {
  if (ids !== null && ids.length > 1) {
    return "This deletes every selected task, including any not on screen, with the conversations and artifacts in them. This can't be undone.";
  }
  return "The conversations and artifacts in it are deleted too. This can't be undone.";
}

function describeDeleteTitle(
  ids: ReadonlyArray<string> | null,
  items: ReadonlyArray<HistoryItem>,
): string {
  if (ids === null || ids.length === 0) return "";
  if (ids.length > 1) return `Delete ${ids.length} tasks?`;
  const match = items.find((item) => item.epicId === ids[0]);
  if (match === undefined) return "Delete 1 task?";
  // `match.title` is RAW; apply the source-aware "Untitled task" fallback (prompt
  // slice, else literal) for the rendered confirmation. Phases already carry
  // their own baked fallback.
  const matchTitle =
    match.taskType === "phase"
      ? match.title
      : epicDisplayTitle({
          title: match.title,
          initialUserPrompt: match.initialUserPrompt,
        });
  return `Delete "${matchTitle}"?`;
}

interface HistoryListBodyProps extends EpicsListBodyProps {
  readonly isCountPending: boolean;
  readonly scope: HistoryScope;
  readonly onScopeChange: (scope: HistoryScope) => void;
  readonly pageSearch: ReactNode;
  readonly chrome: ReactNode;
  readonly controls: HistoryTaskControlsProps;
  readonly variant: EpicsListPanelVariant;
  /**
   * The DESKTOP scroll container's ref, and only it. Arrow traversal reads
   * every `[data-history-row-target]` under this node, so it has to be the
   * element that contains both the preserved-orphan list and the ordinary
   * results - not either `<ul>`. The mobile branch deliberately does not take
   * it: `MobileHistoryList` owns its own scrolling element for pull-to-refresh
   * and has no keyboard-row contract to anchor.
   */
  readonly rowsScopeRef: React.RefObject<HTMLDivElement | null>;
  /**
   * The message-hit section's inputs, or `null` when this History must not
   * show one. It renders INSIDE `rowsScopeRef`'s node so its hit controls join
   * the arrow traversal in DOM order, after the last task row - which is the
   * whole reason it is threaded down here rather than mounted beside the list.
   * The mobile branch does not take it, for the same reason it does not take
   * the scope ref.
   */
  readonly messageHits: HistoryMessageHitsInputs | null;
  readonly onRefresh: () => Promise<unknown>;
}

/**
 * Picks the list body the form factor calls for, and owns nothing else.
 *
 * FORM FACTOR, not product: the phone list is a layout, and a desktop window
 * narrowed past the breakpoint gets it for the same reason it gets the
 * hamburger and the single-tile canvas. `variant="picker"` is excluded because
 * it is a read-only destination browser - its rows have no actions for a tray
 * to hold and no selection for a hold to enter.
 *
 * Separate from the panel so the choice, the mobile-only activation hook and
 * the desktop scroller travel together instead of adding three more branches
 * to a body that already carries the panel's whole selection and delete flow.
 */
function HistoryListBody(props: HistoryListBodyProps): ReactNode {
  const isMobileViewport = useIsMobileViewport();
  const openHistoryItem = useHistoryOpenItem({
    onSelectEpic: props.onSelectEpic,
    onOpenItem: props.onOpenItem,
  });
  if (isMobileViewport && props.variant !== "picker") {
    return (
      <>
        {props.pageSearch}
        {props.chrome}
        <MobileHistoryList
          sort={props.sort}
          error={props.error}
          isPending={props.isPending}
          isFetching={props.isFetching}
          hasActiveFilters={props.hasActiveFilters}
          query={props.query}
          onSearchChange={props.onSearchChange}
          chatHostFilterUnsupported={props.chatHostFilterUnsupported}
          filterUnsupported={props.filterUnsupported}
          hostRequiresCloudToList={props.hostRequiresCloudToList}
          items={props.items}
          completeness={props.completeness}
          cloudPagePending={props.cloudPagePending}
          onRetry={props.onRetry}
          selectionMode={props.selectionMode}
          selectedIds={props.selectedIds}
          onToggleSelection={props.onToggleSelection}
          onRequestDelete={props.onRequestDelete}
          onSetPinned={props.onSetPinned}
          pendingSetPinnedEpicIds={props.pendingSetPinnedEpicIds}
          hasNextPage={props.hasNextPage}
          isFetchingNextPage={props.isFetchingNextPage}
          isBulkSelectionPending={props.isBulkSelectionPending}
          onLoadMore={props.onLoadMore}
          onOpenItem={openHistoryItem}
          onRefresh={props.onRefresh}
        />
      </>
    );
  }
  // Destructured rather than read as `props.rowsScopeRef` in the JSX: the
  // compiler lint treats a ref reached through `props` during render as a ref
  // ACCESS and rejects it (and then flags every sibling prop in the same
  // element). The base component did the same thing with its `listRef`.
  const { messageHits, rowsScopeRef } = props;
  const taskList = (
    <EpicsListBody
      sort={props.sort}
      error={props.error}
      isPending={props.isPending}
      isFetching={props.isFetching}
      hasActiveFilters={props.hasActiveFilters}
      query={props.query}
      onSearchChange={props.onSearchChange}
      chatHostFilterUnsupported={props.chatHostFilterUnsupported}
      filterUnsupported={props.filterUnsupported}
      hostRequiresCloudToList={props.hostRequiresCloudToList}
      items={props.items}
      onRetry={props.onRetry}
      selectionMode={props.selectionMode}
      selectionEnabled={props.selectionEnabled}
      selectedIds={props.selectedIds}
      onToggleSelection={props.onToggleSelection}
      onRequestDelete={props.onRequestDelete}
      onRequestSweep={props.onRequestSweep}
      onSetPinned={props.onSetPinned}
      pendingSetPinnedEpicIds={props.pendingSetPinnedEpicIds}
      hasNextPage={props.hasNextPage}
      isFetchingNextPage={props.isFetchingNextPage}
      isBulkSelectionPending={props.isBulkSelectionPending}
      onLoadMore={props.onLoadMore}
      onSelectEpic={props.onSelectEpic}
      onOpenItem={props.onOpenItem}
      onOpenInNewWindow={props.onOpenInNewWindow}
      openInNewWindowAvailable={props.openInNewWindowAvailable}
      worktreesByEpicId={props.worktreesByEpicId}
      surfaceHostId={props.surfaceHostId}
      openEpicIds={props.openEpicIds}
      completeness={props.completeness}
      cloudPagePending={props.cloudPagePending}
      onRowKeyDown={props.onRowKeyDown}
    />
  );
  if (messageHits === null) {
    return (
      <>
        {props.pageSearch}
        {props.chrome}
        <div
          ref={rowsScopeRef}
          className="mx-[calc(50%-50cqw)] min-h-0 flex-1 overflow-y-auto px-[calc(50cqw-50%+0.5rem)] pb-10"
        >
          {taskList}
        </div>
      </>
    );
  }
  return (
    <HistoryScopedResults
      searchInput={props.pageSearch}
      hostId={props.surfaceHostId}
      scope={props.scope}
      onScopeChange={props.onScopeChange}
      taskCount={historyTaskCount(props)}
      controls={props.controls}
      taskList={taskList}
      messageHits={messageHits}
      rowsScopeRef={rowsScopeRef}
    />
  );
}

function historyTaskCount(props: HistoryListBodyProps): HistoryCount {
  if (
    props.surfaceHostId === null ||
    props.error !== null ||
    props.hostRequiresCloudToList ||
    props.chatHostFilterUnsupported ||
    props.filterUnsupported !== null
  )
    return null;
  if (props.isCountPending) return "pending";
  if (
    props.items.length === 0 &&
    props.completeness?.cloudPage === "unavailable"
  )
    return null;
  return `${props.items.length}${props.hasNextPage ? "+" : ""}`;
}

interface EpicsListBodyProps {
  readonly sort: HistorySortOption;
  readonly error: Error | null;
  readonly isPending: boolean;
  readonly isFetching: boolean;
  readonly hasActiveFilters: boolean;
  readonly query: string;
  readonly onSearchChange: (patch: HistorySearchPatch) => void;
  readonly chatHostFilterUnsupported: boolean;
  readonly filterUnsupported: UnsupportedHistoryFilterReason | null;
  /**
   * Nothing was asked for: no cloud verdict, and a host that cannot list
   * locally. Rendered ahead of every other empty branch - see
   * `EpicsListHostRequiresCloudToList` for why each alternative is a lie.
   */
  readonly hostRequiresCloudToList: boolean;
  readonly items: ReadonlyArray<HistoryItem>;
  readonly onRetry: () => void;
  readonly selectionMode: boolean;
  readonly selectionEnabled: boolean;
  readonly selectedIds: ReadonlySet<string>;
  readonly onToggleSelection: (id: string) => void;
  readonly onRequestDelete: (ids: ReadonlyArray<string>) => void;
  readonly onRequestSweep: (epicId: string) => void;
  readonly onSetPinned: (epicId: string, pinned: boolean) => void;
  readonly pendingSetPinnedEpicIds: ReadonlySet<string>;
  readonly hasNextPage: boolean;
  readonly isFetchingNextPage: boolean;
  readonly isBulkSelectionPending: boolean;
  readonly onLoadMore: () => void;
  readonly onSelectEpic: ((epicId: string) => void) | null;
  readonly onOpenItem: ((item: HistoryItem) => void) | null;
  readonly onOpenInNewWindow: HistoryNewWindowFlow["requestOpen"];
  readonly openInNewWindowAvailable: boolean;
  readonly worktreesByEpicId: ReadonlyMap<
    string,
    readonly WorktreeHostEntryV12[]
  >;
  /**
   * The host this list is reading from - the one whose worktree listing
   * `worktreesByEpicId` is. A row compares its own provenance against it to
   * decide whether the Task reaches past this machine.
   */
  readonly surfaceHostId: string | null;
  readonly openEpicIds: ReadonlySet<string>;
  readonly completeness: ListTasksCompleteness | null;
  /** Local-first cloud revalidation for the first page is still outstanding. */
  readonly cloudPagePending: boolean;
  /** Anchors the arrow-key traversal: DOM order inside it is row order. */
  readonly onRowKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void;
}

function EpicsListBody(props: EpicsListBodyProps): ReactNode {
  const {
    sort,
    error,
    isPending,
    isFetching,
    hasActiveFilters,
    query,
    onSearchChange,
    chatHostFilterUnsupported,
    filterUnsupported,
    hostRequiresCloudToList,
    items,
    onRetry,
    selectionMode,
    selectionEnabled,
    selectedIds,
    onToggleSelection,
    onRequestDelete,
    onRequestSweep,
    onSetPinned,
    pendingSetPinnedEpicIds,
    hasNextPage,
    isFetchingNextPage,
    isBulkSelectionPending,
    onLoadMore,
    onSelectEpic,
    onOpenItem,
    onOpenInNewWindow,
    openInNewWindowAvailable,
    worktreesByEpicId,
    surfaceHostId,
    openEpicIds,
    completeness,
    cloudPagePending,
    onRowKeyDown,
  } = props;

  // Partitioned, not sorted into place. A preserved orphan is not a task with
  // an unusual status - the server has deleted it and only the serving host's
  // never-uploaded edits remain - so mixing it into the ordinary list under
  // whatever sort happens to be active is how it stayed effectively invisible
  // even once it was listable. The heading says the task was deleted and its
  // edits kept; it does not say which side deleted it or which side kept them.
  const preservedItems = items.filter(
    (item) => item.isPreservedOrphan === true,
  );
  const ordinaryItems =
    preservedItems.length === 0
      ? items
      : items.filter((item) => item.isPreservedOrphan !== true);

  if (error !== null) {
    return <EpicsListError error={error} onRetry={onRetry} />;
  }
  // Ahead of the spinner, because this state IS the spinner's false positive:
  // the underlying query never ran, so it reports `pending` forever and every
  // downstream branch below would describe a load that is not happening.
  if (hostRequiresCloudToList) {
    return <EpicsListHostRequiresCloudToList />;
  }
  if (isPending) {
    return <EpicsListLoading />;
  }
  // Ahead of every other empty state: the rows were WITHHELD, not absent, and
  // "No tasks yet" would be an outright false statement about the account.
  if (chatHostFilterUnsupported) {
    return <EpicsListChatHostFilterUnsupported />;
  }
  if (filterUnsupported !== null) {
    return <EpicsListFilterUnsupported reason={filterUnsupported} />;
  }
  // Every "there are no rows" reading, decided once for both responsive bodies
  // in `EpicsListNoRows` - the ordering there is load-bearing.
  if (items.length === 0) {
    return (
      <EpicsListNoRows
        offersNewTask={selectionEnabled}
        cloudPagePending={cloudPagePending}
        cloudPageUnavailable={completeness?.cloudPage === "unavailable"}
        hasActiveFilters={hasActiveFilters}
        isFetching={isFetching}
        onRetry={onRetry}
        hasNextPage={hasNextPage}
        isFetchingNextPage={isFetchingNextPage}
        isBulkSelectionPending={isBulkSelectionPending}
        onLoadMore={onLoadMore}
        query={query}
        onSearchChange={onSearchChange}
      />
    );
  }
  const rowProps = {
    sort,
    selectionMode,
    selectionEnabled,
    selectedIds,
    onToggleSelection,
    onRequestDelete,
    onRequestSweep,
    onSetPinned,
    pendingSetPinnedEpicIds,
    onSelectEpic,
    onOpenItem,
    onOpenInNewWindow,
    openInNewWindowAvailable,
    worktreesByEpicId,
    openEpicIds,
  };
  return (
    <>
      {historyCoverageIsReduced(completeness) ? (
        <EpicsListReducedCoverage />
      ) : null}
      {preservedItems.length > 0 ? (
        <section
          className="mb-3 flex flex-col gap-2"
          data-testid="epics-list-preserved-section"
        >
          <h2 className="text-ui-xs font-medium text-destructive">
            Deleted &mdash; unsynced edits kept
          </h2>
          <ul className="flex flex-col gap-2">
            {preservedItems.map((item) => (
              <EpicsListRow
                key={item.id}
                item={item}
                {...rowProps}
                surfaceHostId={surfaceHostId}
                onRowKeyDown={onRowKeyDown}
                isSelected={selectedIds.has(item.epicId)}
                isPinPending={pendingSetPinnedEpicIds.has(item.epicId)}
                worktrees={
                  worktreesByEpicId.get(item.epicId) ?? EMPTY_WORKTREES
                }
                isOpen={openEpicIds.has(item.epicId)}
              />
            ))}
          </ul>
        </section>
      ) : null}
      {ordinaryItems.length > 0 ? (
        <ul className="flex flex-col gap-2" data-testid="epics-list-rows">
          {ordinaryItems.map((item) => (
            <EpicsListRow
              key={item.id}
              item={item}
              sort={sort}
              selectionMode={selectionMode}
              selectionEnabled={selectionEnabled}
              isSelected={selectedIds.has(item.epicId)}
              onToggleSelection={onToggleSelection}
              onRequestDelete={onRequestDelete}
              onRequestSweep={onRequestSweep}
              onSetPinned={onSetPinned}
              isPinPending={pendingSetPinnedEpicIds.has(item.epicId)}
              onSelectEpic={onSelectEpic}
              onOpenItem={onOpenItem}
              onOpenInNewWindow={onOpenInNewWindow}
              openInNewWindowAvailable={openInNewWindowAvailable}
              worktrees={worktreesByEpicId.get(item.epicId) ?? EMPTY_WORKTREES}
              surfaceHostId={surfaceHostId}
              isOpen={openEpicIds.has(item.epicId)}
              onRowKeyDown={onRowKeyDown}
            />
          ))}
        </ul>
      ) : null}
      {/*
        No "no tasks match" here: zero rows returned above through
        `EpicsListNoRows`, and a page whose only rows are preserved orphans is
        not an empty filter result - telling the person "no tasks match" over a
        section they can see would be the same untruth from the other direction.
      */}
      <EpicsListShowMore
        hasNextPage={hasNextPage}
        isFetchingNextPage={isFetchingNextPage}
        isBulkSelectionPending={isBulkSelectionPending}
        onLoadMore={onLoadMore}
      />
    </>
  );
}

interface EpicsListRowProps {
  readonly item: HistoryItem;
  readonly sort: HistorySortOption;
  readonly selectionMode: boolean;
  /** False for the read-only `variant="picker"` embed - disables the sweep
   * affordance instead of leaving it live-looking but inert. */
  readonly selectionEnabled: boolean;
  readonly isSelected: boolean;
  readonly onToggleSelection: (id: string) => void;
  readonly onRequestDelete: (ids: ReadonlyArray<string>) => void;
  readonly onRequestSweep: (epicId: string) => void;
  readonly onSetPinned: (epicId: string, pinned: boolean) => void;
  readonly isPinPending: boolean;
  readonly onSelectEpic: ((epicId: string) => void) | null;
  readonly onOpenItem: ((item: HistoryItem) => void) | null;
  readonly onOpenInNewWindow: HistoryNewWindowFlow["requestOpen"];
  readonly openInNewWindowAvailable: boolean;
  readonly worktrees: readonly WorktreeHostEntryV12[];
  /** See `EpicsListBodyProps.surfaceHostId`. */
  readonly surfaceHostId: string | null;
  readonly isOpen: boolean;
  /** Arrow-key traversal, bound to whichever control covers the whole card. */
  readonly onRowKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void;
}

/**
 * Marks a row activation target that opens a tooltip of its own on focus (the
 * selection-mode toggle of a row that cannot be selected). `onRowFocus` does
 * not hold a status mark's tooltip open beside it - see `HistoryRowStatusSlot`.
 */
const ROW_TARGET_OWN_TOOLTIP_ATTRIBUTE = "data-history-row-target-own-tooltip";

const EpicsListRow = memo(function EpicsListRow(props: EpicsListRowProps) {
  const {
    item,
    sort,
    selectionMode,
    selectionEnabled,
    isSelected,
    onToggleSelection,
    onRequestDelete,
    onRequestSweep,
    onSetPinned,
    isPinPending,
    onSelectEpic,
    onOpenItem,
    onOpenInNewWindow,
    openInNewWindowAvailable,
    worktrees,
    surfaceHostId,
    isOpen,
    onRowKeyDown,
  } = props;
  const isPhase = item.taskType === "phase";
  const rowSweep = useHistoryRowSweep({
    item,
    worktrees,
    surfaceHostId,
    selectionMode,
    selectionEnabled,
    onRequestSweep,
  });
  const displayTitle = historyItemDisplayTitle(item);
  // The same verdict the panel gates selection on, read here too rather than
  // threaded down as a prop: this row renders for a picker variant that never
  // computes the panel's copy, and a control that admits on a rule its own
  // panel does not is how the class reopens at a second surface.
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  // A moving task's title and labels wait for the move to end.
  const moving = useTaskMoveFreeze(item.epicId) !== null;
  const canEditTitle =
    canEditHistoryItemTitle(item, cloudAuthorized) && !moving;
  const { isDeleteInFlight, canDeleteItem, deleteDisabledTooltip } =
    useHistoryRowDeleteGate(item, cloudAuthorized, moving);
  const selectionDisabled = historySelectionDisabled(
    selectionMode,
    canDeleteItem,
  );
  const openHistoryItem = useHistoryOpenItem({ onSelectEpic, onOpenItem });
  const linkTabId = useEpicCanvasStore(
    (s) => s.resolveTabIdForEpic(item.epicId) ?? item.epicId,
  );
  const openInNewWindow = useCallback(() => {
    if (isDeleteInFlight) return;
    onOpenInNewWindow(item);
  }, [isDeleteInFlight, onOpenInNewWindow, item]);
  const {
    isEditing: isRenaming,
    startEditing: startRenaming,
    inputProps: renameInputProps,
    titleBusy,
  } = useHistoryTitleRename(item, canEditTitle);
  const openEpic = useCallback(() => {
    openHistoryItem(item);
  }, [item, openHistoryItem]);
  const toggleEpicSelection = () => {
    if (!canDeleteItem) return;
    onToggleSelection(item.epicId);
  };
  const openEpicRow = (event: React.MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    if (event.ctrlKey || event.metaKey) {
      toggleEpicSelection();
      return;
    }
    openEpic();
  };
  // A middle button arrives as `auxclick`, never `click` (`on-middle-click.ts`),
  // and the app's convention for it is a background open (`tile-open/intent.ts`
  // maps `button === 1` to `background`). Without this the anchor's own
  // default ran instead - a window open the desktop shell denies. A phase has
  // no background open (see `backgroundMenuItem`) and opens in place.
  const openEpicRowInBackground = (
    event: React.MouseEvent<HTMLAnchorElement>,
  ) => {
    event.preventDefault();
    if (isPhase) {
      openEpic();
      return;
    }
    // `openEpic` is gated in `useHistoryOpenItem`; the background open is not.
    if (isDeleteInFlight) return;
    openHistoryItemInBackground(item, isOpen);
  };
  const blockUnavailableDeleteAction = useCallback(
    (event: React.MouseEvent<HTMLElement>) => {
      event.preventDefault();
      event.stopPropagation();
    },
    [],
  );
  const checkboxChecked = historyCheckboxChecked(isSelected, canDeleteItem);
  const checkboxVisibilityClass = historySelectionCheckboxVisibility({
    selectionMode,
    isSelected,
    canDeleteItem,
  });
  const selectionCheckbox = (
    <button
      type="button"
      role="checkbox"
      aria-checked={checkboxChecked}
      aria-disabled={!canDeleteItem}
      aria-label={`Select ${displayTitle}`}
      data-testid="epics-list-row-select"
      className={cn(
        "flex size-4 items-center justify-center rounded-sm border transition-[border-color,background-color,color,opacity] outline-none focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring",
        checkboxVisibilityClass,
        canDeleteItem ? "cursor-pointer" : "cursor-not-allowed",
        isSelected && canDeleteItem
          ? "border-primary bg-primary text-primary-foreground"
          : "border-control-border bg-background text-transparent hover:border-foreground active:border-foreground active:press-scrim",
      )}
      onClick={
        canDeleteItem ? toggleEpicSelection : blockUnavailableDeleteAction
      }
    >
      <Check className="size-3" />
    </button>
  );
  const selectionControl = canDeleteItem ? (
    selectionCheckbox
  ) : (
    <Tooltip>
      <TooltipTrigger asChild>{selectionCheckbox}</TooltipTrigger>
      <TooltipContent>{deleteDisabledTooltip}</TooltipContent>
    </Tooltip>
  );
  const { canRequestDelete, hasOpenMenu } = historyRowMenuGate({
    isPhase,
    openInNewWindowAvailable,
    canDelete: selectionEnabled && canDeleteItem,
    selectionMode,
  });
  const deleteControl = selectionMode ? null : (
    <HistoryRowDeleteControl
      item={item}
      canDeleteItem={canDeleteItem}
      deleteDisabledTooltip={deleteDisabledTooltip}
      onRequestDelete={onRequestDelete}
      onBlockUnavailableDelete={blockUnavailableDeleteAction}
    />
  );
  return (
    <HistoryTaskRow
      item={item}
      timeLabel={historyRowTimeLabel(item, sort)}
      selectionMode={selectionMode}
      selectionDisabled={selectionDisabled}
      selectedForDelete={historySelectedForDelete({
        selectionMode,
        isSelected,
        canDeleteItem,
      })}
      selectionControl={selectionControl}
      renderInteractionTarget={(describedBy) =>
        selectionMode ? (
          <HistorySelectionOverlay
            item={item}
            canDeleteItem={canDeleteItem}
            deleteDisabledTooltip={deleteDisabledTooltip}
            describedById={describedBy}
            onToggleSelection={toggleEpicSelection}
            onBlockUnavailableDelete={blockUnavailableDeleteAction}
            onRowKeyDown={onRowKeyDown}
          />
        ) : (
          <Link
            aria-describedby={describedBy}
            to="/epics/$epicId/$tabId"
            params={{ epicId: item.epicId, tabId: linkTabId }}
            search={{
              focusedAt: undefined,
              focusArtifactId: undefined,
              focusAgentPublicId: undefined,
              focusThreadId: undefined,
              migrationSource: isPhase ? "phase" : undefined,
              focusPaneId: undefined,
              focusTileInstanceId: undefined,
            }}
            onClick={openEpicRow}
            onAuxClick={onMiddleClick(openEpicRowInBackground)}
            onKeyDown={onRowKeyDown}
            aria-label={`Open task ${displayTitle}`}
            {...historyRowDeletingLinkProps(isDeleteInFlight)}
            data-history-row-target=""
            className={cn(
              "absolute inset-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring",
              isDeleteInFlight && "cursor-not-allowed",
            )}
          />
        )
      }
      renameEditor={
        isRenaming ? (
          <input
            {...renameInputProps}
            type="text"
            aria-label={`Rename ${displayTitle}`}
            data-testid="epics-list-row-title-input"
            className="pointer-events-auto w-full min-w-0 flex-1 rounded border border-control-border bg-background/90 px-1.5 py-0.5 font-medium text-foreground outline-none focus:border-ring/70 focus-visible:ring-0"
          />
        ) : null
      }
      deleteControl={deleteControl}
      sweepControl={
        <HistoryRowSweepControl sweep={rowSweep} displayTitle={displayTitle} />
      }
      hasSweepControl={rowSweep.isVisible}
      openMenuItems={
        hasOpenMenu ? (
          <HistoryOpenMenuItems
            item={item}
            isOpen={isOpen}
            onOpen={openEpic}
            onOpenInNewWindow={
              openInNewWindowAvailable ? openInNewWindow : null
            }
          />
        ) : null
      }
      organizeMenuItems={
        isPhase ? null : (
          <>
            {selectionMode ? null : (
              <ContextMenuItem
                disabled={!canEditTitle || titleBusy}
                onSelect={startRenaming}
                data-testid="epics-list-row-rename-menu"
              >
                <Pencil />
                Rename
              </ContextMenuItem>
            )}
            <HistoryTaskOrganizationMenu item={item} canEdit={canEditTitle} />
          </>
        )
      }
      removeMenuItems={
        selectionMode ? null : (
          <>
            <HistorySweepMenuItem sweep={rowSweep} />
            <HistoryDeleteMenuItem
              epicId={item.epicId}
              canDelete={canRequestDelete}
              onRequestDelete={onRequestDelete}
            />
          </>
        )
      }
      organization={{ canEdit: canEditTitle }}
      onSetPinned={onSetPinned}
      isPinPending={isPinPending}
      pinAlwaysVisible={false}
      showOpenBadge
      isOpen={isOpen}
      worktrees={worktrees}
      isDeleting={isDeleteInFlight}
    />
  );
});

function historyRowMenuGate(args: {
  readonly isPhase: boolean;
  readonly openInNewWindowAvailable: boolean;
  readonly canDelete: boolean;
  readonly selectionMode: boolean;
}): { readonly canRequestDelete: boolean; readonly hasOpenMenu: boolean } {
  const canRequestDelete = args.canDelete && !args.selectionMode;
  return {
    canRequestDelete,
    // A phase the app cannot open in a new window has only its row's press.
    hasOpenMenu:
      !args.isPhase || args.openInNewWindowAvailable || canRequestDelete,
  };
}

function historySelectionDisabled(
  selectionMode: boolean,
  canDeleteItem: boolean,
): boolean {
  return selectionMode && !canDeleteItem;
}

/**
 * The row's delete admission plus the reason shown when it is refused. The
 * in-flight arm sits ahead of the static verdict: deletion runs in the
 * background and the dialog closes at kickoff, so this row is back on screen
 * before the host has answered, and a second `epic.batchDelete` for the same
 * id is not deduplicated anywhere on the wire.
 */
function useHistoryRowDeleteGate(
  item: HistoryItem,
  cloudAuthorized: boolean,
  moving: boolean,
): {
  readonly isDeleteInFlight: boolean;
  readonly canDeleteItem: boolean;
  readonly deleteDisabledTooltip: string;
} {
  const isDeleteInFlight = useIsEpicDeleteInFlight(item.epicId);
  if (isDeleteInFlight) {
    return {
      isDeleteInFlight,
      canDeleteItem: false,
      deleteDisabledTooltip: DELETE_IN_FLIGHT_TOOLTIP,
    };
  }
  if (moving) {
    return {
      isDeleteInFlight,
      canDeleteItem: false,
      deleteDisabledTooltip: TASK_MOVING_REASON,
    };
  }
  return {
    isDeleteInFlight,
    canDeleteItem: canDeleteHistoryItem(item, cloudAuthorized),
    deleteDisabledTooltip: historyDeleteDisabledTooltip(item, cloudAuthorized),
  };
}

function historyDeleteDisabledTooltip(
  item: HistoryItem,
  cloudAuthorized: boolean,
): string {
  // Ahead of the role arms: a preserved orphan can carry an `owner` role and
  // still be undeletable, so a role-derived reason would read as a permissions
  // problem the user could fix by asking someone.
  if (item.isPreservedOrphan === true) return PRESERVED_ORPHAN_DELETE_TOOLTIP;
  // Also ahead of them, and for the sharper version of that reason: an
  // unverified session leaves every role on screen exactly as it was, so a
  // withdrawn verdict reported as "you don't have permission" sends the user to
  // ask a collaborator for access they already hold. Behind the orphan arm
  // though - that row could never be deleted, verdict or not, and naming the
  // recoverable condition for it would be the same misdirection in reverse.
  if (!cloudAuthorized && item.isLocalHome !== true) {
    return UNVERIFIED_SESSION_DELETE_TOOLTIP;
  }
  return NO_DELETE_PERMISSION_TOOLTIP;
}

function historyCheckboxChecked(
  isSelected: boolean,
  canDeleteItem: boolean,
): boolean {
  return isSelected && canDeleteItem;
}

function historySelectedForDelete(args: {
  readonly selectionMode: boolean;
  readonly isSelected: boolean;
  readonly canDeleteItem: boolean;
}): boolean {
  return args.selectionMode && args.isSelected && args.canDeleteItem;
}

interface HistoryRowSweepState {
  /** The control renders at all (hidden for phases / during selection). */
  readonly isVisible: boolean;
  /** There is something to open the dialog for. */
  readonly canSweep: boolean;
  readonly requestSweep: () => void;
}

/**
 * Sweep is offered whenever the task owns worktrees on this host, eligible or
 * not: the dialog lists every worktree with its proof state and pre-checks
 * only the safe ones, so the affordance no longer pre-judges eligibility.
 * Cheap and reactive - derived from the same enriched listing the PR pills
 * already join, with no extra host call to render the affordance.
 *
 * ...OR the Task's own provenance names a machine other than this one. That
 * second clause is the multi-host half, and it is not a nicety: the listing
 * above is THIS host's, so without it the host picker behind this control is
 * unreachable for precisely the Tasks it exists for. Still zero-RPC -
 * `chatHostIds` is already on the row - and still a hint, with the dialog's
 * own act-time proof as the judge. See `namesHostOutsideSurface` for what the
 * hint under- and over-claims.
 */
function useHistoryRowSweep(args: {
  readonly item: HistoryItem;
  readonly worktrees: readonly WorktreeHostEntryV12[];
  /** The host `worktrees` was listed from — see `EpicsListBodyProps`. */
  readonly surfaceHostId: string | null;
  readonly selectionMode: boolean;
  readonly selectionEnabled: boolean;
  readonly onRequestSweep: (epicId: string) => void;
}): HistoryRowSweepState {
  const {
    item,
    worktrees,
    surfaceHostId,
    selectionMode,
    selectionEnabled,
    onRequestSweep,
  } = args;
  const requestSweep = useCallback(() => {
    onRequestSweep(item.epicId);
  }, [item.epicId, onRequestSweep]);
  // Visible-but-disabled when the Task owns no worktrees, matching how the
  // delete control and the bulk Sweep button behave: the affordance keeps its
  // place in the row instead of appearing and disappearing per row. Phases are
  // still skipped entirely - they never have worktrees, so a permanently dead
  // control there would be noise rather than consistency. The read-only picker
  // embed (`selectionEnabled=false`) uses the same disabled treatment rather
  // than a live-looking button whose click is silently neutered upstream.
  const hasSweepTarget =
    worktrees.length > 0 ||
    namesHostOutsideSurface({ hostIds: item.chatHostIds, surfaceHostId });
  return {
    isVisible: !selectionMode && item.taskType !== "phase",
    canSweep:
      selectionEnabled &&
      !selectionMode &&
      item.taskType !== "phase" &&
      hasSweepTarget,
    requestSweep,
  };
}

function HistoryRowSweepControl(props: {
  readonly sweep: HistoryRowSweepState;
  readonly displayTitle: string;
}): ReactNode {
  if (!props.sweep.isVisible) return null;
  if (props.sweep.canSweep) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`Sweep worktrees for ${props.displayTitle}`}
            aria-haspopup="dialog"
            data-history-row-action=""
            data-testid="epics-list-row-sweep"
            className="absolute right-11 md:pointer-fine:right-20 top-1/2 -translate-y-1/2 opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100"
            onClick={props.sweep.requestSweep}
          >
            <Paintbrush />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Sweep: remove this task's worktrees</TooltipContent>
      </Tooltip>
    );
  }
  // `aria-disabled` rather than `disabled`, matching the delete control: a
  // truly disabled button swallows pointer events, and the tooltip is the only
  // place the reason is stated.
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-disabled="true"
          aria-label={`No worktrees to sweep for ${props.displayTitle}`}
          data-history-row-action=""
          data-testid="epics-list-row-sweep-disabled"
          className="absolute right-11 md:pointer-fine:right-20 top-1/2 inline-flex size-8 -translate-y-1/2 cursor-not-allowed items-center justify-center rounded-md text-muted-foreground/50 opacity-0 transition-opacity outline-none focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring group-hover:opacity-100"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
        >
          <Paintbrush className="size-4" />
        </button>
      </TooltipTrigger>
      <TooltipContent>This task has no worktrees on this host</TooltipContent>
    </Tooltip>
  );
}

function HistorySweepMenuItem(props: {
  readonly sweep: HistoryRowSweepState;
}): ReactNode {
  if (!props.sweep.canSweep) return null;
  return (
    <ContextMenuItem
      onSelect={props.sweep.requestSweep}
      data-testid="epics-list-row-sweep-menu"
    >
      <Paintbrush />
      Sweep worktrees…
    </ContextMenuItem>
  );
}

/** Left out where the task cannot be deleted; the row's own button says why. */
function HistoryDeleteMenuItem(props: {
  readonly epicId: string;
  readonly canDelete: boolean;
  readonly onRequestDelete: (ids: ReadonlyArray<string>) => void;
}): ReactNode {
  if (!props.canDelete) return null;
  return (
    <ContextMenuItem
      variant="destructive"
      onSelect={() => props.onRequestDelete([props.epicId])}
      data-testid="epics-list-row-delete-menu"
    >
      <Trash2 />
      Delete task…
    </ContextMenuItem>
  );
}

function historySelectionCheckboxVisibility(args: {
  readonly selectionMode: boolean;
  readonly isSelected: boolean;
  readonly canDeleteItem: boolean;
}): string {
  if (args.selectionMode || (args.isSelected && args.canDeleteItem)) {
    return args.canDeleteItem ? "opacity-100" : "opacity-50";
  }
  if (args.canDeleteItem) {
    return "opacity-0 group-hover/list-row:opacity-100";
  }
  return "opacity-0 group-hover/list-row:opacity-50 focus-visible:opacity-50";
}

function HistorySelectionOverlay(props: {
  readonly item: HistoryItem;
  readonly canDeleteItem: boolean;
  readonly deleteDisabledTooltip: string;
  /** The row's status slot, so the toggle is described by the same sentence
   * the overlay link is - see `HistoryRowStatusSlot`. */
  readonly describedById: string;
  readonly onToggleSelection: () => void;
  readonly onBlockUnavailableDelete: (
    event: React.MouseEvent<HTMLElement>,
  ) => void;
  readonly onRowKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void;
}): ReactNode {
  if (props.canDeleteItem) {
    return (
      <button
        type="button"
        aria-label={`Toggle selection for ${historyItemDisplayTitle(props.item)}`}
        aria-describedby={props.describedById}
        data-history-row-target=""
        className="absolute inset-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={props.onToggleSelection}
        onKeyDown={props.onRowKeyDown}
      />
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-disabled="true"
          aria-label={`Cannot select ${historyItemDisplayTitle(props.item)}`}
          aria-describedby={props.describedById}
          data-history-row-target=""
          {...{ [ROW_TARGET_OWN_TOOLTIP_ATTRIBUTE]: "" }}
          className="absolute inset-0 cursor-not-allowed rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={props.onBlockUnavailableDelete}
          onKeyDown={props.onRowKeyDown}
        />
      </TooltipTrigger>
      <TooltipContent>{props.deleteDisabledTooltip}</TooltipContent>
    </Tooltip>
  );
}

function HistoryRowDeleteControl(props: {
  readonly item: HistoryItem;
  readonly canDeleteItem: boolean;
  readonly deleteDisabledTooltip: string;
  readonly onRequestDelete: (ids: ReadonlyArray<string>) => void;
  readonly onBlockUnavailableDelete: (
    event: React.MouseEvent<HTMLElement>,
  ) => void;
}): ReactNode {
  if (props.canDeleteItem) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="muted-destructive"
            size="icon-sm"
            aria-label={`Delete ${historyItemDisplayTitle(props.item)}`}
            aria-haspopup="dialog"
            data-history-row-action=""
            data-testid="epics-list-row-delete"
            className="absolute right-2 md:pointer-fine:right-11 top-1/2 -translate-y-1/2 opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
            onClick={() => {
              props.onRequestDelete([props.item.epicId]);
            }}
          >
            <Trash2 />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Delete task…</TooltipContent>
      </Tooltip>
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-disabled="true"
          aria-label={`Cannot delete ${historyItemDisplayTitle(props.item)}`}
          data-history-row-action=""
          data-testid="epics-list-row-delete-disabled"
          className="absolute right-2 md:pointer-fine:right-11 top-1/2 inline-flex size-8 -translate-y-1/2 cursor-not-allowed items-center justify-center rounded-md text-muted-foreground/50 opacity-0 transition-opacity outline-none focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring group-hover:opacity-100"
          onClick={props.onBlockUnavailableDelete}
        >
          <Trash2 className="size-4" />
        </button>
      </TooltipTrigger>
      <TooltipContent>{props.deleteDisabledTooltip}</TooltipContent>
    </Tooltip>
  );
}
