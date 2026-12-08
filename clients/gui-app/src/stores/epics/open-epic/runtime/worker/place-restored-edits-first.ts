import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import * as Y from "yjs";
import { isRecord } from "@/lib/editor/prosemirror-json";

interface ClockRange {
  readonly clock: number;
  readonly end: number;
}

type Inserted = ReadonlyMap<number, readonly ClockRange[]>;

/** The items `updates` insert that the state vector `seeded` does not hold, by client. */
function insertedBy(
  updates: readonly Uint8Array[],
  seeded: ReadonlyMap<number, number>,
): Inserted {
  const inserted = new Map<number, ClockRange[]>();
  for (const update of updates) {
    for (const struct of Y.decodeUpdate(update).structs) {
      if (!(struct instanceof Y.Item)) continue;
      const { client, clock } = struct.id;
      const start = Math.max(clock, seeded.get(client) ?? 0);
      const end = clock + struct.length;
      if (start >= end) continue;
      const ranges = inserted.get(client) ?? [];
      ranges.push({ clock: start, end });
      inserted.set(client, ranges);
    }
  }
  return inserted;
}

function holds(inserted: Inserted, id: Y.ID): boolean {
  return (
    inserted
      .get(id.client)
      ?.some((range) => range.clock <= id.clock && id.clock < range.end) ??
    false
  );
}

function contains(item: Y.Item, id: Y.ID): boolean {
  return (
    item.id.client === id.client &&
    item.id.clock <= id.clock &&
    id.clock < item.id.clock + item.length
  );
}

/** How far `item` moves an index in its parent: characters in text, one per child. */
function width(item: Y.Item, text: boolean): number {
  if (item.deleted || !item.countable) return 0;
  return text ? item.length : 1;
}

interface Move {
  /** The index just after the restored items' origin, where they belong. */
  readonly at: number;
  /** The restored items' index, and how many they span. */
  readonly from: number;
  readonly length: number;
}

/**
 * The first run of restored items in `items` that something not restored
 * sits in front of, between the run and the item it was typed after.
 */
function firstMisplacedRun(
  items: readonly Y.Item[],
  restored: Inserted,
  text: boolean,
): Move | null {
  let index = 0;
  while (index < items.length) {
    const first = items[index];
    if (!holds(restored, first.id)) {
      index += 1;
      continue;
    }
    let end = index;
    let length = 0;
    while (end < items.length && holds(restored, items[end].id)) {
      length += width(items[end], text);
      end += 1;
    }
    const origin = first.origin;
    let before = index - 1;
    while (before >= 0 && (origin === null || !contains(items[before], origin)))
      before -= 1;
    const between = items.slice(before + 1, index);
    if (
      length > 0 &&
      (origin === null || before >= 0) &&
      between.some((item) => !holds(restored, item.id) && width(item, text) > 0)
    ) {
      const at = items
        .slice(0, before + 1)
        .reduce((sum, item) => sum + width(item, text), 0);
      const from = items
        .slice(0, index)
        .reduce((sum, item) => sum + width(item, text), 0);
      return { at, from, length };
    }
    index = end;
  }
  return null;
}

/** Answers false, moving nothing, when the text does not read as runs. */
function moveText(text: Y.XmlText, { at, from, length }: Move): boolean {
  const slice: { insert: unknown; attributes: unknown }[] = [];
  let offset = 0;
  const delta: unknown = text.toDelta();
  if (!Array.isArray(delta)) return false;
  for (const value of delta) {
    const op: unknown = value;
    if (!isRecord(op) || op.insert === undefined) return false;
    const insert = op.insert;
    const span = typeof insert === "string" ? insert.length : 1;
    const start = Math.max(from, offset);
    const stop = Math.min(from + length, offset + span);
    if (start < stop) {
      slice.push({
        insert:
          typeof insert === "string"
            ? insert.slice(start - offset, stop - offset)
            : insert,
        // An insert without attributes is written without the formatting
        // around its new place.
        attributes: op.attributes ?? {},
      });
    }
    offset += span;
  }
  text.delete(from, length);
  text.applyDelta(at === 0 ? slice : [{ retain: at }, ...slice]);
  return true;
}

/** Answers false, moving nothing, when a child is of a kind the body never holds. */
function moveChildren(
  parent: Y.XmlFragment,
  { at, from, length }: Move,
): boolean {
  const children = parent.slice(from, from + length);
  const moved: (Y.XmlElement | Y.XmlText)[] = [];
  for (const child of children) {
    if (!(child instanceof Y.XmlElement || child instanceof Y.XmlText))
      return false;
    moved.push(child.clone());
  }
  parent.delete(from, length);
  parent.insert(at, moved);
  return true;
}

/** Places the restored items inside `type`, then `type`'s own. */
function placeWithin(
  type: Y.XmlFragment | Y.XmlText,
  restored: Inserted,
): void {
  for (const item of Y.getTypeChildren(type)) {
    if (item.deleted || !(item.content instanceof Y.ContentType)) continue;
    const child: unknown = item.content.type;
    if (child instanceof Y.XmlFragment || child instanceof Y.XmlText)
      placeWithin(child, restored);
  }
  const text = type instanceof Y.XmlText;
  // Each move deletes the run it places, so the walk ends.
  let move = firstMisplacedRun(Y.getTypeChildren(type), restored, text);
  while (move !== null) {
    const moved =
      type instanceof Y.XmlText
        ? moveText(type, move)
        : moveChildren(type, move);
    if (!moved) return;
    move = firstMisplacedRun(Y.getTypeChildren(type), restored, text);
  }
}

/**
 * Puts the words an earlier run of the app kept on the device ahead of
 * anything typed at the same place since, in `fresh`'s body, and answers the
 * update that does so, or null when they already are.
 *
 * Yjs orders two insertions typed after the same item by their writers'
 * client ids, so words typed while the restored ones waited could land before
 * them. The restored items stay in the history, deleted, and their content is
 * written again right after the item they were typed after: the device's copy
 * of them then applies as a no-op, and each word is there once.
 *
 * Only items this install placed are moved, those `seeded` (the state vector
 * before staging) does not hold. Restored words an earlier install already
 * showed stay where they are, so words typed in front of them since stay in
 * front of them.
 */
export function placeRestoredEditsFirst(
  artifactId: string,
  fresh: Y.Doc,
  restored: readonly Uint8Array[],
  seeded: ReadonlyMap<number, number>,
): Uint8Array | null {
  const bodyName = artifactBodyFragmentName(artifactId);
  if (restored.length === 0 || !fresh.share.has(bodyName)) return null;
  const inserted = insertedBy(restored, seeded);
  if (inserted.size === 0) return null;
  const updates: Uint8Array[] = [];
  const record = (update: Uint8Array): void => {
    updates.push(update);
  };
  fresh.on("update", record);
  try {
    fresh.transact(() => {
      placeWithin(fresh.getXmlFragment(bodyName), inserted);
    });
  } finally {
    fresh.off("update", record);
  }
  return updates.length === 0 ? null : Y.mergeUpdates(updates);
}
