import { useCallback, useState, type ReactNode, type RefObject } from "react";
import { HistoryFilterChips } from "@/components/epics/history-filter-chips";
import { HistoryFilterDrawer } from "@/components/epics/history-filter-drawer";
import { HistoryFilterList } from "@/components/epics/history-filter-list";
import { useHistoryFilterSections } from "@/components/epics/history-filter-sections";
import {
  HistoryKindNote,
  HistoryKindRows,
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
import { HistorySelectionBar } from "@/components/epics/history-selection-bar";
import type { HistoryTaskControlsProps } from "@/components/epics/history-task-controls";
import { HistoryToolbar } from "@/components/epics/history-toolbar";
import { useHistoryKindView } from "@/components/epics/use-history-kind-view";
import { useOrganization } from "@/hooks/organization/organization-context";
import { useOrganizationHistoryFacetsQuery } from "@/hooks/organization/use-organization-history-facets-query";
import {
  CLEARED_HISTORY_FILTERS,
  clearableHistoryFilterCount,
  historyQueryPatch,
} from "@/lib/history-search";
import { cn } from "@/lib/utils";

/**
 * History's own page and dialog on a wide window: filters in a sidebar, or in
 * a drawer where the frame is narrow, and one list of results beside them.
 */
export function HistoryPageLayout(props: {
  readonly className: string | undefined;
  readonly searchBox: HistorySearchBoxProps;
  readonly controls: HistoryTaskControlsProps;
  readonly taskList: ReactNode;
  /** The loaded tasks, for a screen reader, or null when that is not known. */
  readonly taskCount: string | null;
  /** Whether reading again could complete a list that may be missing tasks. */
  readonly retryCompletesList: boolean;
  readonly messageHits: HistoryMessageHitsInputs;
  /** The scroller: arrow keys walk the results in its DOM order. */
  readonly rowsScopeRef: RefObject<HTMLDivElement | null>;
}): ReactNode {
  const { controls, rowsScopeRef, searchBox } = props;
  const { onSearchChange, search, selection } = controls;
  const { onRefetch } = controls.refresh;
  const { inputRef } = searchBox;
  const [frame, setFrame] = useState<HTMLElement | null>(null);
  const sections = useHistoryFilterSections({
    visible: controls.filters.visible === true,
    search,
    onSearchChange,
    facets: controls.facets,
    availableRepos: controls.availableRepos,
    availableWorkspaces: controls.availableWorkspaces,
  });
  const kinds = useHistoryKindView({ search, onSearchChange });
  const organization = useOrganization();
  const filterCounts = useOrganizationHistoryFacetsQuery(organization);
  const filterCountsRead = organization?.supported === true;
  const { refetch: refetchFilterCounts } = filterCounts;
  const refresh = useCallback(async () => {
    await Promise.all([
      onRefetch(),
      filterCountsRead ? refetchFilterCounts() : null,
    ]);
  }, [filterCountsRead, onRefetch, refetchFilterCounts]);
  const filterCount = clearableHistoryFilterCount(search);
  const clearFilters = (): void => onSearchChange(CLEARED_HISTORY_FILTERS);
  const focusSearch = (): void => inputRef.current?.focus();
  return (
    <section
      ref={setFrame}
      data-testid="history-frame"
      className={cn(
        "@container/history relative flex min-h-0 w-full flex-1 overflow-hidden",
        props.className,
      )}
    >
      <aside
        aria-label="Filters"
        className="hidden w-[27%] max-w-60 shrink-0 flex-col gap-4 overflow-y-auto border-r bg-foreground/3 px-2 py-3 @min-[860px]/history:flex"
      >
        {kinds === null ? null : <HistoryKindRows view={kinds} />}
        {sections.length === 0 ? null : (
          <div className="flex flex-col gap-2 border-t pt-3 first:border-t-0 first:pt-0">
            <h2 className="px-2 text-ui-sm font-semibold">Filter by</h2>
            <HistoryFilterList
              sections={sections}
              place={{ kind: "beside", frame }}
            />
          </div>
        )}
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 flex-col gap-2.5 px-5 pt-3.5 pb-2.5">
          <HistoryToolbar
            searchInput={
              <HistorySearchInput
                {...searchBox}
                placement="results"
                onChange={(next) =>
                  onSearchChange(historyQueryPatch(search, next))
                }
              />
            }
            searching={search.query.trim().length > 0}
            sort={controls.sort}
            onSortChange={controls.onSortChange}
            createdSortAvailable={controls.createdSortAvailable}
            more={{
              onSelectTasks:
                selection.kind === "idle" ? selection.onStart : null,
              canSelect: selection.canSelect,
              onRefresh: refresh,
              canRefresh: controls.refresh.hostId !== null,
              isFetching: controls.refresh.isFetching,
            }}
          />
          <div className="flex flex-wrap items-center gap-2 @min-[860px]/history:hidden">
            {kinds === null ? null : <HistoryKindSegments view={kinds} />}
            {sections.length === 0 ? null : (
              <HistoryFilterDrawer
                onVisibilityChange={controls.filters.onVisibilityChange}
                frame={frame}
                sections={sections}
                count={filterCount}
                onClear={clearFilters}
              />
            )}
            {kinds === null ? null : <HistoryKindNote view={kinds} />}
          </div>
          {selection.kind === "active" ? (
            <HistorySelectionBar {...selection} />
          ) : null}
          {filterCount === 0 ? null : (
            <HistoryFilterChips
              sections={sections}
              onClear={clearFilters}
              onFocusSearch={focusSearch}
            />
          )}
        </div>
        <div
          ref={rowsScopeRef}
          data-history-scroll=""
          className="min-h-0 flex-1 overflow-y-auto px-5 pb-10"
        >
          <p role="status" className="sr-only">
            {props.taskCount}
          </p>
          <HistoryListRemediesContext
            value={{
              noMatches: historyNoMatches(search),
              onApply: (patch) => {
                onSearchChange(patch);
                focusSearch();
              },
              onRetry: props.retryCompletesList ? () => void refresh() : null,
              isRetrying: controls.refresh.isFetching,
            }}
          >
            {props.taskList}
          </HistoryListRemediesContext>
          {selection.kind === "active" ? null : (
            <HistoryMessageHits {...props.messageHits} />
          )}
        </div>
      </div>
    </section>
  );
}
