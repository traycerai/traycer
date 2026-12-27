/** A column's own order, or that order turned round. */
export interface TableSort<Column extends string> {
  readonly column: Column;
  readonly reversed: boolean;
}

/** A press on a head: its own order, then that turned round, then as the table opens again. */
export function sortAfterPress<Column extends string>(
  sort: TableSort<Column>,
  column: Column,
  opening: TableSort<Column>,
): TableSort<Column> {
  if (sort.column !== column) return { column, reversed: false };
  return sort.reversed ? opening : { column, reversed: true };
}

/** What each order of a column is called: its own, then that turned round. */
export type SortWords = readonly [string, string];

export const A_TO_Z: SortWords = ["A → Z", "Z → A"];
export const NEWEST_THEN_OLDEST: SortWords = ["Newest first", "Oldest first"];
