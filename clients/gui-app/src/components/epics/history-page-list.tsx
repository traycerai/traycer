import {
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { WorktreeHostEntryV12 } from "@traycer/protocol/host/worktree-schemas";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import { groupHistoryRows } from "@/components/epics/history-date-groups";
import type { EpicsListBodyProps } from "@/components/epics/history-list-body";
import { HistoryPageRow } from "@/components/epics/history-page-row";
import { useStableItems } from "@/hooks/ui/use-stable-items";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import { useSampledNow } from "@/lib/relative-time";

const EMPTY_WORKTREES: readonly WorktreeHostEntryV12[] = [];
const NO_LABELS: ReadonlyArray<string> = [];
/** More than any window shows at once. */
const FIRST_ROWS = 40;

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
  const { list } = props;
  // Show more projects all pages again. Keep each memoized row's item
  // while all its fields, including permissions and nested labels, agree.
  const everyItem = useStableItems(props.ordinaryItems, jsonValuesEqual);
  const drawsAll = useDrawsAllRows(everyItem.length);
  const ordinaryItems = drawsAll ? everyItem : everyItem.slice(0, FIRST_ROWS);
  const preservedItems = useStableItems(props.preservedItems, jsonValuesEqual);

  // These actions close over the current page and selection. Even a row
  // skipped by memo must dispatch through the latest committed handlers.
  const actions = useRef(list);
  useLayoutEffect(() => {
    actions.current = list;
  }, [list]);
  const onToggleSelection = useCallback(
    (id: string) => actions.current.onToggleSelection(id),
    [],
  );
  const onRequestDelete = useCallback(
    (ids: readonly string[]) => actions.current.onRequestDelete(ids),
    [],
  );
  const onSetPinned = useCallback(
    (id: string, pinned: boolean) => actions.current.onSetPinned(id, pinned),
    [],
  );

  const { search, selectionMode } = list;
  const nowMs = useSampledNow();
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const groups = groupHistoryRows(ordinaryItems, list.sort, nowMs);
  const rows = [...preservedItems, ...groups.flatMap((group) => group.items)];
  const tabStopId =
    rows.find((item) => item.id === focusedId)?.id ?? rows.at(0)?.id;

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
      onToggleSelection={onToggleSelection}
      onRequestDelete={onRequestDelete}
      onRequestSweep={list.onRequestSweep}
      onSetPinned={onSetPinned}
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
          {groups.flatMap((group) => [
            <li
              key={`group:${group.key}`}
              data-testid={`history-group-${group.key}`}
              className="sticky top-0 z-10 flex min-h-8.5 items-center bg-[var(--history-surface,var(--canvas))] px-2"
            >
              <h3 className="text-ui-xs font-medium text-muted-foreground">
                {group.label}
              </h3>
            </li>,
            ...group.items.map(row),
          ])}
        </ul>
      )}
    </div>
  );
}

/**
 * Hundreds of rows take long enough to draw that the press which opens History
 * seems to do nothing. The ones in sight come first, and the rest right after
 * them, in work that input can interrupt.
 */
function useDrawsAllRows(count: number): boolean {
  const [drawsAll, setDrawsAll] = useState(count <= FIRST_ROWS);
  useEffect(() => {
    startTransition(() => setDrawsAll(true));
  }, []);
  return drawsAll;
}
