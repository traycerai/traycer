import {
  EPIC_INDEX_MAX_LEVELS,
  EPIC_INDEX_MAX_RANGES,
  EPIC_INDEX_MAX_RANGES_PER_LEVEL,
  EPIC_INDEX_MAX_ROWS_PER_RANGE,
} from "@traycer/protocol/host/epic/index-shapes";
import type { EpicIndexRange } from "@traycer-clients/shared/epic-lanes/epic-index-lane-adapter";
import type { ReaderPosition } from "@/lib/windowing/read-ahead";
import type {
  ArtifactPageDemand,
  ArtifactPageWindow,
} from "./artifact-page-cache";
import { canonicalIndexLevelKey } from "./artifact-index-store";

/**
 * The page a level is read in before this connection has answered a read,
 * carried over from the fixed pages the session read with before read-ahead
 * was measured; not itself measured. It is also the grid: a page is always a
 * whole number of these rows from offset 0, so a grown page still starts on a
 * starting page's boundary.
 */
export const STARTING_PAGE_ROWS = 100;
/**
 * Rows read beyond both edges of a window before this connection has answered
 * a read, carried over the same way. From the first reply on, the lead is
 * measured (`readerMovement`).
 */
export const STARTING_LEAD_ROWS = 40;
/** A window and the rows to read beyond each of its edges. */
export interface LeadWindow {
  readonly window: Pick<ReaderPosition, "start" | "end">;
  readonly before: number;
  readonly after: number;
}

/**
 * The pages covering the holders' windows and their leads, `pageRows` long
 * from offset 0. Pages on one grid make a range's identity stable across
 * scrolls, which is what lets the lane answer a range declared again
 * `rangeUnchanged`. At most {@link EPIC_INDEX_MAX_RANGES_PER_LEVEL}, nearest
 * the windows first.
 */
export function planIndexLevelPages(
  windows: readonly LeadWindow[],
  total: number | null,
  pageRows: number,
): readonly EpicIndexRange[] {
  const lastPage =
    total === null
      ? Number.POSITIVE_INFINITY
      : Math.max(0, Math.ceil(total / pageRows) - 1);
  const pages = new Map<number, number>();
  for (const { window, before, after } of windows) {
    if (window.end <= window.start) continue;
    const first = Math.floor(Math.max(0, window.start - before) / pageRows);
    const last = Math.min(
      lastPage,
      Math.floor((window.end - 1 + after) / pageRows),
    );
    const center = (window.start + window.end) / 2;
    // Only pages within the per-level budget of the candidate nearest the
    // centre can be among the nearest kept, so a long lead adds no more
    // candidates. The centre can lie past a level that shrank.
    const nearest = Math.min(
      Math.max(Math.floor(center / pageRows), first),
      last,
    );
    const from = Math.max(first, nearest - EPIC_INDEX_MAX_RANGES_PER_LEVEL);
    const to = Math.min(last, nearest + EPIC_INDEX_MAX_RANGES_PER_LEVEL);
    for (let page = from; page <= to; page += 1) {
      const distance = Math.abs(page * pageRows + pageRows / 2 - center);
      pages.set(page, Math.min(pages.get(page) ?? distance, distance));
    }
  }
  if (pages.size === 0) pages.set(Math.min(0, lastPage), 0);
  return [...pages]
    .sort((a, b) => a[1] - b[1] || a[0] - b[0])
    .slice(0, EPIC_INDEX_MAX_RANGES_PER_LEVEL)
    .map(([page]) => page)
    .sort((a, b) => a - b)
    .map((page) => ({ start: page * pageRows, count: pageRows }));
}

/** Use just the required rows when they fit in the level's range budget. */
export function planIndexVisibleRanges(
  windows: readonly LeadWindow["window"][],
  fallback: readonly EpicIndexRange[],
): readonly EpicIndexRange[] {
  const spans: { start: number; end: number }[] = [];
  for (const window of [...windows].sort((a, b) => a.start - b.start)) {
    if (window.start >= window.end) continue;
    const last = spans.at(-1);
    if (last !== undefined && window.start <= last.end)
      last.end = Math.max(last.end, window.end);
    else spans.push({ ...window });
  }
  const ranges: EpicIndexRange[] = [];
  for (const { start, end } of spans) {
    for (
      let offset = start;
      offset < end;
      offset += EPIC_INDEX_MAX_ROWS_PER_RANGE
    ) {
      if (ranges.length === EPIC_INDEX_MAX_RANGES_PER_LEVEL) return fallback;
      ranges.push({
        start: offset,
        count: Math.min(end - offset, EPIC_INDEX_MAX_ROWS_PER_RANGE),
      });
    }
  }
  return ranges.length === 0 ? fallback : ranges;
}

/** Interleave visible panes before allocating slots to their read-ahead. */
export function mergeArtifactPageDemands(
  demands: readonly ArtifactPageDemand[],
  requiredWindows: readonly ArtifactPageWindow[],
): ArtifactPageDemand {
  const nonempty = demands.filter(
    ({ ids, windows }) => windows.length > 0 || ids.length > 0,
  );
  if (nonempty.length === 1 && requiredWindows.length === 0) return nonempty[0];

  const windows: ArtifactPageWindow[] = [];
  const levels = new Map<string, Map<number, number>>();
  const points = new Set<string>();
  let nonRootLevels = 0;
  function newPoints(window: ArtifactPageWindow, level: string) {
    return (window.points ?? []).filter((point) => {
      if (points.size >= EPIC_INDEX_MAX_LEVELS) return false;
      const identity = JSON.stringify(
        point.row === "artifact"
          ? [level, point.row, point.artifactId]
          : [level, point.row, point.path],
      );
      if (points.has(identity)) return false;
      points.add(identity);
      return true;
    });
  }
  function offer(window: ArtifactPageWindow): void {
    const key = canonicalIndexLevelKey(window);
    let held = levels.get(key);
    if (held === undefined) {
      const nonRoot = window.position.kind !== "root";
      if (
        levels.size >= EPIC_INDEX_MAX_LEVELS + 1 ||
        (nonRoot && nonRootLevels >= EPIC_INDEX_MAX_LEVELS)
      )
        return;
      held = new Map();
      levels.set(key, held);
      nonRootLevels += Number(nonRoot);
    }
    const existing = held.get(window.offset);
    if (
      existing === undefined &&
      (windows.length >= EPIC_INDEX_MAX_RANGES ||
        held.size >= EPIC_INDEX_MAX_RANGES_PER_LEVEL)
    )
      return;
    const previous = existing === undefined ? undefined : windows[existing];
    const assigned = [...(previous?.points ?? []), ...newPoints(window, key)];
    const position = existing ?? windows.length;
    held.set(window.offset, position);
    windows[position] = {
      position: window.position,
      sort: window.sort,
      offset: window.offset,
      limit: Math.max(window.limit, previous?.limit ?? 0),
      ...(assigned.length === 0 ? {} : { points: assigned }),
    };
  }

  // An action waiting for a range cannot advance if all slots go to viewports.
  for (const window of requiredWindows) offer(window);
  const longest = Math.max(0, ...nonempty.map(({ windows }) => windows.length));
  for (let rank = 0; rank < longest; rank++) {
    for (const demand of nonempty) {
      const window = demand.windows.at(rank);
      if (window !== undefined) offer(window);
    }
  }
  const reveal = nonempty.find((demand) => demand.reveal !== undefined)?.reveal;
  const ids = new Set(reveal === undefined ? [] : [reveal.artifactId]);
  for (const demand of nonempty) {
    for (const id of demand.ids) ids.add(id);
  }
  return {
    windows,
    ids: [...ids],
    ...(reveal === undefined ? {} : { reveal }),
  };
}
