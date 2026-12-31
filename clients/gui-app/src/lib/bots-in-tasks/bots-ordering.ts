import {
  compareByField,
  SORT_DIRECTION,
  SORT_FIELD,
  type SortField,
  type SortMode,
} from "@/lib/epic-sort";

/**
 * How a task's Bots list is ordered: a sort, or `null` for Custom, which is
 * the person's own order of the bots with each bot's threads and workers in
 * the list's own order.
 */
export type BotsOrdering = SortMode | null;

/** The fields the Bots list sorts by, in the order its menu lists them. */
export const BOTS_ORDERING_FIELDS: ReadonlyArray<SortField> = [
  SORT_FIELD.Updated,
  SORT_FIELD.Created,
  SORT_FIELD.Name,
];

/**
 * What a sort reads of a row: the title the row shows, when its chat was
 * made, and the stamp behind the row's own time label.
 */
export interface OrderingKeys {
  readonly title: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/**
 * `rows` under `ordering`. Rows the field ties keep the order they came in,
 * which is Custom's, so the order is total and the same on every draw. Custom
 * returns `rows` itself.
 */
export function inBotsOrdering<T>(
  rows: ReadonlyArray<T>,
  keysOf: (row: T) => OrderingKeys,
  ordering: BotsOrdering,
): ReadonlyArray<T> {
  if (ordering === null || rows.length < 2) return rows;
  const sign = ordering.direction === SORT_DIRECTION.Asc ? 1 : -1;
  return rows
    .map((row) => ({ row, keys: keysOf(row) }))
    .sort(
      (left, right) =>
        sign * compareByField(left.keys, right.keys, ordering.field),
    )
    .map(({ row }) => row);
}

/**
 * The ordering after `field` is picked in the menu. From Custom a sort
 * starts newest first, or A to Z by name; from a sort, the direction stays.
 */
export function botsOrderingWithField(
  current: BotsOrdering,
  field: SortField,
): SortMode {
  if (current !== null) return { field, direction: current.direction };
  return {
    field,
    direction:
      field === SORT_FIELD.Name ? SORT_DIRECTION.Asc : SORT_DIRECTION.Desc,
  };
}
