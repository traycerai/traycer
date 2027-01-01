import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useState,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import type {
  FactoryItemsWidgetColumn,
  WorkItemSummary,
} from "@traycer/protocol/host/factory-dashboard";
import {
  WorkItemRow,
  WorkItemsTable,
} from "@/components/factory-dashboard/factory-work-item-row";
import {
  NONE_EXPANDED,
  withExpanded,
} from "@/lib/factory-dashboard/factory-work-items";

const COLUMNS: readonly FactoryItemsWidgetColumn[] = [
  "agent",
  "revisions",
  "openDefects",
  "delivered",
];

const ROW_HEIGHT_ESTIMATE_PX = 53;
const ROWS_BEYOND_THE_EDGE = 8;
/** The next page is asked for this many rows before the last one shows. */
const ROWS_READ_AHEAD = 15;

/**
 * The rows near the screen, of a list that can hold hundreds. They stay table
 * rows in the page's own flow; empty bodies above and below stand in for the
 * rest.
 */
export function DashboardAllWorkRows(props: {
  readonly items: readonly WorkItemSummary[];
  readonly scroller: RefObject<HTMLDivElement | null>;
  /** Reads the next page; `null` when there is none, or one is on its way. */
  readonly onNearEnd: (() => void) | null;
}): ReactNode {
  const { items, scroller, onNearEnd } = props;
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(NONE_EXPANDED);
  const [tableRef, top] = useTopWithin(scroller);
  // The row that holds focus stays drawn, however far it scrolls away.
  const [focused, setFocused] = useState<string | null>(null);
  const focusedIndex =
    focused === null ? -1 : items.findIndex((item) => item.itemId === focused);
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer<HTMLDivElement, HTMLTableSectionElement>({
    count: items.length,
    getItemKey: (index) => items[index].itemId,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW_HEIGHT_ESTIMATE_PX,
    overscan: ROWS_BEYOND_THE_EDGE,
    scrollMargin: top,
    initialRect: { width: 736, height: 640 },
    rangeExtractor: (range) => {
      const drawn = defaultRangeExtractor(range);
      if (focusedIndex < 0 || drawn.includes(focusedIndex)) return drawn;
      return [...drawn, focusedIndex].sort((a, b) => a - b);
    },
  });
  const rows = virtualizer.getVirtualItems();
  const first = rows.at(0);
  const last = rows.at(-1);
  const nearEnd =
    last !== undefined && last.index >= items.length - ROWS_READ_AHEAD;
  useEffect(() => {
    if (nearEnd) onNearEnd?.();
  }, [nearEnd, onNearEnd]);
  return (
    <WorkItemsTable
      columns={COLUMNS}
      testId="dashboard-all-work-table"
      ref={tableRef}
    >
      <Rest height={first === undefined ? 0 : first.start - top} />
      {rows.map(({ index, start }, at) => {
        const item = items[index];
        const before = at === 0 ? start : rows[at - 1].end;
        return (
          <Fragment key={item.itemId}>
            <Rest height={start - before} />
            <DrawnRow
              item={item}
              index={index}
              expanded={expanded.has(item.itemId)}
              measure={virtualizer.measureElement}
              setExpanded={setExpanded}
              setFocused={setFocused}
            />
          </Fragment>
        );
      })}
      <Rest
        height={
          last === undefined ? 0 : virtualizer.getTotalSize() - last.end + top
        }
      />
    </WorkItemsTable>
  );
}

/**
 * One row, drawn again only when something about it changes: the list draws
 * itself at every scroll, and most of its rows are the same as before.
 */
const DrawnRow = memo(function DrawnRow(props: {
  readonly item: WorkItemSummary;
  readonly index: number;
  readonly expanded: boolean;
  readonly measure: (node: HTMLTableSectionElement | null) => void;
  readonly setExpanded: Dispatch<SetStateAction<ReadonlySet<string>>>;
  readonly setFocused: Dispatch<SetStateAction<string | null>>;
}): ReactNode {
  const { item, index, expanded, measure, setExpanded, setFocused } = props;
  const { itemId } = item;
  return (
    <WorkItemRow
      columns={COLUMNS}
      item={item}
      expanded={expanded}
      onExpandedChange={(open) =>
        setExpanded((current) => withExpanded(current, itemId, open))
      }
      placed={{ index, ref: measure }}
      onFocusChange={(within) => {
        if (within) setFocused(itemId);
        else setFocused((current) => (current === itemId ? null : current));
      }}
    />
  );
});

/** The room the rows out of sight take up. */
function Rest(props: { readonly height: number }): ReactNode {
  if (props.height <= 0) return null;
  return (
    <tbody
      aria-hidden
      className="block @min-[36rem]:table-row-group"
      data-usage-export-exclude=""
    >
      <tr className="block @min-[36rem]:table-row">
        <td
          colSpan={COLUMNS.length + 1}
          className="block @min-[36rem]:table-cell"
          style={{ height: props.height }}
        />
      </tr>
    </tbody>
  );
}

/** How far below the top of what scrolls the element begins. */
function useTopWithin(
  scroller: RefObject<HTMLDivElement | null>,
): readonly [(node: HTMLElement | null) => (() => void) | undefined, number] {
  const [top, setTop] = useState(0);
  const ref = useCallback(
    (node: HTMLElement | null) => {
      if (node === null) return undefined;
      const read = (): void => {
        const panel = scroller.current;
        if (panel === null) return;
        const offset =
          node.getBoundingClientRect().top - panel.getBoundingClientRect().top;
        setTop(Math.round(offset + panel.scrollTop));
      };
      read();
      const observer = new ResizeObserver(read);
      observer.observe(node);
      return () => observer.disconnect();
    },
    [scroller],
  );
  return [ref, top];
}
