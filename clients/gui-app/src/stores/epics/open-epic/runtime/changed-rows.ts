/** A table's rows by id. */
type Rows = Readonly<Record<string, unknown>>;

/**
 * Which rows moved between a table's rows and the ones they were made from.
 *
 * A change names its rows as it crosses from the worker. Without that, every
 * reader of a large task's chats has to compare thousands of rows to find the
 * one that changed. The earlier rows are held weakly, so a table never keeps
 * its whole history.
 */
const origins = new WeakMap<
  object,
  { readonly from: WeakRef<Rows>; readonly changed: readonly string[] }
>();

/** `next` is `from` with the rows of `changed` replaced: same ids, same order. */
export function noteChangedRows(
  next: Rows,
  from: Rows,
  changed: readonly string[],
): void {
  origins.set(next, { from: new WeakRef(from), changed });
}

/** What `next` was made from, and the ids whose rows were replaced for it. */
export function rowsOrigin(
  next: object,
): { readonly from: Rows; readonly changed: readonly string[] } | null {
  const origin = origins.get(next);
  const from = origin?.from.deref();
  return origin === undefined || from === undefined
    ? null
    : { from, changed: origin.changed };
}

/**
 * The ids whose rows differ between `from` and `next`; every other id holds
 * the same object in both, in the same order. `null` when that is not known.
 */
export function changedRows(from: Rows, next: Rows): readonly string[] | null {
  if (from === next) return [];
  const origin = rowsOrigin(next);
  return origin?.from === from ? origin.changed : null;
}
