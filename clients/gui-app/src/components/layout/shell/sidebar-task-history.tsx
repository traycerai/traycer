import {
  TaskEnvironmentContext,
  type TaskDirectory,
  type TaskHome,
} from "@/components/environments/task-environment-context";
import {
  orderSections,
  TASK_LIST_PERSONAL_ID,
  TASK_LIST_SHARED_KEY,
  SHARED_HEADING,
  type TaskListHeading,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import { environmentLabel } from "@/components/environments/environment-view";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import {
  use,
  Fragment,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import {
  ChevronDown,
  ChevronRight,
  Pin,
  SlidersHorizontal,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@/components/ui/drawer";
import { Skeleton } from "@/components/ui/skeleton";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { EpicsFilterSections } from "@/components/epics/epics-filter-popover";
import { EpicsSortMenu } from "@/components/epics/epics-sort-menu";
import { HistorySearchInput } from "@/components/epics/history-search-input";
import {
  SwitcherRowMenuPress,
  type SwitcherRowMenuHandle,
} from "@/components/epic-canvas/mobile/switcher-row-menu-press";
import {
  SidebarTaskRowMenu,
  type SidebarTaskRowActions,
} from "@/components/layout/shell/sidebar-task-row-menu";
import { SideTabMeter } from "@/components/layout/tabs/side-strip/agent-meter";
import { TaskCountPings } from "@/components/layout/tabs/side-strip/count-ping";
import { UNREAD_NAME_CLASS } from "@/components/layout/tabs/side-strip/side-strip-tokens";
import { useSideTabLiveAgents } from "@/components/layout/tabs/side-strip/side-tab-live-agents";
import { UnreadWord } from "@/components/layout/tabs/side-strip/unread-word";
import { StripAgentGroup } from "@/components/layout/tabs/side-strip/strip-agent-group";
import {
  LiveAgentsListedContext,
  useBotsUnderTasks,
} from "@/components/layout/tabs/side-strip/strip-agents-mode";
import {
  DropdownMenuCheckboxItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { writeArrangementField } from "@/lib/layout/arrangement-gestures";
import { StripNeedsYouScope } from "@/components/layout/tabs/side-strip/strip-needs-you-scope";
import {
  failuresDrawnIn,
  readingLeft,
  stripGroupSays,
  stripTaskRowId,
  useStripTaskGroup,
  type StripGroupSays,
  type StripTaskGroup,
} from "@/components/layout/tabs/side-strip/strip-task-group";
import type { TaskFailures } from "@/components/layout/tabs/side-strip/task-failures";
import type { NeedsYouReading } from "@/components/layout/tabs/side-strip/task-needs-you-counts";
import { TaskNeedsYouCountsScope } from "@/components/layout/tabs/side-strip/task-needs-you-counts-scope";
import { useTaskNeedsYouReading } from "@/components/layout/tabs/side-strip/task-needs-you-reading";
import {
  TaskFailedRead,
  TaskListChatIndicatorScope,
} from "@/components/layout/tabs/side-strip/task-summary-bots";
import { hasUnreadNonTerminalFailure } from "@/components/notifications/notification-indicator-tones";
import { useSurfaceNotificationIndicatorState } from "@/components/notifications/notification-indicator-context";
import { FactoryBadge } from "@/components/task-bots/factory-badge";
import {
  PullIndicator,
  SETTLE_CLASS,
} from "@/components/epics/mobile/mobile-history-list";
import { MobileHistoryDeleteSheet } from "@/components/epics/mobile/mobile-history-delete-sheet";
import { usePullToRefresh } from "@/components/epics/mobile/use-pull-to-refresh";
import { canSweepHistoryRow } from "@/components/epics/history-row-facts";
import { HistoryTitleRenameContext } from "@/components/epics/history-title-rename";
import { SweepWorktreesFlow } from "@/components/epics/sweep-worktrees-flow";
import { useHistoryRowActions } from "@/components/epics/use-history-row-actions";
import {
  historyRowProvenance,
  historyRowProvenanceLabel,
} from "@/components/epics/history-row-provenance";
import { NotificationIndicatorsProvider } from "@/components/notifications/notification-indicators-provider";
import { useNotificationIndicators } from "@/hooks/notifications/use-notification-indicators-query";
import { openEpicFromList } from "@/lib/commands/actions/open-epic-from-list";
import {
  activateTabIntent,
  openPhaseMigrationIntent,
} from "@/lib/tab-navigation";
import { cn } from "@/lib/utils";
import { epicDisplayTitle } from "@/lib/display-title";
import { useOnScreenHistoryRefresh } from "@/hooks/home/use-on-screen-history-refresh";
import { useOptimisticActivityHistoryItems } from "@/hooks/home/use-optimistic-activity-history-items";
import { useAmbientHistorySearchState } from "@/hooks/home/use-history-search-state";
import {
  hasActiveHistoryFilters,
  historyFilterActiveCount,
  type HistorySearchPatch,
  type HistorySearchState,
} from "@/lib/history-search";
import { formatRelativeTimestamp, useSampledNow } from "@/lib/relative-time";
import {
  historyRowTimeMs,
  type HistoryItem,
  type HistorySortOption,
  type HistoryWorkspaceRef,
} from "@/components/home/data/home-page.data";
import {
  useHistoryQuery,
  type HistoryFetchResult,
  type UseHistoryQueryResult,
} from "@/hooks/home/use-history-query";
import { useOnScreen } from "@/hooks/ui/use-on-screen";
import { useEpicDeleteInFlightReader } from "@/hooks/epic/use-epic-batch-delete-mutation";
import { useFirstTaskGuideStore } from "@/stores/onboarding/first-task-guide-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { selectHostFocusedRef } from "@/stores/tabs/selectors";
import { useTabsStore } from "@/stores/tabs/store";
import type { HeaderTab } from "@/stores/tabs/types";
import {
  useHeaderStripItemIds,
  useHeaderTabs,
} from "@/stores/tabs/use-header-tabs";
import { redialHostForRetry } from "@/lib/host/session-connectivity";

// The task scroller fades its bottom edge rather than slicing a row against the
// footer's border. The list carries matching bottom padding, so the gradient
// only ever covers blank space - at full scroll the last row stays crisp.
const LIST_FADE_CLASS =
  "[-webkit-mask-image:linear-gradient(to_bottom,black_calc(100%-2rem),transparent)] [mask-image:linear-gradient(to_bottom,black_calc(100%-2rem),transparent)]";

const NO_REPOS: ReadonlyArray<string> = [];
const NO_WORKSPACES: ReadonlyArray<HistoryWorkspaceRef> = [];
const NO_WORKTREES: HistoryFetchResult["worktreesByEpicId"] = new Map();

// Single source of a row's display label; raw epic titles can be empty, so
// apply the source-aware "Untitled task" fallback (phases carry their own
// baked fallback and render verbatim). Mirrors the landing list.
function drawerItemDisplayTitle(item: HistoryItem): string {
  return item.taskType === "phase"
    ? item.title
    : epicDisplayTitle({
        title: item.title,
        initialUserPrompt: item.initialUserPrompt,
      });
}

export interface SidebarTaskHistoryProps {
  /** Called as a row opens its task, so a sidebar over the content can go. */
  readonly onNavigate: () => void;
  /**
   * Whether the sidebar is on screen. Each time it comes on, the list scrolls
   * the open task into view.
   */
  readonly shown: boolean;
  /** The surface the list is drawn on, which its pinned controls fill with. */
  readonly surface: "menu" | "strip";
}

/**
 * The visible half of a drawer row's provenance: "Not synced" or "Deleted,
 * edits kept" after the timestamp, on the rows that have one. Rendered as
 * plain text rather than a tooltip because this row's tap opens the task,
 * which leaves a tooltip nothing to open on.
 */
function DrawerRowProvenanceLabel(props: {
  readonly item: HistoryItem;
}): ReactNode {
  const provenance = historyRowProvenance(props.item);
  if (provenance === null) return null;
  return (
    <span
      data-testid={`mobile-nav-task-provenance-label-${provenance}`}
      className={cn(
        "shrink-0 whitespace-nowrap text-muted-foreground",
        provenance === "preserved-orphan" && "text-destructive",
      )}
    >
      {historyRowProvenanceLabel(provenance)}
    </span>
  );
}

/**
 * A task row's needs-you and failed pills, as the desktop task row draws them
 * and from the same readers: how many conversations wait on the person, and
 * the task's failures, counted where the task is open here and a flag
 * otherwise. Where the indicator says it waits but no prompt can be counted,
 * the amber pill is a flag too (`useTaskNeedsYouReading`), so the row never
 * loses its mark: its icon gives the waiting state to the pills.
 */
function DrawerTaskPings(props: {
  readonly epicId: string;
  /** What the rows nested under the task already say. */
  readonly says: StripGroupSays;
}): ReactNode {
  const { says } = props;
  const indicator = useSurfaceNotificationIndicatorState(
    { epicId: props.epicId },
    null,
  );
  const needsYou = readingLeft(
    useTaskNeedsYouReading(props.epicId, indicator),
    says.needsYou,
    says.needsYouSaid,
  );
  return (
    <TaskFailedRead
      taskId={props.epicId}
      fallback={hasUnreadNonTerminalFailure(indicator)}
      drawn={says.failed}
    >
      {drawerPingsFor(needsYou)}
    </TaskFailedRead>
  );
}

function drawerPingsFor(
  needsYou: NeedsYouReading | null,
): (failed: TaskFailures | null) => ReactNode {
  return (failed) =>
    needsYou !== null || failed !== null ? (
      <span className="flex shrink-0 items-center gap-1.5">
        <TaskCountPings
          needsYou={needsYou}
          failed={failed}
          testIdPrefix="mobile-nav-task"
        />
      </span>
    ) : null;
}

/**
 * The notification state the drawer's rows read. The drawer is mounted by the
 * shell outside the providers the tab strip and the list panel each put
 * around their own rows, so it provides its own, for exactly the ids on
 * screen. Same call as the list panel's: epic ids only, so the app-wide
 * active host is the right one to ask (an Epic is a shared cloud entity, not
 * a host-owned record). A row's failure pill reads its task's chats as the
 * desktop list's do, each asked of its own host; its amber count is counted
 * once for the whole list.
 *
 * The query is read here, not in the list, so a feed update re-renders this
 * scope and leaves its `children` as they were: only the rows whose own
 * entry changed render again.
 */
function DrawerTaskIndicatorsScope(props: {
  readonly epicIds: readonly string[];
  readonly children: ReactNode;
}): ReactNode {
  const indicators = useNotificationIndicators({
    hostId: null,
    epicIds: props.epicIds,
    chatIds: [],
    enabled: props.epicIds.length > 0,
  });
  return (
    <NotificationIndicatorsProvider indicators={indicators}>
      <TaskListChatIndicatorScope epicIds={props.epicIds}>
        <TaskNeedsYouCountsScope epicIds={props.epicIds}>
          {props.children}
        </TaskNeedsYouCountsScope>
      </TaskListChatIndicatorScope>
    </NotificationIndicatorsProvider>
  );
}

/**
 * What the rows' menus do, wired as History's own list wires its rows, with
 * the props of the questions Delete and Sweep ask.
 */
function useTaskRowActions(
  history: UseHistoryQueryResult,
  items: ReadonlyArray<HistoryItem>,
  search: HistorySearchState,
) {
  const { data, hostId } = history;
  const worktreesByEpicId = data?.worktreesByEpicId ?? NO_WORKTREES;
  const actions = useHistoryRowActions({
    selectionEnabled: true,
    // The drawer stays mounted over History, whose answer it would take.
    answersDeleteRetries: false,
    items,
    worktreesByEpicId,
    search,
    filterUnsupported: data?.filterUnsupported ?? null,
    rowsWithheld: false,
    cloudPageUnavailable: data?.completeness?.cloudPage === "unavailable",
    history,
  });
  const menu: SidebarTaskRowActions = {
    canSweep: (item) =>
      canSweepHistoryRow({
        item,
        worktrees: worktreesByEpicId.get(item.epicId),
        surfaceHostId: hostId,
      }),
    requestSweep: actions.requestSweep,
    requestDelete: actions.requestDelete,
    setPinned: actions.setPinned,
    pendingSetPinnedEpicIds: actions.pendingSetPinnedEpicIds,
  };
  return {
    menu,
    renameRoute: actions.renameRoute,
    deleteDialog: actions.deleteDialog,
    sweepFlow: actions.sweepFlow,
  };
}

/**
 * The phone shell's task list, in the upright phone's menu and in the sidebar
 * of every wider screen: History's own tasks (`useHistoryQuery`), with its
 * search, sort and filters pinned above the rows. The search is History's
 * remembered one, so what the person narrowed there is what they see here.
 *
 * The task on screen is marked and, each time the sidebar comes on, scrolled
 * into view. A task open in a tab nests its live agents under its row, as the
 * desktop strip's rows do.
 */
export function SidebarTaskHistory(props: SidebarTaskHistoryProps): ReactNode {
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const isEpicDeleteInFlight = useEpicDeleteInFlightReader();
  // One subscription to the shared 60s clock for the whole list, then the pure
  // formatter per row - rather than a per-row `useRelativeTimestamp`, which
  // would take one subscription each to re-render the same list anyway.
  const now = useSampledNow();
  const { search, update: updateSearch } = useAmbientHistorySearchState();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const history = useHistoryQuery({
    search,
    nowMs: null,
    filterOptions: filtersOpen,
  });
  const {
    data,
    isPending,
    isSearching,
    error,
    sort,
    createdSortAvailable,
    refetch,
    refetchTasks,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    cloudPagePending,
    currentUserId,
    activityRefreshScope,
    hostId,
  } = history;
  const onScreen = useOnScreen() && props.shown;
  useOnScreenHistoryRefresh({ onScreen, ticks: true, filtersOpen, history });
  const narrowed = hasActiveHistoryFilters({ ...search, sortExplicit: false });
  // Activity reorders the default list alone: a narrowed or re-sorted one
  // keeps the order the person asked for.
  const activityOrdered = !narrowed && sort === "recent";
  const searching = search.query.trim().length > 0;
  // Memoized so the id list below only changes when the page does, not on
  // every render's fresh empty array.
  const pageItems = useMemo(() => data?.items ?? [], [data]);
  const items = useOptimisticActivityHistoryItems({
    items: pageItems,
    userId: currentUserId,
    hostId,
    enabled: activityOrdered,
    refreshEnabled: activityOrdered && onScreen,
    refreshScope: activityRefreshScope,
    refetch: refetchTasks,
  });
  const rowActions = useTaskRowActions(history, items, search);
  const openTabs = useOpenTaskTabs();
  const openTaskId = useOpenTaskId();
  const botsUnderTasks = useBotsUnderTasks();

  // A phase row's `epicId` is a phase id and names no epic, so it is left out
  // of the indicators' question. The open tabs' tasks are in it whether or not
  // a page lists them, since their nested agents read the same scope.
  const indicatorEpicIds = useMemo(
    () => [
      ...new Set([
        ...items.flatMap((item) =>
          item.taskType === "epic" ? [item.epicId] : [],
        ),
        ...openTabs.keys(),
      ]),
    ],
    [items, openTabs],
  );
  // The same pull History runs on a phone, over the same query: the drawer is
  // the list the phone shows most, so it answers the same gesture.
  const scrollRef = useRef<HTMLDivElement>(null);
  const pull = usePullToRefresh({
    scrollRef,
    onRefresh: refetch,
    disabled: isPending || error !== null,
  });
  const searchInputRef = useRef<HTMLInputElement>(null);
  const openTaskRowRef = useRef<HTMLButtonElement>(null);
  const openTaskListed = items.some(
    (item) => item.taskType === "epic" && item.epicId === openTaskId,
  );
  const { shown } = props;
  // On each showing, and when the open task's row first loads or the task on
  // screen changes: a row already in view stays where it is.
  useLayoutEffect(() => {
    if (!shown || !openTaskListed) return;
    const scroller = scrollRef.current;
    const row = openTaskRowRef.current;
    if (scroller === null || row === null) return;
    const view = scroller.getBoundingClientRect();
    const box = row.getBoundingClientRect();
    if (box.top >= view.top && box.bottom <= view.bottom) return;
    scroller.scrollTop += box.top - view.top - (view.height - box.height) / 2;
  }, [shown, openTaskListed, openTaskId]);

  const openItem = (item: HistoryItem) => {
    // Same refusal as every History list: this drawer lists the same tasks,
    // and a delete confirmed there is still running while the row is here.
    if (isEpicDeleteInFlight(item.epicId)) return;
    props.onNavigate();
    // The end of the mobile "your tasks" branch of the first-task guide: it
    // asked the user to pick up where they left off, and this is them doing
    // it. Read imperatively - the drawer has no reason to re-render on the
    // guide's state, and every other row in this list is a task too.
    const guide = useFirstTaskGuideStore.getState();
    if (guide.status === "active") guide.dismiss();
    if (item.taskType === "phase") {
      activateTabIntent(
        navigate,
        openPhaseMigrationIntent({
          phaseId: item.epicId,
          name: item.title,
          focus: {
            focusedAt: undefined,
            focusArtifactId: undefined,
            focusAgentPublicId: undefined,
            focusThreadId: undefined,
            migrationSource: "phase",
          },
        }),
        undefined,
      );
      return;
    }
    // Passing the row's raw title threads it through tab creation so the
    // cold-open canvas skeleton renders the real epic title immediately.
    openEpicFromList(navigate, item.epicId, pathname, {
      title: item.title,
      source: "direct_ui",
    });
  };
  // An agent's row opens its chat itself; the sidebar over it only has to go.
  const { onNavigate } = props;
  const closeOnAgentPick = (event: MouseEvent<HTMLDivElement>): void => {
    if (!(event.target instanceof Element)) return;
    if (event.target.closest("[data-sidebar-pick]") !== null) onNavigate();
  };

  const body = (
    <TaskHistoryBody
      items={items}
      error={error}
      isPending={isPending}
      cloudPagePending={cloudPagePending}
      hostRequiresCloudToList={data?.hostRequiresCloudToList === true}
      narrowed={narrowed}
      hostId={hostId}
      refetch={refetch}
      hasNextPage={hasNextPage}
      isFetchingNextPage={isFetchingNextPage}
      fetchNextPage={fetchNextPage}
      openTabs={openTabs}
      openTaskId={openTaskId}
      openTaskRowRef={openTaskRowRef}
      sort={sort}
      now={now}
      onOpen={openItem}
      actions={rowActions.menu}
    />
  );

  return (
    <div
      // Takes the strip's free height, which its drag spacer otherwise shares.
      data-task-list-stacked=""
      data-testid="sidebar-task-history"
      className="relative mt-1 flex min-h-48 flex-1 flex-col overflow-hidden"
    >
      <div
        data-testid="sidebar-task-history-controls"
        className="flex shrink-0 items-center gap-1 px-2 pb-1"
      >
        <HistorySearchInput
          placement="picker"
          inputRef={searchInputRef}
          value={search.query}
          onChange={(query) => {
            updateSearch({ query });
          }}
          onKeyDown={ignoreKey}
          clearOnEscape={false}
          isSearching={isSearching}
          focusOnMount={false}
        />
        <EpicsSortMenu
          // Relevance means nothing without a search, and orders as Most recent.
          value={sort === "relevance" && !searching ? "recent" : sort}
          onChange={(next: HistorySortOption) => {
            updateSearch({ sort: next, sortExplicit: true });
          }}
          createdSortAvailable={createdSortAvailable}
          relevanceAvailable={searching}
          compact
          viewItems={
            <>
              <DropdownMenuCheckboxItem
                checked={botsUnderTasks}
                onCheckedChange={(checked) => {
                  writeArrangementField(
                    "sideTabView",
                    checked ? "bots" : "tabs",
                  );
                }}
              >
                Show bots and threads
              </DropdownMenuCheckboxItem>
              <DrawerGroupOptions />
            </>
          }
        />
        <FilterButton
          count={historyFilterActiveCount(search)}
          onOpen={() => {
            setFiltersOpen(true);
          }}
        />
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <PullIndicator
          pullPx={pull.pullPx}
          isArmed={pull.isArmed}
          isRefreshing={pull.isRefreshing}
        />
        <div
          ref={scrollRef}
          data-testid="mobile-nav-task-scroller"
          // `overscroll-contain` for the same reason as History's scroller: the
          // webview's own bounce would move under the pull's indicator.
          // `touch-pan-y` leaves a sideways drag to the sidebar that holds the
          // list: a scroller does not inherit its panel's.
          className={cn(
            "h-full touch-pan-y overflow-y-auto overscroll-contain",
            LIST_FADE_CLASS,
            !pull.isPulling && SETTLE_CLASS,
          )}
          style={{ transform: `translate3d(0, ${pull.pullPx}px, 0)` }}
        >
          <div
            role="presentation"
            // `pb-8` is the blank strip `LIST_FADE_CLASS` fades over, so a full
            // scroll never leaves the last row half-faded.
            className={cn(
              "flex flex-col gap-1 pb-8",
              props.surface === "strip" && "px-2",
            )}
            data-testid="mobile-nav-task-list"
            onClick={closeOnAgentPick}
          >
            <TaskHistoryScopes epicIds={indicatorEpicIds}>
              <HistoryTitleRenameContext value={rowActions.renameRoute}>
                {body}
              </HistoryTitleRenameContext>
            </TaskHistoryScopes>
          </div>
        </div>
      </div>
      <Drawer
        direction="right"
        open={filtersOpen}
        onOpenChange={setFiltersOpen}
      >
        <DrawerContent
          fullWidth
          data-testid="sidebar-task-history-filters"
          data-mobile-shell-touch-scope=""
          className="gap-0"
        >
          <div className="flex shrink-0 items-center gap-2 border-b border-border/60 px-4 py-2">
            <DrawerTitle className="min-w-0 flex-1">Filter tasks</DrawerTitle>
            <DrawerDescription className="sr-only">
              Narrow the task list
            </DrawerDescription>
            <Button
              type="button"
              variant="muted"
              size="sm"
              disabled={historyFilterActiveCount(search) === 0}
              onClick={() => {
                updateSearch(NO_FILTERS);
              }}
            >
              Clear
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setFiltersOpen(false);
              }}
            >
              Done
            </Button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-2 pb-safe-bottom">
            <EpicsFilterSections
              availableRepos={data?.availableRepos ?? NO_REPOS}
              availableWorkspaces={data?.availableWorkspaces ?? NO_WORKSPACES}
              search={search}
              onSearchChange={updateSearch}
              facets={data?.facets}
            />
          </div>
        </DrawerContent>
      </Drawer>
      <MobileHistoryDeleteSheet {...rowActions.deleteDialog} />
      <SweepWorktreesFlow {...rowActions.sweepFlow} />
    </div>
  );
}

function DrawerGroupOptions(): ReactNode {
  const directory = use(TaskEnvironmentContext);
  const groupBy = useSideTabStripStore((state) => state.groupBy);
  const setGroupBy = useSideTabStripStore((state) => state.setGroupBy);
  if (!directory?.joined.length) return null;
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuLabel>Group by</DropdownMenuLabel>
      <DropdownMenuRadioGroup
        value={groupBy === "environment" ? groupBy : "none"}
        onValueChange={(value) => {
          if (value === "none" || value === "environment") setGroupBy(value);
        }}
      >
        <DropdownMenuRadioItem value="none">None</DropdownMenuRadioItem>
        <DropdownMenuRadioItem value="environment">
          Environment
        </DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>
    </>
  );
}

interface TaskHistoryBodyProps {
  readonly items: readonly HistoryItem[];
  readonly error: Error | null;
  readonly isPending: boolean;
  readonly cloudPagePending: boolean;
  readonly hostRequiresCloudToList: boolean;
  /** A search or a filter narrows the list, so an empty one is "none match". */
  readonly narrowed: boolean;
  readonly hostId: string | null;
  readonly refetch: () => Promise<unknown>;
  readonly hasNextPage: boolean;
  readonly isFetchingNextPage: boolean;
  readonly fetchNextPage: () => void;
  readonly openTabs: ReadonlyMap<string, TaskTab>;
  readonly openTaskId: string | null;
  readonly openTaskRowRef: RefObject<HTMLButtonElement | null>;
  readonly sort: HistorySortOption;
  readonly now: number;
  readonly onOpen: (item: HistoryItem) => void;
  readonly actions: SidebarTaskRowActions;
}

function DrawerTaskRows(
  props: TaskHistoryBodyProps & { readonly directory: TaskDirectory | null },
) {
  const { directory, openTabs, openTaskId, items } = props;
  const order = useSideTabStripStore(
    (state) => state.sectionOrderByGroup.environment,
  );
  const folded = useSideTabStripStore((state) => state.foldedSectionKeys);
  const setFolded = useSideTabStripStore((state) => state.setSectionFolded);
  function renderItem(item: HistoryItem) {
    return (
      <TaskHistoryRow
        key={item.id}
        item={item}
        tab={item.taskType === "epic" ? openTabs.get(item.epicId) : undefined}
        isOpenTask={item.taskType === "epic" && item.epicId === openTaskId}
        openTaskRowRef={props.openTaskRowRef}
        sort={props.sort}
        home={
          props.narrowed && directory ? drawerHome(directory, item) : undefined
        }
        now={props.now}
        onOpen={props.onOpen}
        actions={props.actions}
      />
    );
  }
  if (!directory || props.narrowed) return items.map(renderItem);
  const buckets = new Map<string, HistoryItem[]>(
    directory.joined.map((home) => [home.id, []]),
  );
  const sections: { key: string; id: string; heading: TaskListHeading }[] =
    directory.joined.map((home) => ({
      key: home.personal && home.isDefault ? TASK_LIST_PERSONAL_ID : home.id,
      id: home.id,
      heading: {
        title: environmentLabel(home),
        kind: home.personal ? ("personal" as const) : ("team" as const),
        hostId: null,
      },
    }));
  const collapsed = new Set(folded);
  const remaining: HistoryItem[] = [];
  const shared: HistoryItem[] = [];
  for (const item of items) {
    const home = drawerHome(directory, item);
    const bucket = home ? buckets.get(home.id) : undefined;
    if (
      !bucket &&
      !item.isLocalHome &&
      !item.isPreservedOrphan &&
      item.permissionAccessType === "direct" &&
      item.ownerEnvironmentId
    )
      shared.push(item);
    else (bucket ?? remaining).push(item);
  }
  if (shared.length) {
    buckets.set(TASK_LIST_SHARED_KEY, shared);
    sections.push({
      key: TASK_LIST_SHARED_KEY,
      id: TASK_LIST_SHARED_KEY,
      heading: { title: SHARED_HEADING, kind: "shared", hostId: null },
    });
  }
  return (
    <>
      {orderSections(sections, order).map(({ id, key, heading }) => {
        const rows = buckets.get(id) ?? [];
        const closed = collapsed.has(key);
        const Icon = closed ? ChevronRight : ChevronDown;
        return (
          <Fragment key={id}>
            <Button
              type="button"
              variant="muted"
              size="xs"
              className="w-full justify-start"
              aria-expanded={!closed}
              onClick={() => setFolded(key, !closed)}
            >
              <Icon />
              <span className="min-w-0 truncate">{heading.title}</span>
              <span className="ml-auto">{rows.length}</span>
            </Button>
            {closed ? null : rows.map(renderItem)}
          </Fragment>
        );
      })}
      {remaining.map(renderItem)}
    </>
  );
}

function drawerHome(directory: TaskDirectory, item: HistoryItem) {
  if (
    item.taskType !== "epic" ||
    item.isLocalHome ||
    item.isPreservedOrphan ||
    directory.unavailableTaskIds?.has(item.epicId)
  )
    return undefined;
  // Older cloud rows have the owner but no revisioned placement.
  return (
    directory.byTask.get(item.epicId) ??
    directory.joined.find((home) => home.id === item.ownerEnvironmentId)
  );
}

function useDrawerGroups() {
  const directory = use(TaskEnvironmentContext);
  const mode = useSideTabStripStore((state) => state.groupBy);
  if (mode !== "environment" || !directory?.joined.length) return null;
  return directory;
}

/** The list's rows, or what stands in for them: an error, loading, nothing. */
function TaskHistoryBody(props: TaskHistoryBodyProps): ReactNode {
  const {
    items,
    error,
    isPending,
    cloudPagePending,
    narrowed,
    hostId,
    refetch,
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage,
  } = props;
  const grouped = useDrawerGroups();
  let body: ReactNode;
  if (error !== null) {
    body = (
      <div className="flex items-center justify-between gap-2 px-3 py-2 text-ui-sm text-muted-foreground">
        <span>Couldn&apos;t load tasks</span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid="mobile-nav-task-list-retry"
          onClick={() => {
            if (hostId !== null) redialHostForRetry(hostId);
            void refetch();
          }}
        >
          Retry
        </Button>
      </div>
    );
  } else if (isPending || cloudPagePending) {
    body = (
      <div
        className="flex flex-col gap-1 px-1"
        data-testid="mobile-nav-task-list-loading"
        aria-busy="true"
        aria-label="Loading tasks"
      >
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-10 w-full rounded-md" />
        ))}
      </div>
    );
  } else if (props.hostRequiresCloudToList) {
    // No listing was requested: no cloud verdict, and a host too old to list
    // from this device. `items` is empty because nothing was asked, so the
    // "No tasks yet" arm below would state as fact something this session has
    // no evidence for. The full explanation lives on History proper; this
    // drawer is a shortcut list, so it says only what it can stand behind.
    body = (
      <p
        className="px-3 py-2 text-ui-sm text-muted-foreground"
        data-testid="mobile-nav-task-list-host-requires-cloud"
      >
        Tasks can&apos;t be listed until your sign-in is confirmed
      </p>
    );
  } else if (items.length === 0 && (grouped === null || narrowed)) {
    body = (
      <p className="px-3 py-2 text-ui-sm text-muted-foreground">
        {narrowed ? "No tasks match" : "No tasks yet"}
      </p>
    );
  } else {
    body = (
      <>
        <DrawerTaskRows {...props} directory={grouped} />
        {hasNextPage ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="mx-auto"
            disabled={isFetchingNextPage}
            data-testid="mobile-nav-task-list-show-more"
            onClick={() => {
              fetchNextPage();
            }}
          >
            {isFetchingNextPage ? (
              <AgentSpinningDots
                variant="dots"
                className={undefined}
                testId={undefined}
                tone="muted"
              />
            ) : null}
            Show more
          </Button>
        ) : null}
      </>
    );
  }
  return body;
}

/**
 * One task's row, which opens the task or, held, its menu, and under it the
 * live agents of a task open in a tab.
 */
function TaskHistoryRow(props: {
  readonly home: TaskHome | undefined;
  readonly item: HistoryItem;
  readonly tab: TaskTab | undefined;
  readonly isOpenTask: boolean;
  readonly openTaskRowRef: RefObject<HTMLButtonElement | null>;
  readonly sort: HistorySortOption;
  readonly now: number;
  readonly onOpen: (item: HistoryItem) => void;
  readonly actions: SidebarTaskRowActions;
}): ReactNode {
  const { item, tab, isOpenTask } = props;
  const { home } = props;
  const menuRef = useRef<SwitcherRowMenuHandle>(null);
  const group = useOpenTaskAgents(tab ?? null, isOpenTask);
  // Marks show on the bot rows alone: the task's row leaves out what they say.
  const says = stripGroupSays(group);
  return (
    <div className="flex flex-col">
      <SwitcherRowMenuPress menuRef={menuRef}>
        <Button
          ref={isOpenTask ? props.openTaskRowRef : undefined}
          id={tab === undefined ? undefined : stripTaskRowId(tab.id)}
          type="button"
          variant="ghost"
          className="h-10 w-full justify-start gap-3"
          data-testid="mobile-nav-task-row"
          data-open-task={isOpenTask ? "" : undefined}
          aria-pressed={isOpenTask ? true : undefined}
          onClick={() => {
            props.onOpen(item);
          }}
        >
          {/* No default glyph on ordinary rows: every row in this list is a
              task. The leading slot holds the pin on pinned rows and the
              coloured factory tile on factories. A task's state is said as the
              desktop task row says it: an unread result by its name in bold,
              working agents by the meter, and what waits or failed by the
              pings. */}
          <span className="inline-flex shrink-0 items-center gap-1.5 empty:hidden">
            {item.isPinned ? (
              <Pin
                aria-label="Pinned"
                data-testid="mobile-nav-task-pin"
                className="size-3.5 shrink-0 fill-current text-primary"
              />
            ) : null}
            {item.taskType === "epic" && item.kind === "factory" ? (
              <FactoryBadge
                color={item.badgeColor ?? null}
                className={undefined}
              />
            ) : null}
          </span>
          <TaskRowName item={item} />
          {home ? (
            <span className="max-w-[45%] truncate text-ui-xs text-muted-foreground">
              {environmentLabel(home)}
            </span>
          ) : null}
          {item.taskType === "epic" ? (
            <>
              {says.working ? null : <TaskRowMeter epicId={item.epicId} />}
              <DrawerTaskPings epicId={item.epicId} says={says} />
            </>
          ) : null}
          {/* The time, then the provenance words: each shows whole or not
                  at all. Short of room they wrap onto a clipped second line,
                  the time first (it is last in the DOM of a reversed row), then
                  the words, which say more. */}
          <span className="flex h-[1lh] min-w-0 shrink-1000 flex-row-reverse flex-wrap items-center gap-x-3 overflow-hidden text-ui-xs">
            {/* Holds the first line, so the words too wrap away whole when
                    they do not fit beside it. Its negative margin cancels the gap
                    after it, so it takes no room. */}
            <span aria-hidden className="-ms-3 h-[1lh] w-0" />
            <DrawerRowProvenanceLabel item={item} />
            {/* The shared `updatedLabel` ("about 1 month ago") spends
                    ~100px on a secondary detail and is why titles truncated
                    mid-word. The bucketed formatter the notification rows use
                    says the same thing in a third of the width. Formatted here
                    rather than by changing `updatedLabel`, which the landing
                    list and the tray also read. */}
            <span className="shrink-0 whitespace-nowrap text-muted-foreground">
              {formatRelativeTimestamp(
                historyRowTimeMs(item, props.sort),
                props.now,
              )}
            </span>
          </span>
        </Button>
        <SidebarTaskRowMenu
          item={item}
          actions={props.actions}
          pressHandle={menuRef}
        />
      </SwitcherRowMenuPress>
      <StripAgentGroup group={group} caption={null} />
    </div>
  );
}

/**
 * A task's name, bold while a result in it is unread. The title's basis is its
 * floor: short of room the time and the provenance words give way first, the
 * marks never, and only then the title.
 */
function TaskRowName(props: { readonly item: HistoryItem }): ReactNode {
  const { item } = props;
  const indicator = useSurfaceNotificationIndicatorState(
    { epicId: item.epicId },
    null,
  );
  const unread = item.taskType === "epic" && indicator.unreadDone;
  return (
    <span
      data-testid="mobile-nav-task-name"
      data-unread={unread ? "" : undefined}
      className={cn(
        // `relative` holds the unread word, which is laid out after the whole
        // title: outside this box it would widen the list by what is cut off.
        "relative min-w-0 grow basis-[min(6rem,40%)] truncate text-left",
        unread ? UNREAD_NAME_CLASS : "font-normal",
      )}
    >
      {drawerItemDisplayTitle(item)}
      {unread ? <UnreadWord /> : null}
    </span>
  );
}

/** A task's working agents as the desktop row's meter; nothing while none works. */
function TaskRowMeter(props: { readonly epicId: string }): ReactNode {
  const agents = useSideTabLiveAgents(props.epicId);
  if (agents.turn + agents.background === 0) return null;
  return <SideTabMeter agents={agents} attention={null} size="row" />;
}

function ignoreKey(): void {}

/** Every filter off; the search text and the sort stay. */
const NO_FILTERS: HistorySearchPatch = {
  taskKinds: [],
  labelNames: [],
  environmentIds: [],
  ownershipScopes: [],
  repos: [],
  workspaces: [],
  chatHosts: [],
};

/** Opens the filters, and says how many narrow the list while any does. */
function FilterButton(props: {
  readonly count: number;
  readonly onOpen: () => void;
}): ReactNode {
  const { count } = props;
  return (
    <Button
      type="button"
      variant="muted"
      size="icon-sm"
      aria-label={count === 0 ? "Filter" : `Filter, ${String(count)} applied`}
      aria-haspopup="dialog"
      data-testid="sidebar-task-history-filter"
      data-filtered={count > 0 ? "" : undefined}
      className="relative overflow-visible"
      onClick={props.onOpen}
    >
      <SlidersHorizontal className="size-4" />
      {count > 0 ? (
        <span
          aria-hidden
          className="absolute -top-0.5 -right-0.5 inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-primary px-0.5 text-badge leading-none text-primary-foreground"
        >
          {count}
        </span>
      ) : null}
    </Button>
  );
}

/** The task the window shows, `null` outside a task. */
function useOpenTaskId(): string | null {
  const tabId = useTabsStore((state) => {
    const focused = selectHostFocusedRef(state);
    return focused?.kind === "epic" ? focused.id : null;
  });
  return useEpicCanvasStore((state) =>
    tabId === null ? null : (state.tabsById[tabId]?.epicId ?? null),
  );
}

/** The window's open task tabs by task, the one in front first among a task's several. */
function useOpenTaskTabs(): ReadonlyMap<string, TaskTab> {
  const tabs = useHeaderTabs();
  const focusedTabId = useTabsStore((state) => {
    const focused = selectHostFocusedRef(state);
    return focused?.kind === "epic" ? focused.id : null;
  });
  return useMemo(() => {
    const byTask = new Map<string, TaskTab>();
    for (const tab of tabs) {
      if (tab.kind !== "epic") continue;
      if (!byTask.has(tab.epicId) || tab.id === focusedTabId) {
        byTask.set(tab.epicId, tab);
      }
    }
    return byTask;
  }, [tabs, focusedTabId]);
}

type TaskTab = Extract<HeaderTab, { readonly kind: "epic" }>;

/**
 * An open task's live agents, nested under its row as the strip nests them.
 * The task on screen lists them all. Any other lists only those waiting on
 * the person, whatever was expanded elsewhere: a row here has no chevron to
 * fold it again.
 */
function useOpenTaskAgents(
  tab: TaskTab | null,
  active: boolean,
): StripTaskGroup | null {
  const group = useStripTaskGroup(tab, active, null, "never");
  return useMemo((): StripTaskGroup | null => {
    if (group === null || active) return group;
    const waiting = group.rows.filter((row) => row.agent.status === "waiting");
    return {
      ...group,
      rows: waiting,
      // What "Show N more" holds back is waiting too only past a full page of
      // waiting rows.
      more: waiting.length === group.rows.length ? group.more : 0,
      disclosure: null,
      says: {
        needsYou: group.says.needsYou,
        needsYouSaid: waiting.length > 0,
        failed: failuresDrawnIn(waiting),
        working: false,
      },
    };
  }, [group, active]);
}

/**
 * What the rows and their nested agents read: the notification state of the
 * tasks on screen, the prompts waiting on the person by task, and the word
 * that this list nests agents wherever it is drawn.
 */
function TaskHistoryScopes(props: {
  readonly epicIds: readonly string[];
  readonly children: ReactNode;
}): ReactNode {
  const headerItemIds = useHeaderStripItemIds();
  const layoutItems = useTabsStore((state) => state.items);
  const tabs = useHeaderTabs();
  const source = useMemo(
    () => ({ headerItemIds, layoutItems, tabs }),
    [headerItemIds, layoutItems, tabs],
  );
  return (
    <DrawerTaskIndicatorsScope epicIds={props.epicIds}>
      <LiveAgentsListedContext value>
        <StripNeedsYouScope controller={source}>
          {props.children}
        </StripNeedsYouScope>
      </LiveAgentsListedContext>
    </DrawerTaskIndicatorsScope>
  );
}
