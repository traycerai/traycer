import { LegendList } from "@legendapp/list/react";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

/**
 * A `LegendList` of twenty rows with a button each, all of them built and four
 * in view. `__moveRow(id, index)` gives a row another place in the data, and
 * the list then sorts the row elements into the data's order (`useDOMOrder`,
 * 500 ms after the last position update).
 * `browser-tests/legend-list-focused-row.spec.ts` drives it.
 */

declare global {
  interface Window {
    __moveRow?: (id: string, index: number) => void;
  }
}

const ROW_HEIGHT = 100;
const VIEW_HEIGHT = 400;
const ROWS: readonly string[] = Array.from({ length: 20 }, (_, index) =>
  String(index),
);

function renderRow({ item }: { readonly item: string }) {
  return (
    <div data-row={item} style={{ height: ROW_HEIGHT }}>
      <button type="button">{`Row ${item}`}</button>
    </div>
  );
}

export function Harness() {
  const [rows, setRows] = useState(ROWS);
  useEffect(() => {
    window.__moveRow = (id, index) => {
      setRows((current) =>
        current.filter((row) => row !== id).toSpliced(index, 0, id),
      );
    };
    return () => {
      delete window.__moveRow;
    };
  }, []);
  return (
    <LegendList<string>
      data={rows}
      data-testid="list"
      drawDistance={ROWS.length * ROW_HEIGHT}
      estimatedItemSize={ROW_HEIGHT}
      keyExtractor={(row) => row}
      renderItem={renderRow}
      style={{ height: VIEW_HEIGHT }}
    />
  );
}

const container = document.getElementById("root");
if (container !== null) createRoot(container).render(<Harness />);
