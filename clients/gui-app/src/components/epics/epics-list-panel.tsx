import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { useServingPeerHostId } from "@/lib/host/serving-decision";
import {
  historyRowEvidence,
  historyRowPeerId,
  type HistoryActionScope,
} from "@/lib/history-composition/history-row-peer";
import { useHostBinding } from "@/lib/host/runtime";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useShallow } from "zustand/react/shallow";
import { useHistoryOpenInNewWindowFlow } from "@/components/epics/use-history-open-in-new-window";
import { UnsyncedEpicMoveDialog } from "@/components/layout/dialogs/unsynced-epic-move-dialog";
import { DeleteTasksDialog } from "@/components/epics/delete-tasks-dialog";
import { SweepWorktreesFlow } from "@/components/epics/sweep-worktrees-flow";
import { TooltipProvider } from "@/components/ui/tooltip";
import { resolveHistoryTitleRequester } from "@/lib/epic-title-requester";
import { HistoryTitleRenameContext } from "@/components/epics/history-title-rename";
import {
  useEpicSetPinned,
  usePendingSetPinnedEpicIds,
} from "@/hooks/epic/use-epic-set-pinned-mutation";
import { cn } from "@/lib/utils";
import { ClearFiltersButton } from "@/components/home/toolbar/clear-filters-button";
import type {
  HistoryItem,
  HistoryWorkspaceRef,
} from "@/components/home/data/home-page.data";
import type { ListTasksCompleteness } from "@traycer/protocol/host/epic/unary-schemas";
import type { UnsupportedHistoryFilterReason } from "@/lib/cloud-epic-tasks-query/environment-filter-admission";
import { MobileHistory } from "@/components/epics/mobile/mobile-history";
import { MobileHistoryDeleteSheet } from "@/components/epics/mobile/mobile-history-delete-sheet";
import { useHistoryOpenItem } from "@/components/epics/use-history-open-item";
import { useOnScreenHistoryRefresh } from "@/hooks/home/use-on-screen-history-refresh";
import { usePickerListRefresh } from "@/hooks/home/use-on-screen-list-refresh";
import { useOptimisticActivityHistoryItems } from "@/hooks/home/use-optimistic-activity-history-items";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useOnScreen } from "@/hooks/ui/use-on-screen";
import type { HistoryMessageHitsInputs } from "@/components/epics/history-message-hits";
import { HistoryPageLayout } from "@/components/epics/history-page-layout";
import {
  HistorySearchInput,
  type HistorySearchBoxProps,
} from "@/components/epics/history-search-input";
import {
  HistoryTaskControls,
  type HistoryTaskControlsProps,
} from "@/components/epics/history-task-controls";
import { useHistoryListKeyboardNav } from "@/components/epics/use-history-list-keyboard-nav";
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
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  clearableHistoryFilterCount,
  DEFAULT_HISTORY_SEARCH,
  hasActiveHistoryFilters,
  patchHistorySearch,
  type HistorySearchPatch,
  type HistorySearchState,
} from "@/lib/history-search";
import type { WorktreeHostEntryV12 } from "@traycer/protocol/host/worktree-schemas";
import {
  EpicsListBody,
  type EpicsListBodyProps,
} from "@/components/epics/history-list-body";
import { useHistorySelection } from "@/components/epics/use-history-selection";

const EMPTY_REPOS: ReadonlyArray<string> = [];
const EMPTY_WORKSPACES: ReadonlyArray<HistoryWorkspaceRef> = [];
const EMPTY_ITEMS: ReadonlyArray<HistoryItem> = [];
const EMPTY_WORKTREES_BY_EPIC: ReadonlyMap<
  string,
  readonly WorktreeHostEntryV12[]
> = new Map();

export type EpicsListPanelVariant = "page" | "picker";

interface EpicsListPanelProps {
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
  readonly variant: EpicsListPanelVariant;
  readonly className: string | undefined;
  readonly onSelectEpic: ((epicId: string) => void) | null;
  readonly onOpenItem: ((item: HistoryItem) => void) | null;
  readonly routeSearch: HistorySearchState;
  readonly historyNowMs: number | null;
  readonly autoFocusSearch: boolean;
}

interface AmbientEpicsListPanelProps {
  readonly variant: EpicsListPanelVariant;
  readonly className: string | undefined;
  readonly onSelectEpic: ((epicId: string) => void) | null;
  readonly onOpenItem: ((item: HistoryItem) => void) | null;
  readonly historyNowMs: number | null;
  readonly autoFocusSearch: boolean;
}

interface EpicsListPanelBodyProps {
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
  props: Omit<AmbientEpicsListPanelProps, "variant">,
): ReactNode {
  const [search, setSearch] = useState(DEFAULT_HISTORY_SEARCH);
  const update = useCallback((patch: HistorySearchPatch) => {
    setSearch((previous) => patchHistorySearch(previous, patch));
  }, []);
  const clear = useCallback(() => setSearch(DEFAULT_HISTORY_SEARCH), []);
  const historySearch: HistorySearchController = { search, update, clear };
  return (
    <EpicsListPanelBody
      {...props}
      variant="picker"
      historySearch={historySearch}
    />
  );
}

function RouteEpicsListPanel(props: RouteEpicsListPanelProps): ReactNode {
  const historySearch = useRouteHistorySearchState(props.routeSearch);
  return (
    <EpicsListPanelBody
      variant={props.variant}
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

function EpicsListPanelBody(props: EpicsListPanelBodyProps): ReactNode {
  const { variant, onSelectEpic, onOpenItem, historySearch } = props;
  // Destructure the stable `update`/`clear` functions (the hook returns a fresh
  // wrapper object each render, so closing over `historySearch.update` would
  // give the compiler an unstable dependency and re-create every handler each
  // render -> the whole chrome re-renders on each list update). Holding the
  // stable functions directly lets the compiler memoize the handlers, so
  // PanelChromeBar / HistorySearchInput / EpicsSortMenu bail unless their own
  // data actually changes.
  const { search, update: updateSearch, clear: clearSearch } = historySearch;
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

  const history = useHistoryQuery({
    search,
    nowMs: props.historyNowMs,
    filterOptions: true,
  });
  const {
    data,
    isPending,
    isFetching,
    isSearching,
    error,
    hostId,
    sort,
    createdSortAvailable,
    refetch,
    refetchTasks,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    cloudPagePending,
    isCountPending,
    currentUserId,
    activityRefreshScope,
  } = history;
  const onScreen = useOnScreen();

  const poolConfigured = readProcessHostRpcTierPlan().pool !== null;
  const servingPeerId = useServingPeerHostId();
  const deletePeerId = poolConfigured ? servingPeerId : null;

  // Read at gesture time so pull-to-refresh can install its listeners once,
  // rather than re-attaching a non-passive touch handler whenever the query
  // hands back a fresh `refetch`.
  const refetchRef = useRef(refetch);
  useEffect(() => {
    refetchRef.current = refetch;
  });

  // One read of the fetch result rather than six independent `data?.x ?? d`
  // sites: the empty-state defaults belong together (they all describe "no
  // settled page yet"), and spreading them through the body made the panel
  // body's branch count grow with every field the query gained.
  const view = historyPanelView(data);
  const pageItems = view.items;
  // Judged on the sort the rows are in: a saved Newest created that this host
  // serves as Most recent narrows nothing.
  const hasActiveFilters = hasActiveHistoryFilters({ ...search, sort });
  // The same bounded activity projection drives this panel and the drawer.
  // Its active edge covers the short gap before the cloud record stamp lands.
  const items = useOptimisticActivityHistoryItems({
    items: pageItems,
    userId: currentUserId,
    hostId,
    enabled: variant !== "picker" && !hasActiveFilters && sort === "recent",
    refreshEnabled: variant !== "picker" && sort === "recent" && onScreen,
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

  // `variant="picker"` embeds this panel as a read-only destination browser
  // (the split chooser's History section) - it must never expose the
  // select/delete/sweep flow, so every entry point into it is gated here
  // rather than in the chrome that merely renders it.
  const selectionEnabled = variant !== "picker";
  const isPhone = useIsMobileViewport();
  const {
    selectionMode,
    selectedIds,
    selectAllPending,
    controls: selectionControls,
    toggleSelection,
    requestDelete,
    requestSweep,
    abortSelectAll,
    matchesHistoryScope,
    deleteDialog,
    sweepFlow,
  } = useHistorySelection({
    selectionEnabled,
    items,
    worktreesByEpicId,
    search,
    filterUnsupported,
    rowsWithheld,
    cloudPageUnavailable: view.completeness?.cloudPage === "unavailable",
    poolConfigured,
    deletePeerId,
    history,
  });
  // The split destination picker reads once, on open, for all it shows.
  const [opening] = useState(() => (variant === "picker" ? {} : null));
  usePickerListRefresh({ opening, showsTasks: onScreen, list: history });
  useOnScreenHistoryRefresh({
    onScreen: variant !== "picker" && onScreen,
    ticks: !selectionMode,
    history,
  });
  const refreshHistory = useCallback(() => {
    abortSelectAll();
    return refetchRef.current();
  }, [abortSelectAll]);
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

  const handleClear = () => {
    clearSearch();
  };
  const handleRetry = () => {
    void refreshHistory();
  };

  // ArrowDown out of the search box walks the results; ArrowUp off the first
  // row lands back in the query.
  const searchInputRef = useRef<HTMLInputElement>(null);
  // The SCROLL CONTAINER, not one `<ul>`: preserved-orphan rows render in a
  // second list above the ordinary results, and arrow traversal has to cover
  // both. See `rowTargets`.
  const rowsScopeRef = useRef<HTMLDivElement>(null);
  const keyboardNav = useHistoryListKeyboardNav(searchInputRef, rowsScopeRef);

  // The message-hit section under the list. `null` withholds it entirely:
  // `picker` is a task picker, where a message is not a destination.
  const messageHits: HistoryMessageHitsInputs | null =
    variant === "picker"
      ? null
      : {
          query: search.query,
          filtersActive: clearableHistoryFilterCount(search) > 0,
          taskListSettled: !isPending,
          onRowKeyDown: keyboardNav.onRowKeyDown,
        };

  const searchBox: HistorySearchBoxProps = {
    inputRef: searchInputRef,
    value: search.query,
    onChange: (next) => {
      updateSearch({ query: next });
    },
    onKeyDown: keyboardNav.onSearchKeyDown,
    clearOnEscape: !selectionMode,
    isSearching,
    focusOnMount: props.autoFocusSearch,
  };
  const controls: HistoryTaskControlsProps = {
    filters: { active: hasActiveFilters, onClear: handleClear },
    showSelection: selectionEnabled,
    selection: selectionControls,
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
      <HistoryTitleRenameContext.Provider value={historyRenameRoute}>
        <NotificationIndicatorsProvider indicators={notificationIndicators}>
          <HistoryListBody
            sort={sort}
            isCountPending={isCountPending}
            isBulkSelectionPending={selectAllPending}
            className={props.className}
            searchBox={searchBox}
            controls={controls}
            variant={variant}
            search={search}
            error={error}
            isPending={isPending}
            isFetching={isFetching}
            hasActiveFilters={hasActiveFilters}
            chatHostFilterUnsupported={chatHostFilterUnsupported}
            filterUnsupported={filterUnsupported}
            hostRequiresCloudToList={hostRequiresCloudToList}
            items={items}
            onRetry={handleRetry}
            selectionMode={selectionMode}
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
      </HistoryTitleRenameContext.Provider>
      {isPhone ? (
        <MobileHistoryDeleteSheet {...deleteDialog} />
      ) : (
        <DeleteTasksDialog {...deleteDialog} />
      )}
      <SweepWorktreesFlow {...sweepFlow} />
      <UnsyncedEpicMoveDialog flow={openInNewWindowFlow.epicFlow} />
    </TooltipProvider>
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

interface HistoryListBodyProps extends EpicsListBodyProps {
  readonly isCountPending: boolean;
  readonly className: string | undefined;
  readonly searchBox: HistorySearchBoxProps;
  readonly controls: HistoryTaskControlsProps;
  /**
   * The DESKTOP scroll container's ref, and only it. Arrow traversal reads
   * every `[data-history-row-target]` under this node, so it has to be the
   * element that contains both the preserved-orphan list and the ordinary
   * results - not either `<ul>`. The mobile branch deliberately does not take
   * it: the phone list owns its own scrolling element for pull-to-refresh
   * and has no keyboard-row contract to anchor.
   */
  readonly rowsScopeRef: React.RefObject<HTMLDivElement | null>;
  /**
   * The message-hit section's inputs, or `null` when this History must not
   * show one. It renders INSIDE `rowsScopeRef`'s node so its hit controls join
   * the arrow traversal in DOM order, after the last task row - which is the
   * whole reason it is threaded down here rather than mounted beside the list.
   */
  readonly messageHits: HistoryMessageHitsInputs | null;
  readonly onRefresh: () => Promise<unknown>;
}

/**
 * Picks the layout and the list body the form factor calls for, and owns
 * nothing else.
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
  // Tasks only a computer holds cannot be checked against some filters, so
  // with one on, every read leaves them out.
  const retryCompletesList =
    props.completeness?.cloudPage === "unavailable" ||
    props.completeness?.localRows !== "suppressed-unprovable-filter";
  if (isMobileViewport && props.variant !== "picker") {
    return (
      <MobileHistory
        retryCompletesList={retryCompletesList}
        searchBox={props.searchBox}
        messageHits={props.messageHits}
        controls={props.controls}
        // Only the modal has something to close when a task opens.
        headerPlace={props.onSelectEpic === null ? "page" : "modal"}
        sort={props.sort}
        error={props.error}
        isPending={props.isPending}
        isFetching={props.isFetching}
        hasActiveFilters={props.hasActiveFilters}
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
        openEpicIds={props.openEpicIds}
        hasNextPage={props.hasNextPage}
        isFetchingNextPage={props.isFetchingNextPage}
        isBulkSelectionPending={props.isBulkSelectionPending}
        onLoadMore={props.onLoadMore}
        onOpenItem={openHistoryItem}
        onRefresh={props.onRefresh}
      />
    );
  }
  // Destructured rather than read as `props.rowsScopeRef` in the JSX: the
  // compiler lint treats a ref reached through `props` during render as a ref
  // ACCESS and rejects it (and then flags every sibling prop in the same
  // element). The base component did the same thing with its `listRef`.
  const { messageHits, rowsScopeRef } = props;
  const taskList = (
    <EpicsListBody
      variant={props.variant}
      search={props.search}
      sort={props.sort}
      error={props.error}
      isPending={props.isPending}
      isFetching={props.isFetching}
      hasActiveFilters={props.hasActiveFilters}
      chatHostFilterUnsupported={props.chatHostFilterUnsupported}
      filterUnsupported={props.filterUnsupported}
      hostRequiresCloudToList={props.hostRequiresCloudToList}
      items={props.items}
      onRetry={props.onRetry}
      selectionMode={props.selectionMode}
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
      <section
        className={cn("mt-8 flex min-h-0 w-full flex-col", props.className)}
      >
        <PanelChromeBar
          leading={
            <HistorySearchInput {...props.searchBox} placement="picker" />
          }
          controls={props.controls}
        />
        <div
          ref={rowsScopeRef}
          className="min-h-0 flex-1 overflow-y-auto pb-10"
        >
          {taskList}
        </div>
      </section>
    );
  }
  return (
    <HistoryPageLayout
      className={props.className}
      searchBox={props.searchBox}
      controls={props.controls}
      taskList={taskList}
      taskCount={historyTaskCount(props)}
      retryCompletesList={retryCompletesList}
      messageHits={messageHits}
      rowsScopeRef={rowsScopeRef}
    />
  );
}

function historyTaskCount(props: HistoryListBodyProps): string | null {
  if (
    props.surfaceHostId === null ||
    props.error !== null ||
    props.hostRequiresCloudToList ||
    props.chatHostFilterUnsupported ||
    props.filterUnsupported !== null
  )
    return null;
  if (props.isCountPending) return "Searching tasks…";
  if (
    props.items.length === 0 &&
    props.completeness?.cloudPage === "unavailable"
  )
    return null;
  const count = props.items.length;
  if (props.hasNextPage) return `${count}+ tasks`;
  return count === 1 ? "1 task" : `${count} tasks`;
}
