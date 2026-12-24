import { useCallback, useState, type ReactNode } from "react";
import type { WorktreeHostEntryV12 } from "@traycer/protocol/host/worktree-schemas";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import { groupHistoryRows } from "@/components/epics/history-date-groups";
import type { EpicsListBodyProps } from "@/components/epics/history-list-body";
import { HistoryPageRow } from "@/components/epics/history-page-row";
import { Button } from "@/components/ui/button";
import { clearableHistoryFilterCount } from "@/lib/history-search";
import { useSampledNow } from "@/lib/relative-time";

const PINNED_SHOWN = 3;
const EMPTY_WORKTREES: readonly WorktreeHostEntryV12[] = [];
const NO_LABELS: ReadonlyArray<string> = [];

/**
 * History's tasks under their headings: deleted tasks whose edits are kept,
 * then the pinned ones, then dates or one "Tasks" group.
 *
 * One flat list rather than one per group: a task that moves to another group
 * (pinned, renamed, active again) keeps its row, with its focus and an open
 * title editor. Rows and headings are siblings, so each heading sticks over
 * the one before it.
 */
export function HistoryPageList(props: {
  readonly list: EpicsListBodyProps;
  readonly preservedItems: ReadonlyArray<HistoryItem>;
  readonly ordinaryItems: ReadonlyArray<HistoryItem>;
}): ReactNode {
  const { list, preservedItems, ordinaryItems } = props;
  const { search, selectionMode, onSetPinned } = list;
  const nowMs = useSampledNow();
  const [pinnedUnfolded, setPinnedUnfolded] = useState(false);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  // The task last pinned, reached by keyboard or given a menu. The fold leaves
  // it in sight, or it would take focus, a half-typed title or the menu along.
  const [keptId, setKeptId] = useState<string | null>(null);
  const setPinned = useCallback(
    (epicId: string, pinned: boolean) => {
      setKeptId(epicId);
      onSetPinned(epicId, pinned);
    },
    [onSetPinned],
  );
  // Folding would hide a match, or a task that is selected.
  const foldsPinned =
    !selectionMode &&
    search.query.trim().length === 0 &&
    clearableHistoryFilterCount(search) === 0;
  const groups = groupHistoryRows(ordinaryItems, list.sort, nowMs).map(
    (group) => {
      const folds =
        foldsPinned &&
        group.key === "pinned" &&
        group.items.length > PINNED_SHOWN;
      return {
        ...group,
        folds,
        shown:
          folds && !pinnedUnfolded
            ? group.items.filter(
                (item, index) => index < PINNED_SHOWN || item.epicId === keptId,
              )
            : group.items,
      };
    },
  );
  const rows = [...preservedItems, ...groups.flatMap((group) => group.shown)];
  const tabStopId =
    rows.find((item) => item.id === focusedId)?.id ?? rows.at(0)?.id;
  // More pinned tasks may follow until a task that is not pinned has loaded.
  const pinnedCount =
    list.hasNextPage && ordinaryItems.every((item) => item.isPinned)
      ? null
      : ordinaryItems.filter((item) => item.isPinned).length;

  const row = (item: HistoryItem): ReactNode => (
    <HistoryPageRow
      key={item.id}
      item={item}
      sort={list.sort}
      query={search.query}
      labelNames={search.labelNames ?? NO_LABELS}
      selectionMode={selectionMode}
      isSelected={list.selectedIds.has(item.epicId)}
      tabStop={item.id === tabStopId}
      onFocusRow={setFocusedId}
      onKeepRow={setKeptId}
      onToggleSelection={list.onToggleSelection}
      onRequestDelete={list.onRequestDelete}
      onRequestSweep={list.onRequestSweep}
      onSetPinned={setPinned}
      isPinPending={list.pendingSetPinnedEpicIds.has(item.epicId)}
      onSelectEpic={list.onSelectEpic}
      onOpenItem={list.onOpenItem}
      onOpenInNewWindow={list.onOpenInNewWindow}
      openInNewWindowAvailable={list.openInNewWindowAvailable}
      worktrees={list.worktreesByEpicId.get(item.epicId) ?? EMPTY_WORKTREES}
      surfaceHostId={list.surfaceHostId}
      isOpen={list.openEpicIds.has(item.epicId)}
      onRowKeyDown={list.onRowKeyDown}
    />
  );

  return (
    <div className="@container/history-list -mx-2">
      {preservedItems.length === 0 ? null : (
        <section className="mb-3" data-testid="epics-list-preserved-section">
          <h3 className="px-2 py-2 text-ui-xs font-medium text-destructive">
            Deleted &mdash; unsynced edits kept
          </h3>
          <ul>{preservedItems.map(row)}</ul>
        </section>
      )}
      {groups.length === 0 ? null : (
        <ul data-testid="epics-list-rows">
          {groups.flatMap((group) => {
            const unfolded = group.shown.length === group.items.length;
            return [
              <li
                key={`group:${group.key}`}
                data-testid={`history-group-${group.key}`}
                className="sticky top-0 z-10 flex min-h-8.5 items-center bg-[var(--history-surface,var(--canvas))] px-2"
              >
                <h3 className="text-ui-xs font-medium text-muted-foreground">
                  {group.label}
                </h3>
                {group.folds ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="h-6.5"
                    aria-expanded={unfolded}
                    onClick={() => {
                      setPinnedUnfolded(!unfolded);
                      setKeptId(null);
                    }}
                  >
                    {pinnedFoldLabel(unfolded, pinnedCount)}
                  </Button>
                ) : null}
              </li>,
              ...group.shown.map(row),
            ];
          })}
        </ul>
      )}
    </div>
  );
}

function pinnedFoldLabel(unfolded: boolean, count: number | null): string {
  if (unfolded) return "Show fewer";
  return count === null ? "Show all" : `Show all ${count}`;
}
