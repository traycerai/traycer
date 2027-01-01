import {
  compareByField,
  isSortDirection,
  isSortField,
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

/** Stored sorts are shared by the layout default and each task's menu. */
export function isBotsSort(value: unknown): value is SortMode {
  return (
    typeof value === "object" &&
    value !== null &&
    "field" in value &&
    isSortField(value.field) &&
    "direction" in value &&
    isSortDirection(value.direction)
  );
}

export function sameBotsOrdering(
  a: BotsOrdering | undefined,
  b: BotsOrdering | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a?.field === b?.field && a?.direction === b?.direction;
}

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
 * which for bots is Custom's, so the order is total and the same on every
 * draw. Custom returns `rows` itself.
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

/** What a sort reads of a thread or worker: its keys, and its chat's id. */
export interface StartedOrderingKeys extends OrderingKeys {
  readonly id: string;
}

/**
 * Threads or workers under `ordering`. Rows the field ties go newest started
 * first, then by id, whichever way the sort runs and whatever state they are
 * in. Custom returns `rows` itself.
 */
export function inBotsOrderingByStart<T>(
  rows: ReadonlyArray<T>,
  keysOf: (row: T) => StartedOrderingKeys,
  ordering: BotsOrdering,
): ReadonlyArray<T> {
  if (ordering === null || rows.length < 2) return rows;
  const sign = ordering.direction === SORT_DIRECTION.Asc ? 1 : -1;
  return rows
    .map((row) => ({ row, keys: keysOf(row) }))
    .sort(
      (left, right) =>
        sign * compareByField(left.keys, right.keys, ordering.field) ||
        right.keys.createdAt - left.keys.createdAt ||
        compareIds(left.keys.id, right.keys.id),
    )
    .map(({ row }) => row);
}

function compareIds(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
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
