import * as Y from "yjs";
import { containsDeleteRanges } from "../body-update-coverage";

/** The server copy this pass places onto, and the candidate as the pass found it. */
export interface HeldBodyHead {
  readonly authority: Y.Snapshot;
  readonly start: Y.Snapshot;
}

function holdsItem(snapshot: Y.Snapshot, id: Y.ID, length: number): boolean {
  return id.clock + length <= (snapshot.sv.get(id.client) ?? 0);
}

function deletedIn(snapshot: Y.Snapshot, { id, length }: Y.Item): boolean {
  return containsDeleteRanges(snapshot.ds, {
    clients: new Map([[id.client, [{ clock: id.clock, len: length }]]]),
  });
}

/** The items of a Yjs type: its children in order, and its attributes. */
interface YjsItems {
  readonly _start: Y.Item | null;
  readonly _map: Map<string, Y.Item>;
}

/**
 * Whether the server holds every item and deletion in `type` that the
 * candidate had before this pass. What the pass itself wrote is sent with it.
 * Words shown only in this window are not in the head and do not prove that
 * the head holds the writer's own words.
 */
function heldByHead(
  type: YjsItems,
  { authority, start }: HeldBodyHead,
): boolean {
  const items: Y.Item[] = [];
  for (let item = type._start; item !== null; item = item.right)
    items.push(item);
  for (const item of type._map.values()) items.push(item);
  for (const item of items) {
    if (!holdsItem(start, item.id, 1)) continue;
    if (!holdsItem(authority, item.id, item.length)) {
      if (!item.deleted || !deletedIn(start, item)) return false;
      continue;
    }
    if (item.deleted && deletedIn(start, item) && !deletedIn(authority, item))
      return false;
    if (
      !item.deleted &&
      item.content instanceof Y.ContentType &&
      !heldByHead(item.content.type, { authority, start })
    )
      return false;
  }
  return true;
}

/** The body one staging pass places onto. */
export class ServedBody {
  /** Every translation in this pass writes under this one Yjs client. */
  readonly client = crypto.getRandomValues(new Uint32Array(1))[0];

  /** `head`: null when the server's copy is not known. */
  constructor(private readonly head: HeldBodyHead | null) {}

  /** Whether the server holds `seed`'s block as the candidate had it before this pass. */
  serves(seed: { readonly child: Y.XmlElement | Y.XmlText }): boolean {
    return this.head !== null && heldByHead(seed.child, this.head);
  }
}
