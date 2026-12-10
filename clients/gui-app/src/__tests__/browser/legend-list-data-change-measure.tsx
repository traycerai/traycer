import { LegendList } from "@legendapp/list/react";
import { useMemo, useState } from "react";
import { createRoot } from "react-dom/client";

/**
 * A `LegendList` over a window of rows, `message-100` to `message-118`, of a
 * longer history. Rows are 30 to 129px tall against an `estimatedItemSize` of
 * 150, so a row's first measurement changes its size and recalculates the
 * list. Each row carries `data-row-key`; the scroller is
 * `[data-testid=list]`, 600x700.
 *
 * `__shiftOnNextScroll` makes the list's next `onScroll` move the window 12
 * rows back in the same task, as the chat transcript re-seats its row slice
 * from a scroll: the list's own scroll pass has just given containers new
 * rows, and React commits those and the new data together. The pane's
 * `data-window-first` is the first row of the window the list was handed.
 */

declare global {
  interface Window {
    __shiftOnNextScroll?: () => void;
  }
}

const WINDOW_FIRST = 100;
const WINDOW_LENGTH = 19;
const WINDOW_SHIFT = -12;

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
      style={{ height: 30 + ((item.index * 37) % 100) }}
    >
      {rowKey(item)}
    </div>
  );
}

let shiftArmed = false;
window.__shiftOnNextScroll = () => {
  shiftArmed = true;
};

export function Harness() {
  const [first, setFirst] = useState(WINDOW_FIRST);
  const rows = useMemo(
    (): Row[] =>
      Array.from({ length: WINDOW_LENGTH }, (_, offset) => ({
        index: first + offset,
      })),
    [first],
  );
  return (
    <div data-window-first={first} style={{ width: 600, height: 700 }}>
      <LegendList<Row>
        data={rows}
        keyExtractor={rowKey}
        renderItem={renderRow}
        estimatedItemSize={150}
        maintainVisibleContentPosition={{ data: true, size: true }}
        data-testid="list"
        style={{ height: 700 }}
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
