import type { Fragment, Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  canonicalJsonStringify,
  isJsonValue,
} from "@traycer/protocol/persistence/chat-sync/json";
import * as Y from "yjs";
import { joinTypedText, keepsWordsOf, textChanges } from "./join-typed-text";
import { isRecord } from "./prosemirror-json";

export type TextOperation =
  | { delete: number }
  | { retain: number }
  | { insert: string };

/** Map shared source character-item spans onto the equal seed text. A cut can
 * contain disjoint edits to one leaf; the characters between them stay live. */
export function bodyTextOperations(
  base: readonly Y.XmlText[],
  local: readonly Y.XmlText[],
): TextOperation[] {
  const doc = base[0].doc;
  if (doc === null) throw new Error("Expected integrated body text");
  const store = doc.store;
  const offsets = new Map<Y.Item, number>();
  let length = 0;
  for (const item of base.flatMap((leaf) => Y.getTypeChildren(leaf))) {
    if (item.deleted || !item.countable) continue;
    offsets.set(item, length);
    length += item.length;
  }
  const ops: TextOperation[] = [];
  let cursor = 0;
  for (const item of local.flatMap((leaf) => Y.getTypeChildren(leaf))) {
    if (item.deleted || !(item.content instanceof Y.ContentString)) continue;
    let start = 0;
    while (start < item.length) {
      const clock = item.id.clock + start;
      const old =
        clock < Y.getState(store, item.id.client)
          ? Y.getItem(store, Y.createID(item.id.client, clock))
          : undefined;
      const count =
        old === undefined
          ? item.length - start
          : Math.min(item.length - start, old.id.clock + old.length - clock);
      const offset = old === undefined ? undefined : offsets.get(old);
      if (old === undefined || offset === undefined) {
        ops.push({ insert: item.content.str.slice(start, start + count) });
      } else {
        const at = offset + clock - old.id.clock;
        if (at > cursor) ops.push({ delete: at - cursor });
        ops.push({ retain: count });
        cursor = at + count;
      }
      start += count;
    }
  }
  if (cursor < length) ops.push({ delete: length - cursor });
  return ops;
}

type BodyChild = Y.XmlElement | Y.XmlText;

export interface ReplayBody {
  readonly doc: ProseMirrorNode;
  readonly fragment: Y.XmlFragment;
  readonly values: ReadonlyMap<BodyChild, ProseMirrorNode | Fragment>;
}

type PlacementKind = "write" | "peer-match";

export interface BodyBlockTarget {
  readonly id: string;
  readonly kind: PlacementKind;
  /** The whole block was put there for the writer: nobody else's text is in it. */
  readonly own?: true;
}

export type BodyBlockTargets = ReadonlyMap<string, BodyBlockTarget>;

export type ChildPlacement =
  | {
      readonly kind: "insert-text";
      readonly seed: Y.XmlText;
      readonly at: number;
      readonly text: string;
    }
  | {
      readonly kind: "keep";
      readonly seed: BodyChild;
      readonly coalesced?: BodyChild;
    }
  | { readonly kind: "insert"; readonly local: BodyChild }
  | {
      /** What the writer typed in text the seed has nothing left of. */
      readonly kind: "typed-run";
      readonly base: readonly Y.XmlText[];
      readonly local: readonly Y.XmlText[];
    }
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
      /** Text both changed: what each typed in it stays. */
      readonly kind: "joined-run";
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

export function bodyChildIdentity(child: BodyChild): string {
  const id = Y.createRelativePositionFromTypeIndex(child, 0, -1).type;
  if (id === null) throw new Error("Missing body element identity");
  return `${String(id.client)}:${String(id.clock)}`;
}

interface Block {
  readonly child: BodyChild;
  readonly key: string;
  readonly id: string;
  readonly body: ReplayBody;
  readonly placement?: ChildPlacement;
}

function contentKey(body: ReplayBody, child: BodyChild): string {
  const json: unknown = body.values.get(child)?.toJSON();
  if (!isJsonValue(json)) throw new Error("Unreadable body value");
  return canonicalJsonStringify(json);
}

function blocks(body: ReplayBody, parent: Y.XmlFragment): Block[] {
  return children(parent).map((child) => ({
    child,
    key: contentKey(body, child),
    id: bodyChildIdentity(child),
    body,
  }));
}

/**
 * Whether the server holds the seed's block as the pass found it. A block the
 * window shows with words the server lacks does not.
 */
export type ServedBlock = (seed: {
  readonly child: Y.XmlElement | Y.XmlText;
}) => boolean;

interface Placing {
  /** A previous translation may have targeted other items with identical text. */
  readonly protectRetype?: boolean;
  readonly previous: BodyBlockTargets | undefined;
  readonly served: ServedBlock | undefined;
  /**
   * All that was gone from the writer's document once their last edit was made,
   * whoever deleted it. Undefined where the server says which of their edits
   * arrived. Where it does not, the seed's lines can be someone else's,
   * whatever they read like.
   */
  readonly unanswered:
    | {
        readonly all: Y.Snapshot["ds"];
        readonly skippedDeletes: Set<string>;
      }
    | undefined;
}

type Match = readonly [number, number];
type Matches = (base: Block, side: Block) => boolean;
const equalContent: Matches = (a, b) => a.key === b.key;

/** Hirschberg's LCS uses one row per pass. The primary score counts exact
 * content matches. Ties favor positional replacements
 * over a spurious delete and insert on opposite sides of an equal twin. */
function scores(
  base: readonly Block[],
  side: readonly Block[],
  weight: number,
  matches: Matches,
) {
  const row = new Float64Array(side.length + 1);
  for (const block of base) {
    let diagonal = 0;
    for (let index = 0; index < side.length; index++) {
      const other = side[index];
      const above = row[index + 1];
      const exact = matches(block, other);
      const match = diagonal + 1 + (exact ? weight : 0);
      row[index + 1] = Math.max(above, row[index], match);
      diagonal = above;
    }
  }
  return row;
}

function align(
  base: readonly Block[],
  side: readonly Block[],
  isMatch: Matches,
): Match[] {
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
      const index = right.findIndex((block) => isMatch(left[0], block));
      if (index >= 0) matches.push([i, j + index]);
      return;
    }
    const middle = Math.floor(left.length / 2);
    const first = left.slice(0, middle);
    const last = left.slice(middle);
    const prefix = scores(first, right, weight, isMatch);
    const suffix = scores(
      last.toReversed(),
      right.toReversed(),
      weight,
      isMatch,
    );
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
  return alignRegions(base, side, shared, (before, after) =>
    align(before, after, equalContent),
  );
}

function alignRegions(
  base: readonly Block[],
  side: readonly Block[],
  boundaries: readonly Match[],
  alignRegion: (base: readonly Block[], side: readonly Block[]) => Match[],
): Match[] {
  const matches: Match[] = [];
  let start = 0;
  let otherStart = 0;
  for (const [end, otherEnd] of [...boundaries, [base.length, side.length]]) {
    if (end > start && otherEnd > otherStart) {
      for (const [i, j] of alignRegion(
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

function sharedPrefix(
  left: readonly string[],
  right: readonly string[],
): number {
  const limit = Math.min(left.length, right.length);
  let prefix = 0;
  while (prefix < limit && left[prefix] === right[prefix]) prefix++;
  return prefix;
}

function sharedEdges(
  left: readonly string[],
  right: readonly string[],
): number {
  const limit = Math.min(left.length, right.length);
  const prefix = sharedPrefix(left, right);
  let suffix = 0;
  while (
    prefix + suffix < limit &&
    left[left.length - 1 - suffix] === right[right.length - 1 - suffix]
  )
    suffix++;
  return prefix + suffix;
}

/** Each slot on the shorter side must be paired. Skipping on the longer
 * side leaves enough slots for the rest. Taking the first optimal pair in
 * each suffix gives the lexicographically first optimal alignment. */
function orderedGapMatches(
  baseCount: number,
  peerCount: number,
  similarity: (base: number, peer: number) => number,
): Match[] {
  const short = Math.min(baseCount, peerCount);
  const long = Math.max(baseCount, peerCount);
  if (short === 0) return [];
  if (short === long) return Array.from({ length: short }, (_, i) => [i, i]);
  const baseIsShort = baseCount < peerCount;
  const pair = (i: number, j: number): Match => (baseIsShort ? [i, j] : [j, i]);
  const slack = long - short;
  const scores = Array.from(
    { length: short + 1 },
    () => new Float64Array(slack + 1),
  );
  for (let i = short - 1; i >= 0; i--) {
    for (let skipped = slack; skipped >= 0; skipped--) {
      const take = similarity(...pair(i, i + skipped)) + scores[i + 1][skipped];
      scores[i][skipped] =
        skipped === slack ? take : Math.max(take, scores[i][skipped + 1]);
    }
  }
  let skipped = 0;
  const result: Match[] = [];
  for (let i = 0; i < short; i++) {
    while (
      skipped < slack &&
      similarity(...pair(i, i + skipped)) + scores[i + 1][skipped] <
        scores[i][skipped]
    )
      skipped++;
    result.push(pair(i, i + skipped));
  }
  return result;
}

/** Lists and tables have about this many letters in common by chance. */
const CHANCE_LETTERS = 3;

/** A block's kind, and the text of each paragraph or the like in it. */
interface BlockTexts {
  readonly kind: string;
  readonly texts: readonly string[];
}

function blockTexts(block: Block): BlockTexts | undefined {
  const value = block.body.values.get(block.child);
  if (!value || !("type" in value)) return undefined;
  if (value.isTextblock)
    return { kind: value.type.name, texts: [value.textContent] };
  const texts: string[] = [];
  value.descendants((node) => {
    if (node.isTextblock) texts.push(node.textContent);
    return !node.isTextblock;
  });
  return { kind: value.type.name, texts };
}

/** How many characters of `texts` the other block still has: whole texts
 * anywhere in it, each counted once, and the edges of a text that was changed
 * in its place. */
function sharedText(texts: readonly string[], other: readonly string[]) {
  const whole = new Map<string, number>();
  for (const text of other) whole.set(text, (whole.get(text) ?? 0) + 1);
  return texts.reduce((total, text, index) => {
    const characters = Array.from(text);
    const left = whole.get(text) ?? 0;
    if (left > 0) {
      whole.set(text, left - 1);
      return total + characters.length;
    }
    // An equal text in its place already counted for another one.
    const changed = other[index] ?? "";
    return changed === text
      ? total
      : total + sharedEdges(characters, Array.from(changed));
  }, 0);
}

/** The seed as the peer side: which base blocks it lost, and what this edit
 * made of each base block. */
interface SeedSide {
  readonly missing: ReadonlySet<Block>;
  readonly edited: ReadonlyMap<Block, Block>;
}

/** How much a block is like the `peer` block, which is `near` its place or not. */
function likeness(
  block: BlockTexts | undefined,
  peer: BlockTexts | undefined,
  near: boolean,
): number {
  if (block === undefined || block.kind !== peer?.kind) return 0;
  const shared = 1 + sharedText(block.texts, peer.texts);
  // One equal item is no reason for a list or table to leave its place.
  return near || block.texts.length === 1
    ? shared
    : Math.max(0, shared - CHANCE_LETTERS);
}

function gapMatches(
  base: readonly Block[],
  side: readonly Block[],
  seed: SeedSide | undefined,
): Match[] {
  const positions = base.flatMap((block, i) =>
    seed?.missing.has(block) ? [] : [i],
  );
  if (seed === undefined || positions.length === side.length)
    return positions.slice(0, side.length).map((i, j) => [i, j]);
  const peer = side.map(blockTexts);
  const basis = positions.map((i) => blockTexts(base[i]));
  // Where the edit changed the block's kind, the seed can have either one.
  const edited = positions.map((i) => seed.edited.get(base[i]));
  const result = edited.map((block, i) => {
    const after = block && blockTexts(block);
    return after?.kind === basis[i]?.kind ? undefined : after;
  });
  const letters = (block: BlockTexts | undefined) =>
    block?.texts.join("").length ?? 0;
  // A nonexact score cannot exceed its block's length plus one.
  // One exact pair must outweigh every possible nonexact gain.
  const arrivedWeight = positions.reduce(
    (total, _, i) =>
      total + Math.max(letters(basis[i]), letters(result[i])) + 1,
    1,
  );
  // Where the seed still has the block as it was, this edit has not arrived,
  // even if another block reads like the one it made.
  const exactWeight = arrivedWeight * (positions.length + 1);
  return orderedGapMatches(positions.length, side.length, (i, j) => {
    if (equalContent(base[positions[i]], side[j])) return exactWeight;
    const after = edited[i];
    // A block this edit left empty is equal to any other empty one.
    if (after && letters(result[i]) > 0 && equalContent(after, side[j]))
      return arrivedWeight;
    return Math.max(
      likeness(basis[i], peer[j], i === j),
      likeness(result[i], peer[j], i === j),
    );
  }).map(([i, j]) => [positions[i], j]);
}

/** Project each anchored gap in order, leaving skipped peer paragraphs in
 * front of the edited paragraph they precede. */
function project(
  base: readonly Block[],
  side: readonly Block[],
  matches: Match[],
  seed: SeedSide | undefined,
) {
  // A peer matched by a best score in a larger gap might be a different
  // paragraph. Only a single block between the same anchors is certain.
  const single = new Set<number>();
  const slots = new Map<number, Block>();
  const inserts = new Map<number, readonly Block[]>();
  let i = 0;
  let j = 0;
  for (const [end, otherEnd] of [...matches, [base.length, side.length]]) {
    if (seed && end === i + 1 && otherEnd === j + 1) single.add(i);
    const start = j;
    for (const [baseOffset, peerOffset] of gapMatches(
      base.slice(i, end),
      side.slice(start, otherEnd),
      seed,
    )) {
      const selected = start + peerOffset;
      const slot = i + baseOffset;
      if (selected > j) inserts.set(slot, side.slice(j, selected));
      slots.set(slot, side[selected]);
      j = selected + 1;
    }
    if (j < otherEnd) inserts.set(end, side.slice(j, otherEnd));
    if (end < base.length) slots.set(end, side[otherEnd]);
    i = end + 1;
    j = otherEnd + 1;
  }
  return { slots, inserts, single };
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
    before.map((child, index) => [bodyChildIdentity(child), index]),
  );
  const parts = after.map((child): ChildPlacement => {
    const index = source.get(bodyChildIdentity(child));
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
    base.elements.map((child, i) => [bodyChildIdentity(child), i]),
  );
  const textSlots = new Map(
    base.runs.flatMap((run, i) =>
      run.map((child) => [bodyChildIdentity(child), i] as const),
    ),
  );
  const claimed = new Set<number>();
  const parts: ChildPlacement[] = [];
  for (const [i, run] of local.runs.entries()) {
    const slots = new Set(
      run.flatMap((child) => {
        const slot = textSlots.get(bodyChildIdentity(child));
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
      const slot = elementSlots.get(bodyChildIdentity(element));
      parts.push(
        slot === undefined
          ? { kind: "insert", local: element }
          : editEqualSeed(base.elements[slot], element, seed.elements[slot]),
      );
    }
  }
  return parts;
}

function asBlocks(block: Block | undefined): Block[] {
  return block === undefined ? [] : [block];
}

function coalesce(
  authored: Block | undefined,
  seed: Block | undefined,
): Block[] {
  if (authored === undefined || seed === undefined) return asBlocks(seed);
  return [
    {
      ...seed,
      placement: { kind: "keep", seed: seed.child, coalesced: authored.child },
    },
  ];
}

/**
 * What stays where both sides have the same content now, or null. The same
 * change by both stays once, except what the writer typed: only the server's
 * record can tell that it is theirs that arrived.
 */
function sameOnBothSides(
  base: Block | undefined,
  authored: Block | undefined,
  seed: Block | undefined,
): Block[] | null {
  if (seed?.key === base?.key)
    return authored?.id === base?.id ? asBlocks(seed) : null;
  return authored && typesIn(base, authored) ? null : coalesce(authored, seed);
}

/** Whether the writer took text, an image or the like out of the block. */
function deletesIn(base: Block, authored: Block): boolean {
  if (authored.id !== base.id) return true;
  const left = new Set(inlineElements(authored));
  return (
    inlineElements(base).some((id) => !left.has(id)) ||
    textChanges(
      Array.from(contentText(base)),
      Array.from(contentText(authored)),
    ).some(({ baseFrom, baseTo }) => baseFrom < baseTo)
  );
}

function inlineElements({ child }: Block): string[] {
  return child instanceof Y.XmlElement
    ? inlineRuns(children(child)).elements.map(bodyChildIdentity)
    : [];
}

/**
 * The seed's block as it is, where the server does not say what arrived.
 * If the seed's block still matches the writer's base (`seed.key === base.key`),
 * the edit applies in place — deletions included. Where the seed's block
 * differs from the base, a deletion-only edit leaves the seed's block alone
 * (protecting a colleague's change and skipping a deletion that already
 * arrived). A single insertion at a known gap keeps every seed character.
 * Other changes stand in a block of the writer's own below it.
 * Null where that is no question: the block is unchanged, theirs, or keeps
 * its text.
 */
function keepUnanswered(
  base: Block | undefined,
  authored: Block | undefined,
  seed: Block | undefined,
  placing: Placing & { readonly matched: boolean },
): Block[] | null {
  if (
    (placing.unanswered === undefined && !placing.protectRetype) ||
    base === undefined ||
    seed === undefined ||
    (seed.key === base.key && !placing.protectRetype) ||
    authored?.key === base.key ||
    placing.previous?.get(base.id)?.own === true
  )
    return null;
  if (authored === undefined) return [seed];
  const placed =
    mergeContainer(base, authored, seed, placing) ??
    placeUnansweredInsertion(base, authored, seed, placing);
  return placed ? [placed] : keepUnmerged(base, authored, seed, placing);
}

// A cut with uncertain deletion targets can also reach keepUnanswered.
// That alone must not turn an independent block into a shared edit target.
function placeUnansweredInsertion(
  base: Block,
  authored: Block,
  seed: Block,
  placing: Placing & { readonly matched: boolean },
): Block | null {
  if (
    !placing.matched ||
    placing.unanswered === undefined ||
    placing.unanswered.skippedDeletes.has(base.id) ||
    seed.key === base.key
  )
    return null;
  return placeInsertion(base, authored, seed, placing);
}

/** As `keepUnanswered`, for a changed block that is one text or no text at all. */
function keepUnmerged(
  base: Block,
  authored: Block,
  seed: Block,
  placing: Placing,
): Block[] | null {
  if (authored.id === base.id && !typesIn(base, authored)) {
    if (!deletesIn(base, authored)) return null;
    // The seed's block may already be exactly the writer's: the same text,
    // formatting, kind, level and tick. Equality cannot settle typing.
    if (seed.key === authored.key) return [seed];
    if (onlyDeletesIn(base, authored)) {
      // The next cut may look like a simple insertion only because its base
      // already lacks the words we left on the peer's line.
      placing.unanswered?.skippedDeletes.add(base.id);
      return [seed];
    }
  }
  return [seed, authored];
}

/** Find a unique stretch immediately beside the insertion in both texts. */
function beside(
  before: string,
  side: readonly string[],
  seed: string,
  left: boolean,
): number | null {
  const size = side.length;
  if (!size) return left ? 0 : seed.length;
  for (let length = 1; ; length = Math.min(size, length * 2)) {
    const part = (left ? side.slice(-length) : side.slice(0, length)).join("");
    const index = seed.indexOf(part);
    if (index === -1) return null;
    if (
      seed.lastIndexOf(part) === index &&
      before.indexOf(part) === before.lastIndexOf(part)
    )
      return left ? index + part.length : index;
    if (length === size) return null;
  }
}

function plainLine(block: Block) {
  const { child } = block;
  if (!(child instanceof Y.XmlElement) || child.length !== 1) return null;
  const leaf = child.get(0);
  const node = block.body.values.get(child);
  if (
    !(leaf instanceof Y.XmlText) ||
    !node ||
    !("type" in node) ||
    !node.isTextblock ||
    node.childCount !== 1 ||
    !node.firstChild?.isText ||
    node.firstChild.marks.length ||
    node.textContent.length !== leaf.length
  )
    return null;
  return { node, leaf, child };
}

function plainInsertion(base: Y.XmlText, local: Y.XmlText) {
  // A delete and retype can have the same visible result as one insertion.
  let offset = 0;
  let inserted = "";
  let past = false;
  for (const op of bodyTextOperations([base], [local])) {
    if ("delete" in op) return null;
    if ("insert" in op) {
      if (past) return null;
      inserted += op.insert;
    } else if (inserted) past = true;
    else offset += op.retain;
  }
  return inserted ? { inserted, offset } : null;
}

function survivingGap(
  text: string,
  saved: string,
  offset: number,
): number | null {
  // A unique neighbor can have moved elsewhere. Compare in order, with
  // just the peer's additions at the gap set aside. An equal letter can
  // align on either side of that gap (tur → turr). Setting it aside must
  // not cost any match, and both adjacent characters must still align.
  const original = Array.from(text);
  const at = Array.from(text.slice(0, offset)).length;
  const left = beside(text, original.slice(0, at), saved, true);
  const right = beside(text, original.slice(at), saved, false);
  if (left === null || right === null || left > right) return null;
  const without = saved.slice(0, left) + saved.slice(right);
  const changes = textChanges(original, Array.from(without));
  if (right > left) {
    const lost = (hunks: typeof changes) =>
      hunks.reduce((sum, h) => sum + h.baseTo - h.baseFrom, 0);
    if (lost(changes) !== lost(textChanges(original, Array.from(saved))))
      return null;
  }
  let shift = 0;
  for (const h of changes) {
    if (h.baseFrom > at) break;
    if (h.baseTo >= at) return null;
    shift = h.to - h.baseTo;
  }
  if (at + shift !== Array.from(saved.slice(0, left)).length) return null;
  return right;
}

/** No receipt proves a character arrived. Keep every seed item, even when
 * both writers added the same letters, but do not repeat their common line. */
function placeInsertion(
  base: Block,
  authored: Block,
  seed: Block,
  placing: Placing,
): Block | null {
  // A nested slot alone does not prove which list item or table row survived.
  if (
    base.id !== authored.id ||
    base.child.parent !== base.body.fragment ||
    placing.served?.(seed) === false
  )
    return null;
  const before = plainLine(base);
  const after = plainLine(authored);
  const peer = plainLine(seed);
  if (
    !before ||
    !after ||
    !peer ||
    !before.node.sameMarkup(after.node) ||
    !before.node.sameMarkup(peer.node) ||
    bodyChildIdentity(before.leaf) !== bodyChildIdentity(after.leaf)
  )
    return null;
  const edit = plainInsertion(before.leaf, after.leaf);
  if (!edit) return null;
  const { inserted, offset } = edit;
  const text = before.node.textContent;
  const saved = peer.node.textContent;
  if (
    text.slice(0, offset) + inserted + text.slice(offset) !==
      after.node.textContent ||
    !keepsWordsOf(saved, text)
  )
    return null;
  const right = survivingGap(text, saved, offset);
  if (right === null) return null;
  return {
    ...seed,
    placement: {
      kind: "element",
      base: before.child,
      local: after.child,
      seed: peer.child,
      children: [
        { kind: "insert-text", seed: peer.leaf, at: right, text: inserted },
      ],
    },
  };
}

function mergeSlot(
  base: Block | undefined,
  authored: Block | undefined,
  seed: Block | undefined,
  placing: Placing & { readonly matched: boolean },
): Block[] {
  const kept = keepUnanswered(base, authored, seed, placing);
  if (kept !== null) return kept;
  const theirs = asBlocks(seed);
  const ours = asBlocks(authored);
  const theirKey = seed?.key;
  const ourKey = authored?.key;
  const baseKey = base?.key;
  const sameBasis = theirKey === baseKey;
  if (ourKey === theirKey) {
    const once = sameOnBothSides(base, authored, seed);
    if (once !== null) return once;
  }
  if (sameBasis) return ours;
  if (ourKey === baseKey) return theirs;
  const merged =
    base && authored && seed && mergeContainer(base, authored, seed, placing);
  if (merged) return [merged];
  return theirsThenOurs(base, authored, seed, placing);
}

/** Stands for an image, a mention or the like where a block's text is compared. */
const LEAF = "\uFFFC";

function contentText(block: Block): string {
  const value = block.body.values.get(block.child);
  if (!value) return "";
  if ("type" in value && value.isLeaf) return LEAF;
  const content = "type" in value ? value.content : value;
  return content.textBetween(0, content.size, "\n", LEAF);
}

/** Whether the writer added text, an image or the like to the block. */
function typesIn(base: Block | undefined, authored: Block): boolean {
  return textChanges(
    Array.from(base ? contentText(base) : ""),
    Array.from(contentText(authored)),
  ).some(({ from, to }) => from < to);
}

/**
 * The block's content: each letter with its marks, and whatever is not text with
 * its attributes.
 */
function contentParts(block: Block): string[] {
  const value = block.body.values.get(block.child);
  if (!value) return [];
  const parts: string[] = [];
  const add = (node: ProseMirrorNode): void => {
    if (node.isText) {
      const marks = JSON.stringify(node.marks);
      for (const letter of node.text ?? "") parts.push(letter + marks);
      return;
    }
    parts.push(JSON.stringify([node.type.name, node.attrs, node.marks]));
    node.forEach(add);
  };
  if ("type" in value) add(value);
  else value.forEach(add);
  return parts;
}

/** Whether all that the writer left of the block was in it, and looked so. */
function onlyDeletesIn(base: Block, authored: Block): boolean {
  const left = contentParts(authored);
  let found = 0;
  for (const part of contentParts(base)) {
    if (part === left[found]) found += 1;
  }
  return found === left.length;
}

/**
 * The paragraph stays once, with what both typed in it. Two texts that have
 * too little in common to be one paragraph both stay.
 */
function theirsThenOurs(
  base: Block | undefined,
  authored: Block | undefined,
  seed: Block | undefined,
  { served }: Placing,
): Block[] {
  if (authored === undefined || seed === undefined)
    return [...asBlocks(seed), ...asBlocks(authored)];
  // Words only this window shows cannot be written next to for the server.
  if (served?.(seed) === false) return [seed, authored];
  const joined = base && joinTextblock(base, authored, seed);
  return joined ? [joined] : [seed, authored];
}

function runCharacters(leaves: readonly Y.XmlText[]): string[] {
  return leaves.flatMap((leaf) => {
    const delta: unknown = leaf.toDelta();
    if (!Array.isArray(delta)) return [];
    return delta.flatMap((op: unknown) =>
      isRecord(op) && typeof op.insert === "string"
        ? Array.from(op.insert)
        : [],
    );
  });
}

function textblock(block: Block) {
  if (!(block.child instanceof Y.XmlElement)) return null;
  const value = block.body.values.get(block.child);
  if (!value || !("type" in value) || !value.isTextblock) return null;
  return { value, ...inlineRuns(children(block.child)) };
}

/** One paragraph the writer and the seed both changed, joined in place. */
function joinTextblock(
  base: Block,
  authored: Block,
  seed: Block,
): Block | null {
  const before = textblock(base);
  const ours = textblock(authored);
  const theirs = textblock(seed);
  if (
    authored.id !== base.id ||
    !(base.child instanceof Y.XmlElement) ||
    !(authored.child instanceof Y.XmlElement) ||
    !(seed.child instanceof Y.XmlElement) ||
    before === null ||
    ours === null ||
    theirs === null ||
    before.value.type !== ours.value.type ||
    before.value.type !== theirs.value.type ||
    !keepsWordsOf(theirs.value.textContent, before.value.textContent)
  )
    return null;
  // A mention or another inline element either side changed is not text.
  const inline = (block: Block, elements: readonly Y.XmlElement[]): string =>
    elements.map((element) => contentKey(block.body, element)).join();
  const elements = inline(base, before.elements);
  if (
    inline(authored, ours.elements) !== elements ||
    inline(seed, theirs.elements) !== elements
  )
    return null;
  const parts = theirs.runs.flatMap((leaves, index): ChildPlacement[] => {
    const element = theirs.elements.at(index);
    const after: ChildPlacement[] =
      element === undefined ? [] : [{ kind: "keep", seed: element }];
    if (leaves.length === 0) {
      const run = { base: before.runs[index], local: ours.runs[index] };
      const typed = joinTypedText(
        runCharacters(run.base),
        runCharacters(run.local),
        [],
      ).some(({ kind }) => kind === "add");
      return typed ? [{ kind: "typed-run", ...run }, ...after] : after;
    }
    return [
      {
        kind: "joined-run",
        seed: leaves[0],
        leaves,
        base: before.runs[index],
        local: ours.runs[index],
      },
      ...leaves
        .slice(1)
        .map((leaf): ChildPlacement => ({ kind: "keep", seed: leaf })),
      ...after,
    ];
  });
  return {
    ...seed,
    placement: {
      kind: "element",
      base: base.child,
      local: authored.child,
      seed: seed.child,
      children: parts,
    },
  };
}

function container(block: Block) {
  if (!(block.child instanceof Y.XmlElement)) return null;
  const value = block.body.values.get(block.child);
  if (
    !value ||
    !("isBlock" in value) ||
    !value.isBlock ||
    value.isLeaf ||
    value.isTextblock
  )
    return null;
  return { value, element: block.child };
}

function validContainerChildren(
  value: ProseMirrorNode,
  parts: ChildPlacement[],
  authored: ReplayBody,
  seed: ReplayBody,
) {
  let match = value.type.contentMatch;
  for (const part of parts) {
    if (part.kind === "typed-run") return false;
    const child =
      part.kind === "insert"
        ? authored.values.get(part.local)
        : seed.values.get(part.seed);
    if (!child || !("type" in child)) return false;
    const next = match.matchType(child.type);
    if (!next) return false;
    match = next;
  }
  return match.validEnd;
}

/**
 * Whether the writer ticked the task, or set another attribute of the block,
 * and the server does not say what arrived. It is then set in the block as the
 * server has it. A task ticked there already stays ticked. A second block would
 * stand beside it with the same text.
 */
function setsUnanswered(
  base: Block,
  authored: Block,
  { unanswered }: Placing,
): boolean {
  return unanswered !== undefined && authored.id === base.id;
}

function mergeContainer(
  base: Block,
  authored: Block,
  seed: Block,
  placing: Placing,
): Block | null {
  const original = container(base);
  const edited = container(authored);
  const peer = container(seed);
  if (!original || !edited || !peer) return null;
  const isUnchanged = original.value.sameMarkup(peer.value);
  const isMergeable = setsUnanswered(base, authored, placing)
    ? isUnchanged || edited.value.sameMarkup(peer.value)
    : isUnchanged && original.value.sameMarkup(edited.value);
  if (!isMergeable) return null;
  const before = original.element;
  const local = edited.element;
  const fresh = peer.element;
  const parts = mergeBlocks(
    blocks(base.body, before),
    blocks(authored.body, local),
    blocks(seed.body, fresh),
    placing,
  );
  if (!validContainerChildren(peer.value, parts, authored.body, seed.body))
    return null;
  return {
    ...seed,
    placement: {
      kind: "element",
      base: before,
      local,
      seed: fresh,
      children: parts,
    },
  };
}

export function placeAuthoredBodyChanges(
  original: ReplayBody,
  local: ReplayBody,
  fresh: ReplayBody,
  placing: Placing,
): readonly ChildPlacement[] {
  return mergeBlocks(
    blocks(original, original.fragment),
    blocks(local, local.fragment),
    blocks(fresh, fresh.fragment),
    placing,
  );
}

function mergeBlocks(
  base: Block[],
  edited: Block[],
  seed: Block[],
  placing: Placing,
): ChildPlacement[] {
  const { previous } = placing;
  const authored = project(
    base,
    edited,
    authoredMatches(base, edited),
    undefined,
  );
  const eligible = new Set(
    base.filter((block, i) => authored.slots.get(i)?.key === block.key),
  );
  const missing = new Set<Block>();
  const boundaries: Match[] = [];
  if (previous?.size) {
    // A previously written block keeps its correspondence even when the
    // next authored cut changes its content or the successor has a lookalike.
    const positions = new Map(seed.map((block, index) => [block.id, index]));
    for (const [i, block] of base.entries()) {
      const placed = previous.get(block.id);
      if (placed === undefined) continue;
      const j = positions.get(placed.id);
      if (j === undefined) missing.add(block);
      else {
        if (j <= (boundaries.at(-1)?.[1] ?? -1))
          throw new Error("Body placements cross in the successor");
        boundaries.push([i, j]);
      }
    }
  }
  const common = alignRegions(base, seed, boundaries, (before, after) =>
    commonMatches(before, after, eligible, missing),
  );
  const edits = new Map(
    [...authored.slots].map(([index, block]) => [base[index], block]),
  );
  const peer = project(base, seed, common, { missing, edited: edits });
  const sameStructure =
    base.length === edited.length &&
    base.every((block, i) => block.id === edited[i].id);
  for (const [index] of boundaries) peer.single.add(index);
  const merged: Block[] = [];
  for (let index = 0; index <= base.length; index++) {
    const localInsert = authored.inserts.get(index) ?? [];
    const peerInsert = peer.inserts.get(index) ?? [];
    for (let k = 0; k < Math.max(localInsert.length, peerInsert.length); k++)
      merged.push(
        ...mergeSlot(undefined, localInsert[k], peerInsert[k], {
          ...placing,
          matched: false,
        }),
      );
    merged.push(
      ...mergeSlot(
        base[index],
        authored.slots.get(index),
        peer.slots.get(index),
        { ...placing, matched: sameStructure && peer.single.has(index) },
      ),
    );
  }
  return writePlan(base, seed, peer.slots, merged);
}

function commonMatches(
  base: readonly Block[],
  seed: readonly Block[],
  eligible: ReadonlySet<Block>,
  missing: ReadonlySet<Block>,
): Match[] {
  // A pairwise content match is a region boundary only when the author
  // also retained that content. A changed block can have an exact lookalike
  // elsewhere in the successor, which must remain at its own position.
  const exact = align(
    base,
    seed,
    (block, other) => !missing.has(block) && equalContent(block, other),
  );
  const occurrences = new Map(exact.map(([i, j]) => [seed[j], base[i]]));
  // A paired occurrence cannot become a different twin just because that
  // twin was unchanged locally. Other exact matches can still establish a
  // common boundary where the pairwise alignment crossed an authored edit.
  return exact.every(([i]) => eligible.has(base[i]))
    ? exact
    : align(
        base,
        seed,
        (block, other) =>
          eligible.has(block) &&
          !missing.has(block) &&
          equalContent(block, other) &&
          (occurrences.get(other) ?? block) === block,
      );
}

function writePlan(
  base: Block[],
  seed: Block[],
  slots: Map<number, Block>,
  merged: Block[],
): ChildPlacement[] {
  const indices = new Map(seed.map((block, index) => [block.child, index]));
  const explicit = merged.flatMap((block) => {
    const i = indices.get(block.child);
    return i === undefined ? [] : [i];
  });
  const sources = new Map(base.map((block, index) => [block.id, index]));
  let previous = -1;
  let next = 0;
  return merged.flatMap((block): ChildPlacement[] => {
    const kept = indices.get(block.child);
    if (kept !== undefined) {
      previous = kept;
      next++;
      return [block.placement ?? { kind: "keep", seed: block.child }];
    }
    const index = sources.get(block.id);
    if (index !== undefined) {
      const target = slots.get(index);
      const position = target && indices.get(target.child);
      if (
        target?.key === base[index].key &&
        position !== undefined &&
        position > previous &&
        position < (explicit.at(next) ?? seed.length)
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
