import {
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { SlidersHorizontal } from "lucide-react";
import { useHistoryFilterSections } from "@/components/epics/history-filter-sections";
import {
  HistoryKindNote,
  HistoryKindSegments,
} from "@/components/epics/history-kind-view";
import {
  HistoryListRemediesContext,
  historyNoMatches,
} from "@/components/epics/history-list-remedies";
import {
  HistoryMessageHits,
  type HistoryMessageHitsInputs,
} from "@/components/epics/history-message-hits";
import {
  HistorySearchInput,
  type HistorySearchBoxProps,
} from "@/components/epics/history-search-input";
import type { HistoryTaskControlsProps } from "@/components/epics/history-task-controls";
import { MobileHistoryFilterChips } from "@/components/epics/mobile/mobile-history-filter-chips";
import { MobileHistoryFilterSheet } from "@/components/epics/mobile/mobile-history-filter-sheet";
import { MobileHistoryHeaderMenu } from "@/components/epics/mobile/mobile-history-header-menu";
import {
  MobileHistoryList,
  type MobileHistoryListProps,
} from "@/components/epics/mobile/mobile-history-list";
import {
  MobileHistorySelectionBar,
  MobileHistorySelectionHeader,
} from "@/components/epics/mobile/mobile-history-selection";
import { isHistoryKnownEmpty } from "@/components/epics/mobile/is-history-known-empty";
import { useHistoryKindView } from "@/components/epics/use-history-kind-view";
import "@/components/layout/shell/mobile-shell-touch-targets.css";
import { Button } from "@/components/ui/button";
import {
  CLEARED_HISTORY_FILTERS,
  clearableHistoryFilterCount,
  historyQueryPatch,
  type HistorySearchPatch,
  type HistorySearchState,
} from "@/lib/history-search";
import { cn } from "@/lib/utils";
import type { HistoryHeaderPlace } from "@/stores/layout/mobile-header-store";

/** The search field and its Clear, at the size a finger needs. */
const TOUCH_FIELD_CLASS =
  "[&_[data-slot=input-group]]:h-auto [&_[data-slot=input-group-control]]:h-[44px] [&_[data-slot=input-group-addon]_button]:min-w-[44px]";

const NO_LABELS: ReadonlyArray<string> = [];

export interface MobileHistoryProps extends Omit<
  MobileHistoryListProps,
  "endsAtScreenEdge" | "filteredLabels" | "messages" | "query"
> {
  readonly searchBox: HistorySearchBoxProps;
  /** Null where History shows no message results. */
  readonly messageHits: HistoryMessageHitsInputs | null;
  readonly controls: HistoryTaskControlsProps;
  /** Whether reading the list again could bring missing tasks back. */
  readonly retryCompletesList: boolean;
  /** Whose header carries the "⋯": the page's, or the modal's. */
  readonly headerPlace: HistoryHeaderPlace;
}

/**
 * History on a phone: search, the kinds and one row of filters over the list,
 * everything else a filter can be in a sheet, and while tasks are being picked
 * a count on top and what to do with them at the bottom.
 */
export function MobileHistory(props: MobileHistoryProps): ReactNode {
  const {
    searchBox,
    controls,
    headerPlace,
    messageHits,
    retryCompletesList,
    ...list
  } = props;
  const { search, onSearchChange, selection, refresh } = controls;
  const [filtersOpen, setFiltersOpen] = useState(false);
  const sections = useHistoryFilterSections({
    visible: controls.filters.visible === true,
    search,
    onSearchChange,
    facets: controls.facets,
    availableRepos: controls.availableRepos,
    availableWorkspaces: controls.availableWorkspaces,
  });
  const searching = search.query.trim().length > 0;
  const hasFilters = clearableHistoryFilterCount(search) > 0;
  const picking = selection.kind === "active";
  const sheetOpen = filtersOpen && !picking;
  const { onVisibilityChange } = controls.filters;
  useEffect(() => {
    onVisibilityChange?.(sheetOpen);
    return () => onVisibilityChange?.(false);
  }, [onVisibilityChange, sheetOpen]);
  const pressedWhilePicking = useRef<boolean | null>(null);
  const handlePointerDownCapture = () => {
    pressedWhilePicking.current = picking;
  };
  const handlePointerCancelCapture = () => {
    pressedWhilePicking.current = null;
  };
  // A hold that starts picking moves the list under the finger, so its click
  // can land on whatever came to stand there: another row, a button, or the
  // held row's own checkbox.
  const handleClickCapture = (event: MouseEvent<HTMLElement>) => {
    // A key or a screen reader pressed it, which no hold comes before.
    if (event.detail === 0) return;
    const pressed = pressedWhilePicking.current;
    pressedWhilePicking.current = null;
    if (pressed === null || pressed === picking) return;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div
      data-mobile-shell-touch-scope=""
      onPointerDownCapture={handlePointerDownCapture}
      onPointerCancelCapture={handlePointerCancelCapture}
      onClickCapture={handleClickCapture}
      className="flex min-h-0 w-full flex-1 flex-col px-4 pt-4"
    >
      <MobileHistoryHeaderMenu
        place={headerPlace}
        onSelect={picking ? null : selection.onStart}
        canSelect={selection.canSelect}
        onRefresh={() => void refresh.onRefetch()}
        canRefresh={!refresh.isFetching && refresh.hostId !== null}
      />
      {picking ? (
        <MobileHistorySelectionHeader selection={selection} />
      ) : (
        <SearchAndKinds
          searchBox={searchBox}
          search={search}
          onSearchChange={onSearchChange}
          onOpenFilters={() => setFiltersOpen(true)}
        />
      )}
      <MobileHistoryFilterChips sections={sections} onlyOn={picking} />
      <HistoryListRemediesContext
        value={{
          noMatches: historyNoMatches(search),
          onApply: onSearchChange,
          onRetry: retryCompletesList ? list.onRetry : null,
          isRetrying: refresh.isFetching,
        }}
      >
        <MobileHistoryList
          {...list}
          filteredLabels={search.labelNames ?? NO_LABELS}
          query={search.query}
          messages={
            picking || messageHits === null ? null : (
              // Its own rows are sized for a mouse.
              <div className="px-1 [&_li_button]:min-h-[44px]">
                <HistoryMessageHits {...messageHits} />
              </div>
            )
          }
          endsAtScreenEdge={!picking}
        />
      </HistoryListRemediesContext>
      {picking ? <MobileHistorySelectionBar selection={selection} /> : null}
      <MobileHistoryFilterSheet
        open={sheetOpen}
        onOpenChange={setFiltersOpen}
        sections={sections}
        hasFilters={hasFilters}
        onClearFilters={() => onSearchChange(CLEARED_HISTORY_FILTERS)}
        // Relevance means nothing without a search, and orders as Most recent.
        sort={
          controls.sort === "relevance" && !searching ? "recent" : controls.sort
        }
        onSortChange={controls.onSortChange}
        createdSortAvailable={controls.createdSortAvailable}
        hasQuery={searching}
        noMatches={isHistoryKnownEmpty(list)}
      />
    </div>
  );
}

/** What stands over the list while nothing is being picked. */
function SearchAndKinds(props: {
  readonly searchBox: HistorySearchBoxProps;
  readonly search: HistorySearchState;
  readonly onSearchChange: (patch: HistorySearchPatch) => void;
  readonly onOpenFilters: () => void;
}): ReactNode {
  const { search, onSearchChange } = props;
  const kinds = useHistoryKindView({ search, onSearchChange });
  const filterCount = clearableHistoryFilterCount(search);
  return (
    <>
      <div
        className={cn("flex shrink-0 items-center gap-2", TOUCH_FIELD_CLASS)}
      >
        <HistorySearchInput
          {...props.searchBox}
          placement="results"
          onChange={(next) => onSearchChange(historyQueryPatch(search, next))}
        />
        <FiltersButton count={filterCount} onClick={props.onOpenFilters} />
      </div>
      {kinds === null && filterCount === 0 ? null : (
        <div className="flex min-h-[44px] shrink-0 items-center gap-2">
          {kinds === null ? null : <HistoryKindSegments view={kinds} />}
          {filterCount === 0 ? null : (
            <Button
              variant="muted"
              size="sm"
              className="ms-auto"
              onClick={() => onSearchChange(CLEARED_HISTORY_FILTERS)}
            >
              Clear filters
            </Button>
          )}
        </div>
      )}
      {kinds === null ? null : <HistoryKindNote view={kinds} />}
    </>
  );
}

function FiltersButton(props: {
  readonly count: number;
  readonly onClick: () => void;
}): ReactNode {
  return (
    <span className="relative shrink-0">
      <Button
        variant="muted"
        size="icon-touch"
        className="min-h-[44px] min-w-[44px]"
        aria-label={
          props.count === 0 ? "Filters" : `Filters, ${props.count} on`
        }
        aria-haspopup="dialog"
        onClick={props.onClick}
      >
        <SlidersHorizontal />
      </Button>
      {props.count === 0 ? null : (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-0.5 right-0 min-w-4 rounded-full bg-foreground px-1 text-center text-overline leading-4 font-semibold text-background"
        >
          {props.count}
        </span>
      )}
    </span>
  );
}
