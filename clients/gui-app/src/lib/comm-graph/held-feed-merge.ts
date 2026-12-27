import {
  mergeCommGraphEvents,
  type CommGraphEvent,
} from "@/lib/comm-graph/comm-graph-events";
import type { CommGraphHeldFeed } from "@/lib/comm-graph/held-feed";
import {
  compareStretchPlaces,
  placeOfStretchRow,
  type HeldStretch,
  type StretchEdge,
  type StretchPlace,
  type StretchRow,
} from "@/lib/comm-graph/held-stretch";

/** What one feed of a task holds, once something was read from it. */
export type HeldRange = Pick<HeldStretch, "rows" | "older" | "newer">;

/**
 * The messages of a task's feeds, each once, in the range that all of them
 * cover. Beyond it one of them could lack a message, and nothing would show it.
 * One feed keeps its own array.
 */
export function mergeHeldRanges(
  ranges: ReadonlyArray<HeldRange>,
): Pick<CommGraphHeldFeed, "events" | "older" | "newer"> {
  const older = placesOf(ranges.map((range) => range.older)).at(-1);
  const newer = placesOf(ranges.map((range) => range.newer)).at(0);
  return {
    events:
      ranges.length === 1 ? ranges[0].rows : coveredRows(ranges, older, newer),
    older: older === undefined ? "end" : "more",
    newer: newer === undefined ? "end" : "more",
  };
}

/** Where the edges are that are not an end of the task, earliest first. */
function placesOf(
  edges: ReadonlyArray<StretchEdge>,
): ReadonlyArray<StretchPlace> {
  return edges
    .flatMap((edge) =>
      edge.kind === "end" || edge.from === null ? [] : [edge.from],
    )
    .toSorted(compareStretchPlaces);
}

function coveredRows(
  ranges: ReadonlyArray<HeldRange>,
  older: StretchPlace | undefined,
  newer: StretchPlace | undefined,
): ReadonlyArray<CommGraphEvent> {
  const seen = new Set<string>();
  return mergeCommGraphEvents(
    ranges.map(({ rows }) => {
      const start = older === undefined ? 0 : indexAt(rows, older, false);
      const stop =
        newer === undefined ? rows.length : indexAt(rows, newer, true);
      return rows.slice(start, stop).filter((row) => {
        if (seen.has(row.eventId)) return false;
        seen.add(row.eventId);
        return true;
      });
    }),
  );
}

/** Finds the edge without walking the part of an arm outside the stretch. */
function indexAt(
  rows: ReadonlyArray<StretchRow>,
  edge: StretchPlace,
  afterEqual: boolean,
): number {
  let start = 0;
  let end = rows.length;
  while (start < end) {
    const middle = (start + end) >>> 1;
    const order = compareStretchPlaces(placeOfStretchRow(rows[middle]), edge);
    if (order < 0 || (order === 0 && afterEqual)) start = middle + 1;
    else end = middle;
  }
  return start;
}
