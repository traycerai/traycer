import { compareCommGraphEvents } from "@/lib/comm-graph/comm-graph-events";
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

const END: StretchEdge = { kind: "end" };

/**
 * The messages of a task's feeds, each once, in the range that all of them
 * cover. Beyond it one of them could lack a message, and nothing would show it.
 * One feed keeps its own array.
 */
export function mergeHeldRanges(ranges: ReadonlyArray<HeldRange>): HeldRange {
  const older = placesOf(ranges.map((range) => range.older)).at(-1);
  const newer = placesOf(ranges.map((range) => range.newer)).at(0);
  return {
    rows:
      ranges.length === 1 ? ranges[0].rows : coveredRows(ranges, older, newer),
    older: older === undefined ? END : { kind: "more", from: older },
    newer: newer === undefined ? END : { kind: "more", from: newer },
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
): ReadonlyArray<StretchRow> {
  const seen = new Set<string>();
  const covered = ranges.map(({ rows }) => {
    const start = older === undefined ? 0 : countRowsTo(rows, older, false);
    const stop =
      newer === undefined ? rows.length : countRowsTo(rows, newer, true);
    return rows.slice(start, stop).filter((row) => {
      if (seen.has(row.eventId)) return false;
      seen.add(row.eventId);
      return true;
    });
  });
  return mergeOrdered(covered);
}

function mergeOrdered(
  ranges: ReadonlyArray<ReadonlyArray<StretchRow>>,
): ReadonlyArray<StretchRow> {
  if (ranges.length <= 1) return ranges.at(0) ?? [];
  const middle = ranges.length >>> 1;
  const left = mergeOrdered(ranges.slice(0, middle));
  const right = mergeOrdered(ranges.slice(middle));
  const merged: StretchRow[] = [];
  let a = 0;
  let b = 0;
  while (a < left.length && b < right.length) {
    if (compareCommGraphEvents(left[a], right[b]) <= 0) merged.push(left[a++]);
    else merged.push(right[b++]);
  }
  return merged.concat(left.slice(a), right.slice(b));
}

/**
 * How many of `rows` stand before `place`, including that place with `withEqual`.
 */
export function countRowsTo(
  rows: ReadonlyArray<StretchRow>,
  place: StretchPlace,
  withEqual: boolean,
): number {
  let start = 0;
  let end = rows.length;
  while (start < end) {
    const middle = (start + end) >>> 1;
    const order = compareStretchPlaces(placeOfStretchRow(rows[middle]), place);
    if (order < 0 || (order === 0 && withEqual)) start = middle + 1;
    else end = middle;
  }
  return start;
}
