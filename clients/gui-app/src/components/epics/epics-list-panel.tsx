import { useTaskMoveFreeze } from "@/hooks/task-move/use-task-move-progress";
import { TASK_MOVING_REASON } from "@/lib/task-move/task-move-progress";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { useServingPeerHostId } from "@/lib/host/serving-decision";
import { historyCoverageIsReduced } from "@/lib/history-composition/compose-history-page";
import {
  historyRowEvidence,
  historyRowPeerId,
  type HistoryActionScope,
} from "@/lib/history-composition/history-row-peer";
import { useHostBinding } from "@/lib/host/runtime";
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
import { useShallow } from "zustand/react/shallow";
import { Check, Paintbrush, Pencil, Search, Trash2, X } from "lucide-react";
import { ContextMenuItem } from "@/components/ui/context-menu";
import {
  HistoryOpenInBackgroundMenuItem,
  HistoryOpenInNewWindowMenuItem,
} from "@/components/epics/history-row-open-menu-items";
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
import { namesHostOutsideSurface } from "@/components/epics/sweep-host-model";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useIsEpicDeleteInFlight } from "@/hooks/epic/use-epic-batch-delete-mutation";
import { historyRowDeletingLinkProps } from "@/components/epics/history-row-deleting-attributes";
import { DELETE_IN_FLIGHT_TOOLTIP } from "@/components/epics/history-row-deleting-indicator";
import { resolveHistoryTitleRequester } from "@/lib/epic-title-requester";
import {
  HistoryTitleRenameContext,
  useHistoryTitleRename,
} from "@/components/epics/history-title-rename";
import {
  useEpicSetPinned,
  usePendingSetPinnedEpicIds,
} from "@/hooks/epic/use-epic-set-pinned-mutation";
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
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  DEFAULT_HISTORY_SEARCH,
  hasActiveHistoryFilters,
  patchHistorySearch,
  type HistorySearchPatch,
  type HistorySearchState,
} from "@/lib/history-search";
import type { WorktreeHostEntryV12 } from "@traycer/protocol/host/worktree-schemas";
import { useHistorySelection } from "@/components/epics/use-history-selection";

const EMPTY_REPOS: ReadonlyArray<string> = [];
const EMPTY_WORKSPACES: ReadonlyArray<HistoryWorkspaceRef> = [];
const EMPTY_ITEMS: ReadonlyArray<HistoryItem> = [];
const EMPTY_WORKTREES: readonly WorktreeHostEntryV12[] = [];
const EMPTY_WORKTREES_BY_EPIC: ReadonlyMap<
  string,
  readonly WorktreeHostEntryV12[]
> = new Map();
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
  const clear = useCallback(() => setSearch(DEFAULT_HISTORY_SEARCH), []);
  const historySearch: HistorySearchController = { search, update, clear };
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

function EpicsListPanelBody(props: EpicsListPanelBodyProps): ReactNode {
  const { variant, onSelectEpic, onOpenItem, historySearch } = props;
  // Destructure the stable `update`/`clear` functions (the hook returns a fresh
  // wrapper object each render, so closing over `historySearch.update` would
  // give the compiler an unstable dependency and re-create every handler each
  // render -> the whole chrome re-renders on each list update). Holding the
  // stable functions directly lets the compiler memoize the handlers, so
  // PanelChromeBar / PanelSearchInput / EpicsSortMenu bail unless their own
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
  });
  const {
    data,
    isPending,
    isFetching,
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

  // `variant="picker"` embeds this panel as a read-only destination browser
  // (the split chooser's History section) - it must never expose the
  // select/delete/sweep flow, so every entry point into it is gated here
  // rather than in the chrome that merely renders it.
  const selectionEnabled = variant !== "picker";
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
    poolConfigured,
    deletePeerId,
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
      isFetching={isFetching}
      focusOnMount={props.autoFocusSearch}
      scope={selectionMode ? "tasks" : props.scope}
      hostId={hostId}
      placement="page"
      placeholder="Search by title, repo, branch, or PR"
      ariaLabel="Search tasks"
    />
  ) : null;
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
      <section
        className={cn(
          "flex min-h-0 w-full flex-col",
          variant === "page"
            ? "mx-auto max-w-3xl flex-1 px-4 pt-4 md:px-6 md:pt-6"
            : "mt-8",
          props.className,
        )}
      >
        <HistoryTitleRenameContext.Provider value={historyRenameRoute}>
          <NotificationIndicatorsProvider indicators={notificationIndicators}>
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
        </HistoryTitleRenameContext.Provider>
      </section>
      <DeleteTasksDialog {...deleteDialog} />
      <SweepWorktreesFlow {...sweepFlow} />
      <UnsyncedEpicMoveDialog flow={openInNewWindowFlow.epicFlow} />
    </TooltipProvider>
  );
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
  const { inputRef, searchesMessages } = props;
  const clearOnEscape = searchesMessages && props.clearOnEscape;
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
        {props.value.length > 0 ? (
          <InputGroupAddon align="inline-end">
            <InputGroupButton
              size="icon-xs"
              tabIndex={searchesMessages ? -1 : 0}
              aria-label="Clear search"
              onClick={() => {
                props.onChange("");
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
          className="min-h-0 flex-1 overflow-y-auto pb-10"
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
        cloudPagePending={cloudPagePending}
        cloudPageUnavailable={completeness?.cloudPage === "unavailable"}
        hasActiveFilters={hasActiveFilters}
        isFetching={isFetching}
        onRetry={onRetry}
        hasNextPage={hasNextPage}
        isFetchingNextPage={isFetchingNextPage}
        isBulkSelectionPending={isBulkSelectionPending}
        onLoadMore={onLoadMore}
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
        "flex size-4 items-center justify-center rounded-sm border transition-[border-color,background-color,color,opacity] outline-none focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50",
        checkboxVisibilityClass,
        canDeleteItem ? "cursor-pointer" : "cursor-not-allowed",
        isSelected && canDeleteItem
          ? "border-primary bg-primary text-primary-foreground"
          : "border-border bg-background text-transparent hover:border-foreground active:border-foreground active:press-scrim",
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
              "absolute inset-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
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
            className="pointer-events-auto w-full min-w-0 flex-1 rounded border border-input bg-background/90 px-1.5 py-0.5 font-medium text-foreground outline-none focus:border-ring/70 focus-visible:ring-0"
          />
        ) : null
      }
      deleteControl={deleteControl}
      sweepControl={
        <HistoryRowSweepControl sweep={rowSweep} displayTitle={displayTitle} />
      }
      sweepMenuItem={
        rowSweep.canSweep ? <HistorySweepMenuItem sweep={rowSweep} /> : null
      }
      hasSweepControl={rowSweep.isVisible}
      contextMenuItems={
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
            <HistoryOpenInBackgroundMenuItem item={item} isOpen={isOpen} />
          </>
        )
      }
      organization={{ canEdit: canEditTitle }}
      openInNewWindowControl={
        openInNewWindowAvailable ? (
          <HistoryOpenInNewWindowMenuItem onSelect={openInNewWindow} />
        ) : null
      }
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
            data-testid="epics-list-row-sweep"
            className="absolute right-11 top-1/2 -translate-y-1/2 opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100"
            onClick={props.sweep.requestSweep}
          >
            <Paintbrush />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Sweep this task's worktrees</TooltipContent>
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
          data-testid="epics-list-row-sweep-disabled"
          className="absolute right-11 top-1/2 inline-flex size-8 -translate-y-1/2 cursor-not-allowed items-center justify-center rounded-md text-muted-foreground/50 opacity-0 transition-opacity outline-none focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50 group-hover:opacity-100"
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
      Sweep Worktrees…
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
        className="absolute inset-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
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
          className="absolute inset-0 cursor-not-allowed rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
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
      <Button
        type="button"
        variant="muted-destructive"
        size="icon-sm"
        aria-label={`Delete ${historyItemDisplayTitle(props.item)}`}
        aria-haspopup="dialog"
        data-testid="epics-list-row-delete"
        className="absolute right-2 top-1/2 -translate-y-1/2 opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
        onClick={() => {
          props.onRequestDelete([props.item.epicId]);
        }}
      >
        <Trash2 />
      </Button>
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-disabled="true"
          aria-label={`Cannot delete ${historyItemDisplayTitle(props.item)}`}
          data-testid="epics-list-row-delete-disabled"
          className="absolute right-2 top-1/2 inline-flex size-8 -translate-y-1/2 cursor-not-allowed items-center justify-center rounded-md text-muted-foreground/50 opacity-0 transition-opacity outline-none focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50 group-hover:opacity-100"
          onClick={props.onBlockUnavailableDelete}
        >
          <Trash2 className="size-4" />
        </button>
      </TooltipTrigger>
      <TooltipContent>{props.deleteDisabledTooltip}</TooltipContent>
    </Tooltip>
  );
}
