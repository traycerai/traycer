import { courierClockLabel } from "@/components/courier/courier-time-label";
import { formatAbsoluteDateTime } from "@/lib/relative-time";

/** How many incidents a card names. The rest are counted in its last line. */
export const SHOWN_INCIDENTS = 3;

/** "1 incident", "12 incidents". */
export function incidentCount(count: number): string {
  return `${String(count)} ${count === 1 ? "incident" : "incidents"}`;
}

/**
 * The line under a card's incidents, "9 more incidents, 14:23 to 14:26": those
 * that began at `times`, and `untimed` others. "" when there are none.
 */
export function moreIncidents(
  times: ReadonlyArray<number>,
  untimed: number,
): string {
  const count = times.length + untimed;
  if (count === 0) return "";
  const more = `${String(count)} more ${count === 1 ? "incident" : "incidents"}`;
  return times.length === 0 ? more : `${more}, ${incidentSpan(times)}`;
}

/** "14:23 to 14:26", from the first of `times` to the last, with the days where they are two. */
export function incidentSpan(times: ReadonlyArray<number>): string {
  const ends = [Math.min(...times), Math.max(...times)];
  const [firstDay, lastDay] = ends.map((at) => new Date(at).toDateString());
  const [first, last] = ends.map(
    firstDay === lastDay ? courierClockLabel : formatAbsoluteDateTime,
  );
  return first === last ? first : `${first} to ${last}`;
}
