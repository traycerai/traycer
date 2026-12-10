import { LegendList } from "@legendapp/list/react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

/**
 * A `LegendList` over a window of rows starting at `message-100` in a longer
 * history. Rows differ in height from the estimate, so their first measurement
 * changes their size and recalculates the list. Each row carries `data-row-key`; the scroller is
 * `[data-testid=list]`, 600x700.
 *
 * `__shiftOnNextScroll` makes the list's next `onScroll` move the window by
 * four rows for the duplicate case or three for the layout case in the same
 * task, as the chat transcript re-seats its row slice from a scroll: the list's own scroll pass has just
 * given containers new rows, and React commits those and the new data
 * together. The pane's `data-window-first` is the first row of the window the
 * list was handed. `__sizesInShiftCommit` counts the sizes the list applied
 * in the commit that brought a new window, before that commit's layout effects
 * reached the harness.
 */

declare global {
  interface Window {
    __shiftOnNextScroll?: () => void;
    __sizesInShiftCommit?: () => number;
  }
}

const WINDOW_FIRST = 100;
const duplicateCase = new URLSearchParams(window.location.search).has(
  "duplicate",
);
const WINDOW_LENGTH = duplicateCase ? 24 : 19;
const WINDOW_SHIFT = duplicateCase ? 4 : 3;

interface Row {
  readonly index: number;
}

function rowKey(row: Row): string {
  return `message-${row.index}`;
}

function renderRow({ item }: { readonly item: Row }) {
  return (
    <div
      data-row-key={rowKey(item)}
      className="box-border border-b border-foreground/20"
      style={{ height: (duplicateCase ? 60 : 30) + ((item.index * 37) % 100) }}
    >
      {rowKey(item)}
    </div>
  );
}

let shiftArmed = false;
window.__shiftOnNextScroll = () => {
  shiftArmed = true;
};

let sizesInShiftCommit = 0;
window.__sizesInShiftCommit = () => sizesInShiftCommit;

export function Harness() {
  const [first, setFirst] = useState(WINDOW_FIRST);
  const rows = useMemo(
    (): Row[] =>
      Array.from({ length: WINDOW_LENGTH }, (_, offset) => ({
        index: first + offset,
      })),
    [first],
  );
  // The list is a child, so its layout effects, the data pass among them, run
  // before this one in the commit that brings a window.
  const committedFirst = useRef(first);
  useLayoutEffect(() => {
    committedFirst.current = first;
  }, [first]);
  return (
    <div data-window-first={first} style={{ width: 600, height: 700 }}>
      <LegendList<Row>
        data={rows}
        keyExtractor={rowKey}
        renderItem={renderRow}
        estimatedItemSize={duplicateCase ? 200 : 150}
        maintainVisibleContentPosition={{ data: true, size: true }}
        data-testid="list"
        style={{ height: 700 }}
        onItemSizeChanged={() => {
          if (committedFirst.current !== first) sizesInShiftCommit += 1;
        }}
        onScroll={() => {
          if (!shiftArmed) return;
          shiftArmed = false;
          setFirst((value) => value + WINDOW_SHIFT);
        }}
      />
    </div>
  );
}

const container = document.getElementById("root");
if (container !== null) {
  createRoot(container).render(<Harness />);
}
