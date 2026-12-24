import { historyCoverageIsReduced } from "@/lib/history-composition/compose-history-page";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { ArrowDown, RefreshCwIcon } from "lucide-react";
import {
  type HistoryItem,
  type HistorySortOption,
} from "@/components/home/data/home-page.data";
import type { ListTasksCompleteness } from "@traycer/protocol/host/epic/unary-schemas";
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
import { MobileHistoryRow } from "@/components/epics/mobile/mobile-history-row";
import {
  PULL_INDICATOR_REST_PX,
  usePullToRefresh,
} from "@/components/epics/mobile/use-pull-to-refresh";
import { groupHistoryRows } from "@/components/epics/history-date-groups";
import { historyPinnedFoldLabel } from "@/components/epics/history-pinned-fold";
import { Button } from "@/components/ui/button";
import { useSampledNow } from "@/lib/relative-time";
import { cn } from "@/lib/utils";

/** Matches the row settle, so the surface and its rows share one motion. */
export const SETTLE_CLASS = "transition-transform duration-220";

export interface MobileHistoryListProps {
  readonly sort: HistorySortOption;
  readonly filteredLabels: ReadonlyArray<string>;
  readonly query: string;
  /** Pinned tasks are folded: nothing is searched, filtered or being picked. */
  readonly foldsPinned: boolean;
  readonly error: Error | null;
  readonly isPending: boolean;
  /**
   * Nothing was asked for: no cloud verdict, and a host that cannot list
   * locally. Must be checked ahead of `isPending` - a query that never ran
   * reports `pending` forever, so the spinner below is this state's false
   * positive rather than a load.
   */
  readonly hostRequiresCloudToList: boolean;
  readonly isFetching: boolean;
  readonly hasActiveFilters: boolean;
  readonly chatHostFilterUnsupported: boolean;
  readonly filterUnsupported: UnsupportedHistoryFilterReason | null;
  readonly items: ReadonlyArray<HistoryItem>;
  readonly completeness: ListTasksCompleteness | null;
  readonly cloudPagePending: boolean;
  readonly onRetry: () => void;
  readonly selectionMode: boolean;
  readonly selectedIds: ReadonlySet<string>;
  readonly onToggleSelection: (id: string) => void;
  readonly onRequestDelete: (ids: ReadonlyArray<string>) => void;
  readonly onSetPinned: (epicId: string, pinned: boolean) => void;
  readonly pendingSetPinnedEpicIds: ReadonlySet<string>;
  /** The tasks the person's tabs show. */
  readonly openEpicIds: ReadonlySet<string>;
  readonly hasNextPage: boolean;
  readonly isFetchingNextPage: boolean;
  readonly isBulkSelectionPending: boolean;
  readonly onLoadMore: () => void;
  readonly onOpenItem: (item: HistoryItem) => void;
  readonly onRefresh: () => Promise<unknown>;
  /** What the search found in messages, under the tasks. */
  readonly messages: ReactNode;
  /** False while a bar below the list clears the home indicator for it. */
  readonly endsAtScreenEdge: boolean;
}

/**
 * The task list as it renders on a phone.
 *
 * A separate body rather than a responsive variant of the desktop one: every
 * per-row affordance desktop reveals on hover has no touch equivalent, so the
 * mobile row strips back to two lines and puts the actions behind a swipe
 * instead. Sharing one component would mean every row rendering both
 * sets of chrome and hiding one of them, which is how a list ends up slow and
 * ambiguous at once.
 *
 * This body owns the scroll container - the desktop one is handed a scroller by
 * the panel - because pull-to-refresh has to attach a non-passive listener to
 * the exact element whose scroll position gates the gesture.
 *
 * Only one row's tray may be open, and that rule lives here. A row cannot
 * enforce it (it does not know its siblings) and the panel should not have to
 * (the tray is not part of the list's data). Scrolling closes it, matching
 * every platform list where the tray is a transient state rather than a mode.
 */
export function MobileHistoryList(props: MobileHistoryListProps): ReactNode {
  const {
    sort,
    filteredLabels,
    query,
    foldsPinned,
    error,
    isPending,
    hostRequiresCloudToList,
    isFetching,
    hasActiveFilters,
    chatHostFilterUnsupported,
    filterUnsupported,
    items,
    completeness,
    cloudPagePending,
    onRetry,
    selectionMode,
    selectedIds,
    onToggleSelection,
    onRequestDelete,
    onSetPinned,
    pendingSetPinnedEpicIds,
    openEpicIds,
    hasNextPage,
    isFetchingNextPage,
    isBulkSelectionPending,
    onLoadMore,
    onOpenItem,
    onRefresh,
    messages,
    endsAtScreenEdge,
  } = props;

  const scrollRef = useRef<HTMLDivElement>(null);
  useFocusedFieldInView(scrollRef);
  const [openTrayEpicId, setOpenTrayEpicId] = useState<string | null>(null);

  const handleTrayOpenChange = useCallback((epicId: string, open: boolean) => {
    setOpenTrayEpicId((current) => {
      if (open) return epicId;
      return current === epicId ? null : current;
    });
  }, []);

  // Selection mode replaces what a touch on a row means, so a tray left open
  // from before it was entered would be an action the row can no longer
  // reach. Derived at render rather than reset in an effect: the tray is
  // simply never open while selection mode holds, and the stored id survives
  // only as far as the next explicit open.
  const visibleTrayEpicId = selectionMode ? null : openTrayEpicId;

  const pull = usePullToRefresh({
    scrollRef,
    onRefresh,
    // Nothing to refresh into: the first load has its own skeleton, and the
    // error state has an explicit Retry.
    disabled: isPending || error !== null,
  });

  const handleScroll = useCallback(() => {
    setOpenTrayEpicId((current) => (current === null ? current : null));
  }, []);

  return (
    // Wider than the page's own margins by what a row pads itself with, so its
    // text lines up with the search above and its tray reaches further out.
    <div className="relative -mx-2 min-h-0 flex-1 overflow-hidden">
      <PullIndicator
        pullPx={pull.pullPx}
        isArmed={pull.isArmed}
        isRefreshing={pull.isRefreshing}
      />
      <div
        ref={scrollRef}
        data-testid="mobile-history-scroller"
        // `overscroll-contain` stops the webview bouncing the whole surface
        // when the pull runs past the top of the content, which would otherwise
        // move underneath the indicator this gesture is already animating.
        //
        // The bottom floor is two things at once: 2.5rem is the breathing room
        // under the last row, and the inset term is the home indicator's
        // clearance where that is larger. `max()` and not a sum - the padding
        // already clears the indicator on every device that has one, and
        // stacking them would open a visible gap for no reason.
        className={cn(
          "h-full overflow-y-auto overscroll-contain",
          endsAtScreenEdge
            ? "pb-[max(2.5rem,var(--safe-area-inset-bottom))]"
            : "pb-4",
          !pull.isPulling && SETTLE_CLASS,
        )}
        style={{ transform: `translate3d(0, ${pull.pullPx}px, 0)` }}
        onScroll={handleScroll}
      >
        <MobileHistoryListBody
          sort={sort}
          filteredLabels={filteredLabels}
          query={query}
          foldsPinned={foldsPinned}
          error={error}
          isPending={isPending}
          hostRequiresCloudToList={hostRequiresCloudToList}
          isFetching={isFetching}
          hasActiveFilters={hasActiveFilters}
          chatHostFilterUnsupported={chatHostFilterUnsupported}
          filterUnsupported={filterUnsupported}
          items={items}
          completeness={completeness}
          cloudPagePending={cloudPagePending}
          onRetry={onRetry}
          selectionMode={selectionMode}
          selectedIds={selectedIds}
          openTrayEpicId={visibleTrayEpicId}
          onTrayOpenChange={handleTrayOpenChange}
          onToggleSelection={onToggleSelection}
          onRequestDelete={onRequestDelete}
          onSetPinned={onSetPinned}
          pendingSetPinnedEpicIds={pendingSetPinnedEpicIds}
          openEpicIds={openEpicIds}
          hasNextPage={hasNextPage}
          isFetchingNextPage={isFetchingNextPage}
          isBulkSelectionPending={isBulkSelectionPending}
          onLoadMore={onLoadMore}
          onOpenItem={onOpenItem}
        />
        {messages}
      </div>
    </div>
  );
}

/**
 * Scrolls the title being renamed back into view as the list loses height to
 * the keyboard, which comes up only after the field has focus.
 */
function useFocusedFieldInView(
  scrollRef: RefObject<HTMLDivElement | null>,
): void {
  useEffect(() => {
    const scroller = scrollRef.current;
    if (scroller === null) return;
    const observer = new ResizeObserver(() => {
      const field = document.activeElement;
      if (field instanceof HTMLInputElement && scroller.contains(field)) {
        field.scrollIntoView({ block: "nearest" });
      }
    });
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [scrollRef]);
}

/**
 * The pull affordance, parked behind the list and revealed by the gap the list
 * leaves as it travels. It reports three things in order - that the gesture is
 * being read, that releasing now would refresh, and that the refresh is running
 * - so the user never has to guess which of them is true.
 */
export function PullIndicator(props: {
  readonly pullPx: number;
  readonly isArmed: boolean;
  readonly isRefreshing: boolean;
}): ReactNode {
  if (props.pullPx <= 0) return null;
  return (
    <div
      className="pointer-events-none absolute inset-x-0 top-0 flex items-end justify-center overflow-hidden text-muted-foreground"
      style={{ height: `${props.pullPx}px` }}
      data-testid="mobile-history-pull-indicator"
      data-armed={props.isArmed ? "true" : undefined}
      aria-hidden="true"
    >
      {/* Sized to where the surface stands once the pull arms, so the glyph is
          fully revealed exactly when releasing would refresh. */}
      <span
        className="flex items-center justify-center"
        style={{ height: `${PULL_INDICATOR_REST_PX}px` }}
      >
        {props.isRefreshing ? (
          <RefreshCwIcon className="size-4 animate-spin" />
        ) : (
          <ArrowDown
            className={cn(
              "size-4 transition-transform duration-150",
              props.isArmed && "rotate-180",
            )}
            style={{
              // Fades in with the pull so the affordance appears as it is
              // earned rather than snapping in on the first pixel.
              opacity: Math.min(1, props.pullPx / PULL_INDICATOR_REST_PX),
            }}
          />
        )}
      </span>
    </div>
  );
}

interface MobileHistoryListBodyProps {
  readonly sort: HistorySortOption;
  readonly filteredLabels: ReadonlyArray<string>;
  readonly query: string;
  readonly foldsPinned: boolean;
  readonly error: Error | null;
  readonly isPending: boolean;
  readonly hostRequiresCloudToList: boolean;
  readonly isFetching: boolean;
  readonly hasActiveFilters: boolean;
  readonly chatHostFilterUnsupported: boolean;
  readonly filterUnsupported: UnsupportedHistoryFilterReason | null;
  readonly items: ReadonlyArray<HistoryItem>;
  readonly completeness: ListTasksCompleteness | null;
  readonly cloudPagePending: boolean;
  readonly onRetry: () => void;
  readonly selectionMode: boolean;
  readonly selectedIds: ReadonlySet<string>;
  readonly openTrayEpicId: string | null;
  readonly onTrayOpenChange: (epicId: string, open: boolean) => void;
  readonly onToggleSelection: (id: string) => void;
  readonly onRequestDelete: (ids: ReadonlyArray<string>) => void;
  readonly onSetPinned: (epicId: string, pinned: boolean) => void;
  readonly pendingSetPinnedEpicIds: ReadonlySet<string>;
  readonly openEpicIds: ReadonlySet<string>;
  readonly hasNextPage: boolean;
  readonly isFetchingNextPage: boolean;
  readonly isBulkSelectionPending: boolean;
  readonly onLoadMore: () => void;
  readonly onOpenItem: (item: HistoryItem) => void;
}

function MobileHistoryListBody(props: MobileHistoryListBodyProps): ReactNode {
  if (props.error !== null) {
    return <EpicsListError error={props.error} onRetry={props.onRetry} />;
  }
  if (props.hostRequiresCloudToList) {
    return <EpicsListHostRequiresCloudToList />;
  }
  if (props.isPending) {
    return <EpicsListLoading />;
  }
  // Ahead of every other empty state: the rows were WITHHELD, not absent, and
  // "No tasks yet" would be an outright false statement about the account.
  if (props.chatHostFilterUnsupported) {
    return <EpicsListChatHostFilterUnsupported />;
  }
  if (props.filterUnsupported !== null) {
    return <EpicsListFilterUnsupported reason={props.filterUnsupported} />;
  }
  // Every "there are no rows" reading, decided once for both responsive bodies
  // in `EpicsListNoRows` - the same rules as the desktop panel by construction.
  if (props.items.length === 0) {
    return (
      <EpicsListNoRows
        cloudPagePending={props.cloudPagePending}
        cloudPageUnavailable={props.completeness?.cloudPage === "unavailable"}
        hasActiveFilters={props.hasActiveFilters}
        isFetching={props.isFetching}
        onRetry={props.onRetry}
        hasNextPage={props.hasNextPage}
        isFetchingNextPage={props.isFetchingNextPage}
        isBulkSelectionPending={props.isBulkSelectionPending}
        onLoadMore={props.onLoadMore}
      />
    );
  }
  return (
    <>
      {historyCoverageIsReduced(props.completeness) ? (
        <div className="px-2">
          <EpicsListReducedCoverage />
        </div>
      ) : null}
      <MobileHistoryGroups {...props} />
      <EpicsListShowMore
        hasNextPage={props.hasNextPage}
        isFetchingNextPage={props.isFetchingNextPage}
        isBulkSelectionPending={props.isBulkSelectionPending}
        onLoadMore={props.onLoadMore}
      />
    </>
  );
}

/** How many pinned tasks show while they are folded. */
const PINNED_SHOWN = 2;

/**
 * The rows under their headings. Tasks the server deleted come first and
 * apart, as on desktop: only edits it never received remain of them.
 *
 * The rest are one flat list rather than one per group: a task that moves to
 * another group (pinned, or active again) keeps its row, with its open menu or
 * the title being typed.
 */
function MobileHistoryGroups(props: MobileHistoryListBodyProps): ReactNode {
  const { items, sort, selectionMode, openTrayEpicId, onTrayOpenChange } =
    props;
  const now = useSampledNow();
  const [pinnedUnfolded, setPinnedUnfolded] = useState(false);
  // The row whose tray or menu was opened last. It is not folded away under the
  // person, who may be renaming it or answering its delete.
  const [actedEpicId, setActedEpicId] = useState<string | null>(null);
  const handleTrayOpenChange = useCallback(
    (epicId: string, open: boolean) => {
      if (open) setActedEpicId(epicId);
      onTrayOpenChange(epicId, open);
    },
    [onTrayOpenChange],
  );
  const changePinnedFold = (unfolded: boolean) => {
    setPinnedUnfolded(unfolded);
    setActedEpicId(null);
    if (openTrayEpicId !== null) onTrayOpenChange(openTrayEpicId, false);
  };
  const preserved = items.filter((item) => item.isPreservedOrphan === true);
  const ordinary = items.filter((item) => item.isPreservedOrphan !== true);
  const groups = groupHistoryRows(ordinary, sort, now);
  const row = (item: HistoryItem) => (
    <MobileHistoryRow
      key={item.id}
      item={item}
      sort={sort}
      filteredLabels={props.filteredLabels}
      query={props.query}
      selectionMode={selectionMode}
      isSelected={props.selectedIds.has(item.epicId)}
      isOpen={props.openEpicIds.has(item.epicId)}
      isTrayOpen={openTrayEpicId === item.epicId}
      isPinPending={props.pendingSetPinnedEpicIds.has(item.epicId)}
      onTrayOpenChange={handleTrayOpenChange}
      onMenuOpen={setActedEpicId}
      onToggleSelection={props.onToggleSelection}
      onRequestDelete={props.onRequestDelete}
      onSetPinned={props.onSetPinned}
      onOpen={props.onOpenItem}
    />
  );
  return (
    <>
      {preserved.length === 0 ? null : (
        <section data-testid="epics-list-preserved-section">
          <h2 className="px-2 py-2 text-ui-xs font-medium text-destructive pointer-coarse:touch-chrome">
            Deleted &mdash; unsynced edits kept
          </h2>
          <ul>{preserved.map(row)}</ul>
        </section>
      )}
      <ul data-testid="epics-list-rows">
        {groups.flatMap((group) => {
          const folds =
            props.foldsPinned &&
            group.key === "pinned" &&
            group.items.length > PINNED_SHOWN;
          const shown =
            folds && !pinnedUnfolded
              ? group.items.filter(
                  (item, index) =>
                    index < PINNED_SHOWN || item.epicId === actedEpicId,
                )
              : group.items;
          const unfolded = shown.length === group.items.length;
          return [
            <li
              key={`group:${group.key}`}
              className={cn(
                "sticky top-0 z-10 flex items-center justify-between gap-2 bg-[var(--history-surface,var(--canvas))] px-2 pointer-coarse:touch-chrome",
                folds ? "min-h-[44px]" : "min-h-9",
              )}
            >
              <h2 className="text-ui-xs font-medium text-muted-foreground">
                {group.label}
              </h2>
              {folds ? (
                <Button
                  variant="muted"
                  size="xs"
                  aria-expanded={unfolded}
                  onClick={() => changePinnedFold(!unfolded)}
                >
                  {historyPinnedFoldLabel({
                    unfolded,
                    items: ordinary,
                    hasNextPage: props.hasNextPage,
                  })}
                </Button>
              ) : null}
            </li>,
            ...shown.map(row),
          ];
        })}
      </ul>
    </>
  );
}
