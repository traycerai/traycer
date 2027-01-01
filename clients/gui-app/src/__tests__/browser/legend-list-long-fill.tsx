import { LegendList } from "@legendapp/list/react";
import { Profiler, useMemo } from "react";
import { createRoot } from "react-dom/client";

/**
 * A `LegendList` of short rows with one very tall row among them, all of one
 * type, opened on the tall row (`?tall=0` puts it first, twice as tall).
 * The tall row raises the average height enough that each unmeasured
 * row appears to fill the remaining space until the list mounts it.
 * `browser-tests/legend-list-long-fill.spec.ts` drives it.
 */

const FIRST = new URLSearchParams(window.location.search).get("tall") === "0";
const ROWS = FIRST ? 100 : 400;
const TALL_ROW = FIRST ? 0 : 200;
const TALL_HEIGHT = FIRST ? 300_000 : 150_000;
const SHORT_HEIGHT = 12;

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
      style={{ height: item.index === TALL_ROW ? TALL_HEIGHT : SHORT_HEIGHT }}
    />
  );
}

declare global {
  interface Window {
    __fillCommits: number;
  }
}

window.__fillCommits = 0;

export function Harness() {
  const rows = useMemo(
    (): Row[] => Array.from({ length: ROWS }, (_, index) => ({ index })),
    [],
  );
  return (
    <LegendList<Row>
      data={rows}
      keyExtractor={rowKey}
      renderItem={renderRow}
      estimatedItemSize={FIRST ? 5000 : 90}
      initialScrollIndex={TALL_ROW}
      maintainVisibleContentPosition={{ data: true, size: true }}
      data-testid="list"
      style={{ height: 1000, width: 600 }}
    />
  );
}

const container = document.getElementById("root");
if (container !== null) {
  createRoot(container).render(
    <Profiler id="list" onRender={() => window.__fillCommits++}>
      <Harness />
    </Profiler>,
  );
}
