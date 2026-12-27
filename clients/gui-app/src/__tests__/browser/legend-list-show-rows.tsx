import { LegendList } from "@legendapp/list/react";
import { useEffect, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

/**
 * A `LegendList` that opens at its end, as the chat transcript does: it builds
 * its rows unseen, measures and scrolls, and then shows them. Each row is as
 * deep as a short answer and differs in height from the estimate.
 *
 * `__setRows(null)` takes the list off the page, `__setRows(0)` empties it, and
 * a count puts that many rows in. Rows that follow an emptied list are built
 * unseen again. `browser-tests/legend-list-show-rows.spec.ts` drives it.
 */

declare global {
  interface Window {
    __setEndInset?: (pixels: number) => void;
    __setRows?: (count: number | null) => void;
  }
}

const PARTS = Array.from({ length: 60 }, (_, part) => part);

/**
 * Every element of the app has a colour from a custom property
 * (`* { @apply border-border }`). It matters here: an element without one gets a
 * changed `pointer-events` handed down without being styled again.
 */
const PART_STYLE = { borderColor: "var(--border, currentcolor)" } as const;

interface Row {
  readonly index: number;
}

function rowKey(row: Row): string {
  return `row-${row.index}`;
}

export function RowView({ row }: { readonly row: Row }) {
  return (
    <div
      data-row-key={rowKey(row)}
      style={{
        boxSizing: "border-box",
        cursor: "pointer",
        height: 60 + ((row.index * 37) % 100),
        overflow: "hidden",
      }}
    >
      {PARTS.map((part) => (
        <span key={part} style={PART_STYLE}>
          {`${row.index}.${part} `}
        </span>
      ))}
    </div>
  );
}

function renderRow({ item }: { readonly item: Row }) {
  return <RowView row={item} />;
}

export function Harness() {
  const [endInset, setEndInset] = useState(0);
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    window.__setRows = setCount;
    window.__setEndInset = (pixels) => flushSync(() => setEndInset(pixels));
    return () => {
      delete window.__setRows;
      delete window.__setEndInset;
    };
  }, []);
  const rows = useMemo(
    (): Row[] => Array.from({ length: count ?? 0 }, (_, index) => ({ index })),
    [count],
  );
  if (count === null) return null;
  return (
    <LegendList<Row>
      data={rows}
      keyExtractor={rowKey}
      renderItem={renderRow}
      estimatedItemSize={90}
      // Only the rows in view: rows mounted ahead of the reader would be
      // styled in the same frames as the ones that are shown.
      drawDistance={0}
      contentInsetEndAdjustment={endInset}
      initialScrollAtEnd={
        !new URLSearchParams(window.location.search).has("inset")
      }
      data-testid="list"
      style={{ height: 700, width: 600 }}
    />
  );
}

const container = document.getElementById("root");
if (container !== null) {
  createRoot(container).render(<Harness />);
}
