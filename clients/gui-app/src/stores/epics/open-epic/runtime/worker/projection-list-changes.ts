/**
 * The chat list crosses the worker bridge as what changed in it.
 *
 * A structured clone copies a projection key whole. In an epic with thousands
 * of chats, one renamed chat copied every row, and the store then compared
 * every row in depth to find the one that moved. The worker already knows which
 * rows those are: a row that did not change keeps its reference. So once a list
 * has crossed whole, only the rows whose reference moved cross, and the window
 * puts them into the list it received before, whose other rows keep theirs.
 *
 * One sender and one receiver live as long as one bridge, which delivers every
 * message once and in order, so a change always meets the list it was made
 * against.
 */

/** Slices made of tables (id to row) and id lists, which grow with the epic. */
const listKeys = () => ["chats", "chatRecords", "tree"] as const;

type Table = Readonly<Record<string, unknown>>;
type ListFields = Readonly<Record<string, Table | readonly unknown[]>>;

interface TableChange {
  readonly set: Table;
  readonly removed: readonly string[];
}

type ListChange =
  | {
      readonly key: string;
      /** Id lists that moved, whole: they are short beside the rows. */
      readonly ids: Readonly<Record<string, readonly unknown[]>>;
      readonly tables: Readonly<Record<string, TableChange>>;
    }
  /** The same object as another key of this message, and so again on arrival. */
  | { readonly key: string; readonly sameAs: string };

type Projection = Readonly<Record<string, unknown>>;

/** What a message carries beside its whole keys. */
interface WithListChanges extends Projection {
  readonly listChanges: readonly ListChange[];
}

function tableChange(held: Table, next: Table): TableChange {
  const set: Record<string, unknown> = {};
  for (const id of Object.keys(next)) {
    if (!Object.hasOwn(held, id) || held[id] !== next[id]) set[id] = next[id];
  }
  return {
    set,
    removed: Object.keys(held).filter((id) => !Object.hasOwn(next, id)),
  };
}

function listChange(
  key: string,
  held: ListFields,
  next: ListFields,
): ListChange {
  const ids: Record<string, readonly unknown[]> = {};
  const tables: Record<string, TableChange> = {};
  for (const [name, field] of Object.entries(next)) {
    const before = held[name];
    if (before === field) continue;
    if (isIds(field)) ids[name] = field;
    else tables[name] = tableChange(isIds(before) ? {} : before, field);
  }
  return { key, ids, tables };
}

function isIds(field: Table | readonly unknown[]): field is readonly unknown[] {
  return Array.isArray(field);
}

/** The worker's end: replaces each list it has sent before with its change. */
export function createListChangeSender(): (value: Projection) => Projection {
  const sent = new Map<string, ListFields>();
  return (value) => {
    const message: Record<string, unknown> = { ...value };
    const listChanges: ListChange[] = [];
    const keyOf = new Map<ListFields, string>();
    for (const key of listKeys()) {
      if (value[key] === undefined) continue;
      const next = value[key] as ListFields;
      const held = sent.get(key);
      sent.set(key, next);
      const sameAs = keyOf.get(next);
      if (sameAs === undefined) keyOf.set(next, key);
      if (held === undefined) continue;
      delete message[key];
      listChanges.push(
        sameAs === undefined ? listChange(key, held, next) : { key, sameAs },
      );
    }
    return listChanges.length === 0 ? value : { ...message, listChanges };
  };
}

/** The window's end: puts every list back together, whole. */
export function createListChangeReceiver(): (value: unknown) => unknown {
  const received = new Map<string, ListFields>();
  return (value) => {
    if (typeof value !== "object" || value === null) return value;
    const { listChanges = [], ...projection } =
      value as Partial<WithListChanges>;
    const whole: Record<string, unknown> = projection;
    for (const key of listKeys()) {
      if (whole[key] !== undefined) received.set(key, whole[key] as ListFields);
    }
    for (const change of listChanges) {
      const next =
        "sameAs" in change
          ? received.get(change.sameAs)
          : withListChange(received.get(change.key), change);
      if (next === undefined) {
        throw new Error(`[open-epic] a change of ${change.key} came before it`);
      }
      received.set(change.key, next);
      whole[change.key] = next;
    }
    return whole;
  };
}

function withListChange(
  held: ListFields | undefined,
  change: Exclude<ListChange, { readonly sameAs: string }>,
): ListFields | undefined {
  if (held === undefined) return undefined;
  const next: Record<string, Table | readonly unknown[]> = {
    ...held,
    ...change.ids,
  };
  for (const [name, { set, removed }] of Object.entries(change.tables)) {
    const table: Record<string, unknown> = { ...held[name], ...set };
    for (const id of removed) delete table[id];
    next[name] = table;
  }
  return next;
}
