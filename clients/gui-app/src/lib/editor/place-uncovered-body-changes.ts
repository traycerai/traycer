import type { Fragment, Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  canonicalJsonStringify,
  isJsonValue,
} from "@traycer/protocol/persistence/chat-sync/json";
import * as Y from "yjs";

/** Evidence recorded by the held-window rule for a carry's source. */
export type ProvedBodyPlacement = "by-block" | "by-word";

type BodyChild = Y.XmlElement | Y.XmlText;

export interface ReplayBody {
  readonly doc: ProseMirrorNode;
  readonly fragment: Y.XmlFragment;
  readonly values: ReadonlyMap<BodyChild, ProseMirrorNode | Fragment>;
}

export type ChildPlacement =
  | { readonly kind: "keep"; readonly seed: BodyChild }
  | { readonly kind: "insert"; readonly local: BodyChild }
  | {
      readonly kind: "text";
      readonly base: Y.XmlText;
      readonly local: Y.XmlText;
      readonly seed: Y.XmlText;
    }
  | {
      readonly kind: "text-run";
      readonly seed: Y.XmlText;
      readonly leaves: readonly Y.XmlText[];
      readonly base: readonly Y.XmlText[];
      readonly local: readonly Y.XmlText[];
    }
  | {
      readonly kind: "element";
      readonly base: Y.XmlElement;
      readonly local: Y.XmlElement;
      readonly seed: Y.XmlElement;
      readonly children: readonly ChildPlacement[];
    };

function children(parent: Y.XmlFragment): BodyChild[] {
  return parent.toArray().map((child) => {
    if (child instanceof Y.XmlElement || child instanceof Y.XmlText)
      return child;
    throw new Error("Unreadable body child");
  });
}

function identity(child: BodyChild): string {
  const id = Y.createRelativePositionFromTypeIndex(child, 0, -1).type;
  if (id === null) throw new Error("Missing body element identity");
  return `${String(id.client)}:${String(id.clock)}`;
}

interface Block {
  readonly child: BodyChild;
  readonly key: string;
  readonly id: string;
}

function blocks(body: ReplayBody): Block[] {
  return children(body.fragment).map((child) => {
    const json: unknown = body.values.get(child)?.toJSON();
    if (!isJsonValue(json)) throw new Error("Unreadable body value");
    return { child, key: canonicalJsonStringify(json), id: identity(child) };
  });
}

type Match = readonly [number, number];

/** Hirschberg's LCS uses one row per pass. The primary score counts exact
 * content matches. Ties favor positional replacements
 * over a spurious delete and insert on opposite sides of an equal twin. */
function scores(
  base: readonly Block[],
  side: readonly Block[],
  weight: number,
) {
  const row = new Float64Array(side.length + 1);
  for (const block of base) {
    let diagonal = 0;
    for (let index = 0; index < side.length; index++) {
      const other = side[index];
      const above = row[index + 1];
      const exact = block.key === other.key;
      const match = diagonal + 1 + (exact ? weight : 0);
      row[index + 1] = Math.max(above, row[index], match);
      diagonal = above;
    }
  }
  return row;
}

function align(base: readonly Block[], side: readonly Block[]): Match[] {
  const weight = Math.min(base.length, side.length) + 1;
  const matches: Match[] = [];
  function visit(
    left: readonly Block[],
    right: readonly Block[],
    i: number,
    j: number,
  ): void {
    if (!left.length || !right.length) return;
    if (left.length === 1) {
      const index = right.findIndex((block) => block.key === left[0].key);
      if (index >= 0) matches.push([i, j + index]);
      return;
    }
    const middle = Math.floor(left.length / 2);
    const first = left.slice(0, middle);
    const last = left.slice(middle);
    const prefix = scores(first, right, weight);
    const suffix = scores(last.toReversed(), right.toReversed(), weight);
    let split = 0;
    let best = -1;
    for (let k = 0; k <= right.length; k++) {
      const score = prefix[k] + suffix[right.length - k];
      if (score > best) {
        best = score;
        split = k;
      }
    }
    visit(first, right.slice(0, split), i, j);
    visit(last, right.slice(split), i + middle, j + split);
  }
  visit(base, side, 0, 0);
  return matches;
}

/** A recreated equal block may be an LCS match across an edited survivor.
 * A shared source item identifies the survivor exactly. Use the content
 * alignment between those items, without assigning the moved copy its ID. */
function authoredMatches(
  base: readonly Block[],
  side: readonly Block[],
): Match[] {
  const source = new Map(base.map((block, index) => [block.id, index]));
  const shared: Match[] = [];
  for (const [j, block] of side.entries()) {
    const i = source.get(block.id);
    if (i !== undefined) shared.push([i, j]);
  }
  const matches: Match[] = [];
  let start = 0;
  let otherStart = 0;
  for (const [end, otherEnd] of [...shared, [base.length, side.length]]) {
    if (end > start && otherEnd > otherStart) {
      for (const [i, j] of align(
        base.slice(start, end),
        side.slice(otherStart, otherEnd),
      ))
        matches.push([start + i, otherStart + j]);
    }
    if (end < base.length) matches.push([end, otherEnd]);
    start = end + 1;
    otherStart = otherEnd + 1;
  }
  return matches;
}

/** Unmatched blocks replace base blocks in order. Surplus blocks are
 * insertions at the boundary immediately following the replaced range. */
function project(
  base: readonly Block[],
  side: readonly Block[],
  matches: Match[],
) {
  const slots = new Map<number, Block>();
  const inserts = new Map<number, readonly Block[]>();
  let i = 0;
  let j = 0;
  for (const [end, otherEnd] of [...matches, [base.length, side.length]]) {
    while (i < end && j < otherEnd) slots.set(i++, side[j++]);
    if (j < otherEnd) inserts.set(end, side.slice(j, otherEnd));
    if (end < base.length) slots.set(end, side[otherEnd]);
    i = end + 1;
    j = otherEnd + 1;
  }
  return { slots, inserts };
}

/** The seed subtree equals the authored basis. Replay only the real source
 * operations, leaving the destination character and element IDs live. */
function editEqualSeed(
  base: BodyChild,
  local: BodyChild,
  seed: BodyChild,
): ChildPlacement {
  if (
    base instanceof Y.XmlText &&
    local instanceof Y.XmlText &&
    seed instanceof Y.XmlText
  )
    return { kind: "text", base, local, seed };
  if (
    !(
      base instanceof Y.XmlElement &&
      local instanceof Y.XmlElement &&
      seed instanceof Y.XmlElement
    )
  )
    throw new Error("Incompatible body counterpart");
  const seeded = children(seed);
  const before = children(base);
  const after = children(local);
  const partitionChanged =
    before.length !== seeded.length ||
    before.some(
      (child, index) =>
        child instanceof Y.XmlText &&
        (!(seeded[index] instanceof Y.XmlText) ||
          child.length !== seeded[index].length),
    );
  if (partitionChanged) {
    const parts = partitionedChildren(before, after, seeded);
    return { kind: "element", base, local, seed, children: parts };
  }
  const source = new Map(
    before.map((child, index) => [identity(child), index]),
  );
  const parts = after.map((child): ChildPlacement => {
    const index = source.get(identity(child));
    return index === undefined
      ? { kind: "insert", local: child }
      : editEqualSeed(before[index], child, seeded[index]);
  });
  return { kind: "element", base, local, seed, children: parts };
}

/** Text runs can have different leaf boundaries on either side of a mention,
 * hard break or other inline element in two otherwise equal paragraphs. */
function inlineRuns(parts: BodyChild[]) {
  const runs: Y.XmlText[][] = [[]];
  const elements: Y.XmlElement[] = [];
  for (const child of parts) {
    if (child instanceof Y.XmlText) runs[elements.length].push(child);
    else {
      elements.push(child);
      runs.push([]);
    }
  }
  return { runs, elements };
}

class StraddledTextRun extends Error {}

function partitionedChildren(
  before: BodyChild[],
  after: BodyChild[],
  seeded: BodyChild[],
): ChildPlacement[] {
  const base = inlineRuns(before);
  const seed = inlineRuns(seeded);
  const local = inlineRuns(after);
  if (base.elements.length !== seed.elements.length)
    throw new Error("Incompatible inline elements");
  const elementSlots = new Map(
    base.elements.map((child, i) => [identity(child), i]),
  );
  const textSlots = new Map(
    base.runs.flatMap((run, i) =>
      run.map((child) => [identity(child), i] as const),
    ),
  );
  const claimed = new Set<number>();
  const parts: ChildPlacement[] = [];
  for (const [i, run] of local.runs.entries()) {
    const slots = new Set(
      run.flatMap((child) => {
        const slot = textSlots.get(identity(child));
        return slot === undefined ? [] : [slot];
      }),
    );
    const leaves: Y.XmlText[] = [];
    const original: Y.XmlText[] = [];
    for (const slot of slots) {
      if (claimed.has(slot))
        throw new StraddledTextRun(
          "Cannot split an independently partitioned text run",
        );
      claimed.add(slot);
      leaves.push(...seed.runs[slot]);
      original.push(...base.runs[slot]);
    }
    if (leaves.length) {
      parts.push({
        kind: "text-run",
        seed: leaves[0],
        leaves,
        base: original,
        local: run,
      });
      for (const leaf of leaves.slice(1))
        parts.push({ kind: "keep", seed: leaf });
    } else {
      for (const child of run) parts.push({ kind: "insert", local: child });
    }
    const element = local.elements.at(i);
    if (element) {
      const slot = elementSlots.get(identity(element));
      parts.push(
        slot === undefined
          ? { kind: "insert", local: element }
          : editEqualSeed(base.elements[slot], element, seed.elements[slot]),
      );
    }
  }
  return parts;
}

function mergeSlot(
  base: Block | undefined,
  authored: Block | undefined,
  seed: Block | undefined,
): Block[] {
  const theirs = seed ? [seed] : [];
  const ours = authored ? [authored] : [];
  const theirKey = seed?.key;
  const ourKey = authored?.key;
  const baseKey = base?.key;
  const sameBasis = theirKey === baseKey;
  if (ourKey === theirKey && (!sameBasis || authored?.id === base?.id))
    return theirs;
  if (sameBasis) return ours;
  if (ourKey === baseKey) return theirs;
  return [...theirs, ...ours];
}

export function placeAuthoredBodyChanges(
  original: ReplayBody,
  local: ReplayBody,
  fresh: ReplayBody,
): readonly ChildPlacement[] {
  const base = blocks(original);
  const seed = blocks(fresh);
  const edited = blocks(local);
  const authored = project(base, edited, authoredMatches(base, edited));
  const peer = project(base, seed, align(base, seed));
  const merged: Block[] = [];
  for (let index = 0; index <= base.length; index++) {
    const localInsert = authored.inserts.get(index) ?? [];
    const peerInsert = peer.inserts.get(index) ?? [];
    for (let k = 0; k < Math.max(localInsert.length, peerInsert.length); k++)
      merged.push(...mergeSlot(undefined, localInsert[k], peerInsert[k]));
    merged.push(
      ...mergeSlot(
        base[index],
        authored.slots.get(index),
        peer.slots.get(index),
      ),
    );
  }
  return writePlan(base, seed, peer.slots, merged);
}

function writePlan(
  base: Block[],
  seed: Block[],
  slots: Map<number, Block>,
  merged: Block[],
): ChildPlacement[] {
  const indices = new Map(seed.map((block, index) => [block, index]));
  const explicit = merged.filter((block) => indices.has(block));
  const sources = new Map(base.map((block, index) => [block.id, index]));
  let previous = -1;
  let next = 0;
  return merged.flatMap((block): ChildPlacement[] => {
    const kept = indices.get(block);
    if (kept !== undefined) {
      previous = kept;
      next++;
      return [{ kind: "keep", seed: block.child }];
    }
    const index = sources.get(block.id);
    if (index !== undefined) {
      const target = slots.get(index);
      const position = target && indices.get(target);
      if (
        target?.key === base[index].key &&
        position !== undefined &&
        position > previous &&
        position < (indices.get(explicit[next]) ?? seed.length)
      ) {
        previous = position;
        try {
          return [editEqualSeed(base[index].child, block.child, target.child)];
        } catch (error) {
          if (!(error instanceof StraddledTextRun)) throw error;
          // A new inline element cuts through a destination leaf. Keep the
          // peer's addressable text and place the whole authored variant.
          return [
            { kind: "keep", seed: target.child },
            { kind: "insert", local: block.child },
          ];
        }
      }
    }
    return [{ kind: "insert", local: block.child }];
  });
}
