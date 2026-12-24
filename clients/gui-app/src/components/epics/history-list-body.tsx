import { historyCoverageIsReduced } from "@/lib/history-composition/compose-history-page";
import { type ReactNode } from "react";
import { type HistoryNewWindowFlow } from "@/components/epics/use-history-open-in-new-window";
import type {
  HistoryItem,
  HistorySortOption,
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
import type { WorktreeHostEntryV12 } from "@traycer/protocol/host/worktree-schemas";
import { EpicsListRow } from "@/components/epics/history-list-row";

const EMPTY_WORKTREES: readonly WorktreeHostEntryV12[] = [];

export interface EpicsListBodyProps {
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

export function EpicsListBody(props: EpicsListBodyProps): ReactNode {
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
