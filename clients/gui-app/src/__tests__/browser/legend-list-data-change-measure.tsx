import { LegendList, useSyncLayout } from "@legendapp/list/react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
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
 *
 * `?prepend` opens thirty rows down a longer window whose rows are as tall as
 * the estimate, so measuring one lays nothing out again. The armed move then
 * brings twenty earlier rows when the rows in view change, which the list
 * reports from inside its layout for a scroll longer than the view.
 *
 * `__growDrawnRow` makes a drawn row a pixel taller, and the list measures it and
 * lays its rows out again before the call returns.
 */

declare global {
  interface Window {
    __shiftOnNextScroll?: () => void;
    __sizesInShiftCommit?: () => number;
    __growDrawnRow?: (index: number) => void;
  }
}

const WINDOW_FIRST = 100;
const params = new URLSearchParams(window.location.search);
const prependCase = params.has("prepend");

interface HarnessCase {
  readonly length: number;
  readonly shift: number;
  readonly estimatedItemSize: number;
  readonly heightOf: (index: number) => number;
}

function harnessCase(): HarnessCase {
  if (prependCase) {
    return {
      length: 60,
      shift: -20,
      estimatedItemSize: 100,
      heightOf: () => 100,
    };
  }
  if (params.has("duplicate")) {
    return {
      length: 24,
      shift: 4,
      estimatedItemSize: 200,
      heightOf: (index) => 60 + ((index * 37) % 100),
    };
  }
  return {
    length: 19,
    shift: 3,
    estimatedItemSize: 150,
    heightOf: (index) => 30 + ((index * 37) % 100),
  };
}
const { length, shift, estimatedItemSize, heightOf } = harnessCase();

interface Row {
  readonly index: number;
}

function rowKey(row: Row): string {
  return `message-${row.index}`;
}

const growers = new Map<number, () => void>();
window.__growDrawnRow = (index) => {
  const grow = growers.get(index);
  if (grow === undefined) throw new Error(`row ${index} is not drawn`);
  flushSync(grow);
};

function RowView({ row }: { readonly row: Row }) {
  const [grownBy, setGrownBy] = useState(0);
  const measure = useSyncLayout();
  useLayoutEffect(() => {
    growers.set(row.index, () => setGrownBy((value) => value + 1));
    return () => {
      growers.delete(row.index);
    };
  }, [row.index]);
  useLayoutEffect(() => {
    if (grownBy > 0) measure();
  }, [grownBy, measure]);
  return (
    <div
      data-row-key={rowKey(row)}
      className="box-border border-b border-foreground/20"
      style={{ height: heightOf(row.index) + grownBy }}
    >
      {rowKey(row)}
    </div>
  );
}

function renderRow({ item }: { readonly item: Row }) {
  return <RowView row={item} />;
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
      Array.from({ length }, (_, offset) => ({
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
  const shiftIfArmed = () => {
    if (!shiftArmed) return;
    shiftArmed = false;
    setFirst((value) => value + shift);
  };
  return (
    <div data-window-first={first} style={{ width: 600, height: 700 }}>
      <LegendList<Row>
        data={rows}
        keyExtractor={rowKey}
        renderItem={renderRow}
        estimatedItemSize={estimatedItemSize}
        initialScrollIndex={prependCase ? 30 : undefined}
        maintainVisibleContentPosition={{ data: true, size: true }}
        data-testid="list"
        style={{ height: 700 }}
        onItemSizeChanged={() => {
          if (committedFirst.current !== first) sizesInShiftCommit += 1;
        }}
        onScroll={prependCase ? undefined : shiftIfArmed}
        onViewableItemsChanged={prependCase ? shiftIfArmed : undefined}
      />
    </div>
  );
}

const container = document.getElementById("root");
if (container !== null) {
  createRoot(container).render(<Harness />);
}
