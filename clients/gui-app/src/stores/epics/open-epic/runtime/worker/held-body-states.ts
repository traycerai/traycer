import * as Y from "yjs";
import type { ArtifactBodyReplaySource } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";

/** Each block element's content key, by Yjs identity, or null if unreadable. */
export type ReadBlockKeys = (doc: Y.Doc) => ReadonlyMap<string, string> | null;

interface HeldKey {
  readonly from: number;
  readonly key: string | null;
}

/** The server copy this pass places onto, and the candidate as the pass found it. */
export interface HeldBodyHead {
  readonly authority: Y.Snapshot;
  readonly start: Y.Snapshot;
}

function holdsItem(snapshot: Y.Snapshot, id: Y.ID, length: number): boolean {
  return id.clock + length <= (snapshot.sv.get(id.client) ?? 0);
}

function deletedIn(snapshot: Y.Snapshot, item: Y.Item): boolean {
  const last = Y.createID(item.id.client, item.id.clock + item.length - 1);
  return Y.isDeleted(snapshot.ds, item.id) && Y.isDeleted(snapshot.ds, last);
}

/**
 * Whether the server holds every item and deletion in `type` that the
 * candidate had before this pass. What the pass itself wrote is sent with it.
 * Words shown only in this window are not in the head and do not prove that
 * the head holds the writer's own words.
 */
/** The items of a Yjs type: its children in order, and its attributes. */
interface YjsItems {
  readonly _start: Y.Item | null;
  readonly _map: Map<string, Y.Item>;
}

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

/** What one forward walk has read so far. */
interface Walked {
  readonly from: number;
  to: number;
  readonly blocks: Map<string, HeldKey[]>;
  present: ReadonlySet<string>;
}

/**
 * The writer's own body states for one staging pass: the state after each
 * held edit, in the order the pass places them. A head paragraph equal to
 * one of them already holds the writer's words up to that edit.
 *
 * The states are read in one forward walk, the first time a placement asks,
 * and kept for the pass. A pass staged in steps adds the next step's states;
 * the walk then continues from where it stopped.
 */
export class HeldBodyStates {
  /** Every translation in this pass writes under this one Yjs client. */
  readonly client = crypto.getRandomValues(new Uint32Array(1))[0];
  private readonly states: (() => ArtifactBodyReplaySource | null)[] = [];
  private walked: Walked | null = null;

  constructor(
    private readonly read: ReadBlockKeys,
    private readonly head: HeldBodyHead | null,
  ) {}

  /** Adds the next held edits; returns the index of the first. */
  extend(states: readonly (() => ArtifactBodyReplaySource | null)[]): number {
    const first = this.states.length;
    this.states.push(...states);
    return first;
  }

  /**
   * Whether the server's `seed` block is one of `blocks` as the writer held it
   * after held edit `index` or a later one.
   */
  holds(
    index: number,
    blocks: Iterable<string>,
    seed: { readonly key: string; readonly child: Y.XmlElement | Y.XmlText },
  ): boolean {
    if (this.head === null || !heldByHead(seed.child, this.head)) return false;
    const { key } = seed;
    const walked = this.walkedFrom(index);
    for (const block of blocks) {
      const history = walked.blocks.get(block) ?? [];
      let current: string | null = null;
      for (const entry of history) {
        if (entry.from <= index) current = entry.key;
        else if (entry.key === key) return true;
      }
      if (current === key) return true;
    }
    return false;
  }

  /** The content key of the first of `blocks` that the last held edit leaves. */
  last(index: number, blocks: Iterable<string>): string | null {
    const walked = this.walkedFrom(index);
    for (const block of blocks) {
      const key = walked.blocks.get(block)?.at(-1)?.key;
      if (key !== undefined && key !== null) return key;
    }
    return null;
  }

  private walkedFrom(index: number): Walked {
    if (this.walked === null || index < this.walked.from)
      this.walked = {
        from: index,
        to: index,
        blocks: new Map(),
        present: new Set(),
      };
    this.walk(this.walked);
    return this.walked;
  }

  /** Whether the server holds `seed`'s block as the candidate had it before this pass. */
  served(seed: { readonly child: Y.XmlElement | Y.XmlText }): boolean {
    return this.head !== null && heldByHead(seed.child, this.head);
  }

  private walk(walked: Walked): void {
    const { blocks } = walked;
    let running: { doc: Y.Doc; endpoint: Uint8Array } | null = null;
    try {
      for (; walked.to < this.states.length; walked.to++) {
        const index = walked.to;
        const source = this.states[index]();
        if (source === null) continue;
        if (
          running === null ||
          !("rawUpdate" in source) ||
          !(source.rawUpdate instanceof Uint8Array) ||
          source.baseUpdate !== running.endpoint
        ) {
          running?.doc.destroy();
          running = { doc: new Y.Doc(), endpoint: source.localUpdate };
          Y.applyUpdate(running.doc, source.localUpdate);
        } else {
          Y.applyUpdate(running.doc, source.rawUpdate);
          running.endpoint = source.localUpdate;
        }
        const keys = this.read(running.doc) ?? new Map<string, string>();
        for (const block of walked.present)
          if (!keys.has(block))
            blocks.get(block)?.push({ from: index, key: null });
        for (const [block, key] of keys) {
          const history = blocks.get(block);
          if (history === undefined) blocks.set(block, [{ from: index, key }]);
          else if (history[history.length - 1].key !== key)
            history.push({ from: index, key });
        }
        walked.present = new Set(keys.keys());
      }
    } finally {
      running?.doc.destroy();
    }
  }
}
