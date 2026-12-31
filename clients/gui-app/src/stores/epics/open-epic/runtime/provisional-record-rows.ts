/**
 * The rows a session swapped out in place was showing, held by its successor
 * until something the successor hears settles each one.
 *
 * A successor is installed once its snapshot is ready, and its record rows come
 * only from its own list read, which starts after it is mounted. Without these
 * the agents list is empty for that round trip, and for as long as the
 * successor's host lists fewer chats than the task has: a host is the authority
 * only for the chats that live on it, and its copy of the others can be
 * unfilled. They are display rows, not records: held beside a record table's
 * rows and unioned in at publish behind every real row and stand-in, the way
 * pending creations are, so nothing reconciles against them. No write may act
 * on one: the store publishes which rows they are (`RecordStandIns`).
 */

export interface SliceOf<TRow> {
  readonly byId: Readonly<Record<string, TRow>>;
  readonly allIds: readonly string[];
}

/** A row to hold, and what the table needs to remember about where it came from. */
export interface ProvisionalEntry<TRow, TSource> {
  readonly row: TRow;
  readonly source: TSource;
}

export interface ProvisionalRecordRows<
  TRow extends { readonly id: string },
  TSource,
> {
  /**
   * Replaces the held rows with `entries`, as `viewerUserId` was shown them.
   * Refused once the table's first list answer has landed or its read failed.
   * A row dropped since this table was created is never held again.
   */
  carry(
    entries: readonly ProvisionalEntry<TRow, TSource>[],
    viewerUserId: string,
  ): boolean;
  /** A list answer landed: drop the rows it settles, and hold no later carry. */
  answer(settles: (entry: ProvisionalEntry<TRow, TSource>) => boolean): void;
  /**
   * The list read failed: drop them all, unless an answer landed before. One
   * failed poll says nothing about rows an answer has left. Whether any went.
   */
  retire(): boolean;
  /**
   * The table observed `viewerUserId` as a new viewer: drop the held rows
   * unless they were carried for it. Later carries stay open; only the list
   * answer ends them.
   */
  dropUnlessFor(viewerUserId: string | null): void;
  /**
   * Drop one row for good: its chat was removed, deleted, served, or never
   * created. Remembered even when no row is held, so no later carry brings it
   * back. Whether a held row went.
   */
  drop(id: string): boolean;
  /** The held row `id`, as carried. */
  peek(id: string): ProvisionalEntry<TRow, TSource> | undefined;
  /**
   * `slice` with every held row it does not already carry appended, and the
   * entries appended. Shown only to the viewer they were carried for. `slice`
   * is returned by reference when nothing is added.
   */
  union(
    slice: SliceOf<TRow>,
    currentUserId: string | null,
  ): ProvisionalUnion<TRow, TSource>;
}

export interface ProvisionalUnion<TRow, TSource> {
  readonly slice: SliceOf<TRow>;
  readonly shown: readonly ProvisionalEntry<TRow, TSource>[];
}

export function createProvisionalRecordRows<
  TRow extends { readonly id: string },
  TSource,
>(): ProvisionalRecordRows<TRow, TSource> {
  let held = new Map<string, ProvisionalEntry<TRow, TSource>>();
  const dropped = new Set<string>();
  let viewer: string | null = null;
  let closed = false;

  return {
    carry(entries, viewerUserId) {
      if (closed) return false;
      const next = new Map<string, ProvisionalEntry<TRow, TSource>>();
      for (const entry of entries) {
        if (!dropped.has(entry.row.id)) next.set(entry.row.id, entry);
      }
      if (next.size === 0 && held.size === 0) return false;
      held = next;
      viewer = viewerUserId;
      return true;
    },
    answer(settles) {
      closed = true;
      dropped.clear();
      for (const [id, entry] of held) {
        if (settles(entry)) held.delete(id);
      }
    },
    retire() {
      if (closed) return false;
      closed = true;
      dropped.clear();
      if (held.size === 0) return false;
      held = new Map();
      return true;
    },
    dropUnlessFor(viewerUserId) {
      if (viewerUserId !== viewer) held = new Map();
    },
    drop(id) {
      if (!closed) dropped.add(id);
      return held.delete(id);
    },
    peek(id) {
      return held.get(id);
    },
    union(slice, currentUserId) {
      const shown: ProvisionalEntry<TRow, TSource>[] = [];
      if (currentUserId !== null && currentUserId === viewer) {
        for (const [id, entry] of held) {
          if (!Object.hasOwn(slice.byId, id)) shown.push(entry);
        }
      }
      if (shown.length === 0) return { slice, shown };
      const byId: Record<string, TRow> = { ...slice.byId };
      const allIds = [...slice.allIds];
      for (const entry of shown) {
        byId[entry.row.id] = entry.row;
        allIds.push(entry.row.id);
      }
      return { slice: { byId, allIds }, shown };
    },
  };
}
