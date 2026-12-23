import type { Fragment, Mark, Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  canonicalJsonStringify,
  isJsonValue,
} from "@traycer/protocol/persistence/chat-sync/json";
import * as Y from "yjs";
import {
  joinTypedText,
  keepsWordsOf,
  textChanges,
  walk,
  type Range,
} from "./join-typed-text";
import { isRecord } from "./prosemirror-json";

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
  /** What became of the characters the writer changed there. `null` where they
   * changed none, as with formatting. */
  readonly text: PlacementKind | null;
}

export type BodyBlockTargets = ReadonlyMap<string, BodyBlockTarget>;

export type ChildPlacement =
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
      /** Text both changed: what each typed in it stays, once. */
      readonly kind: "joined-run";
      readonly seed: Y.XmlText;
      readonly leaves: readonly Y.XmlText[];
      readonly base: readonly Y.XmlText[];
      readonly local: readonly Y.XmlText[];
      /** What the writer typed that the seed already has. */
      readonly landed: Range | null;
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

/** The content key of every block element in `body`, by Yjs identity. */
export function bodyBlockKeys(body: ReplayBody): Map<string, string> {
  const keys = new Map<string, string>();
  for (const [child, value] of body.values)
    if (child instanceof Y.XmlElement && "isBlock" in value && value.isBlock)
      keys.set(bodyChildIdentity(child), contentKey(body, child));
  return keys;
}

/**
 * Whether the seed's block is the authored block, named by its Yjs identity,
 * as the writer held it after the edit being placed or a later one.
 */
export type HeldLaterState = (
  block: string,
  seed: { readonly key: string; readonly child: Y.XmlElement | Y.XmlText },
) => boolean;

/**
 * Whether the server holds the seed's block as the pass found it. A block the
 * window shows with words the server lacks does not.
 */
export type ServedBlock = (seed: {
  readonly child: Y.XmlElement | Y.XmlText;
}) => boolean;

/** The content key the writer's block has after the last edit being placed. */
export type HeldLastState = (block: string) => string | null;

interface Placing {
  readonly previous: BodyBlockTargets | undefined;
  readonly later: HeldLaterState | undefined;
  readonly last: HeldLastState | undefined;
  readonly served: ServedBlock | undefined;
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

function paragraphText(block: Block): string | undefined {
  const value = block.body.values.get(block.child);
  return value && "type" in value && value.type.name === "paragraph"
    ? value.textContent
    : undefined;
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

function paragraphCharacters(block: Block): string[] | undefined {
  const text = paragraphText(block);
  return text === undefined ? undefined : Array.from(text);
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
    if (left > 0) whole.set(text, left - 1);
    const shared =
      left > 0
        ? characters.length
        : sharedEdges(characters, Array.from(other[index] ?? ""));
    return total + shared;
  }, 0);
}

/** The seed as the peer side: which base blocks it lost, what this edit made
 * of each base block, and which seed blocks hold what the writer made of one. */
interface SeedSide {
  readonly missing: ReadonlySet<Block>;
  readonly edited: ReadonlyMap<Block, Block>;
  readonly later: HeldLaterState | undefined;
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
  // But a block in its place that has the writer's words is theirs, and one
  // elsewhere that reads as it was is a copy of it.
  const ownWeight = exactWeight * (positions.length + 1);
  const holdsOwnWords = (index: number): boolean => {
    const after = edited[index];
    return (
      after !== undefined &&
      basis[index]?.kind !== "paragraph" &&
      letters(peer[index]) > 0 &&
      seed.later?.(after.id, side[index]) === true
    );
  };
  return orderedGapMatches(positions.length, side.length, (i, j) => {
    if (i === j && holdsOwnWords(i)) return ownWeight;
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
  const slots = new Map<number, Block>();
  const inserts = new Map<number, readonly Block[]>();
  let i = 0;
  let j = 0;
  for (const [end, otherEnd] of [...matches, [base.length, side.length]]) {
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

function mergeSlot(
  base: Block | undefined,
  authored: Block | undefined,
  seed: Block | undefined,
  placing: Placing,
): Block[] {
  const theirs = asBlocks(seed);
  const ours = asBlocks(authored);
  const theirKey = seed?.key;
  const ourKey = authored?.key;
  const baseKey = base?.key;
  const sameBasis = theirKey === baseKey;
  if (ourKey === theirKey) {
    if (!sameBasis) return coalesce(authored, seed);
    if (authored?.id === base?.id) return theirs;
  }
  if (sameBasis) return ours;
  if (ourKey === baseKey) return theirs;
  const merged =
    base && authored && seed && mergeContainer(base, authored, seed, placing);
  if (merged) return [merged];
  return theirsThenOurs(base, authored, seed, placing);
}

/**
 * The paragraph stays once, with what both typed in it, unless the server's
 * seed already holds the writer's words. Two texts that have too little in
 * common to be one paragraph both stay.
 */
function theirsThenOurs(
  base: Block | undefined,
  authored: Block | undefined,
  seed: Block | undefined,
  { previous, later, last, served }: Placing,
): Block[] {
  if (authored === undefined || seed === undefined)
    return [...asBlocks(seed), ...asBlocks(authored)];
  if (later?.(authored.id, seed)) return coalesce(authored, seed);
  // Words only this window shows cannot be written next to for the server.
  if (served?.(seed) === false) return [seed, authored];
  if (served !== undefined) {
    const kept = keepLanded(base, authored, seed, {
      last: last?.(authored.id) ?? null,
      previous: previous?.get(authored.id)?.text,
    });
    if (kept) return kept;
  }
  const joined = base && joinTextblock(base, authored, seed, null);
  return joined ? [joined] : [seed, authored];
}

/** The seed's paragraph where it already has this edit, `null` where not. */
function keepLanded(
  base: Block | undefined,
  authored: Block,
  seed: Block,
  held: HeldText,
): Block[] | null {
  if (correctionLanded(base, authored, seed, held))
    return coalesce(authored, seed);
  const landed = typedTextLanded(base, authored, seed, held);
  return (landed ?? holdsAuthoredText(base, authored, seed))
    ? keepLandedText(base, authored, seed, landed)
    : null;
}

/** The seed's paragraph, with the marks the writer changed beside the text of
 * theirs that it already has. */
function keepLandedText(
  base: Block | undefined,
  authored: Block,
  seed: Block,
  landed: Range | false | null,
): Block[] {
  const marked =
    base && landed && lacksMarkChange(base, authored, seed, landed)
      ? joinTextblock(base, authored, seed, landed)
      : null;
  return marked ? [marked] : coalesce(authored, seed);
}

/** The key of the writer's block after their last edit, and what became of
 * their edit before this one. */
interface HeldText {
  readonly last: string | null;
  readonly previous: BodyBlockTarget["text"] | undefined;
}

/** Equal letters two people type at one place by chance are fewer. */
const LANDED_LETTERS = 3;

/**
 * The text this edit typed, where it is the start, or all, of what the writer
 * has left to place there, already in the seed; `false` where it is not. An
 * edit is often one character, and another person may have typed the same
 * one, so it takes the rest of the writer's text, or enough letters of it, or
 * an earlier edit found there. `null` where the edit is not text added in one
 * place.
 */
function typedTextLanded(
  base: Block | undefined,
  authored: Block,
  seed: Block,
  { last, previous }: HeldText,
): Range | false | null {
  const before = base && textAndBreaks(base);
  const ours = textAndBreaks(authored);
  const theirs = textAndBreaks(seed);
  if (!before || !ours || !theirs || last === null) return null;
  const changes = textChanges(before, ours);
  const typed = changes[0];
  if (changes.length !== 1 || typed.baseFrom !== typed.baseTo) return null;
  const addedAt = (text: readonly string[]) =>
    textChanges(before, text).find(
      ({ baseFrom, baseTo }) =>
        baseFrom === typed.baseFrom && baseTo === typed.baseTo,
    );
  const rest = Array.from(textOfKey(last));
  const ourAddition = addedAt(rest);
  if (!ourAddition) return false;
  const left = rest.slice(ourAddition.from, ourAddition.to);
  const earlier = previous === "peer-match";
  // Once a part of the text had to be written, the rest goes with it.
  if (previous === "write") return false;
  const whole =
    earlier || letterCount(left) >= LANDED_LETTERS
      ? placeOfAll(theirs, rest, ourAddition)
      : null;
  const landed =
    whole === null
      ? landedRun(theirs, addedAt(theirs), left, earlier)
      : { from: whole, length: left.length };
  const kept = characterMarks(seed);
  const holds =
    landed.length >= typed.to - typed.from &&
    characterMarks(authored)
      .slice(typed.from, typed.to)
      .every((marks, index) =>
        marks.every((mark) => mark.isInSet(kept[landed.from + index] ?? [])),
      );
  return holds ? typed : false;
}

/** The letters an edit typed, or took back, at one place: that `place` in the
 * text `without` them, and where the `removed` ones stood. `null` for any other
 * edit. */
function letterEdit(before: readonly string[], ours: readonly string[]) {
  const changes = textChanges(before, ours);
  if (changes.length !== 1) return null;
  const [{ baseFrom, baseTo, from, to }] = changes;
  if (baseFrom === baseTo)
    return { removed: null, without: before, place: baseFrom };
  return from === to
    ? {
        removed: { from: baseFrom, to: baseTo },
        without: ours,
        place: from,
      }
    : null;
}

/**
 * Whether the seed is already past this edit of text the writer corrected
 * later, such as a wrong letter or the backspace that took it back. A person's
 * edits arrive in order, so it is where the seed has what they typed there in
 * the end.
 */
function correctionLanded(
  base: Block | undefined,
  authored: Block,
  seed: Block,
  { last, previous }: HeldText,
): boolean {
  const before = base && textAndBreaks(base);
  const ours = textAndBreaks(authored);
  const theirs = textAndBreaks(seed);
  if (!before || !ours || !theirs || last === null || previous === "write")
    return false;
  const edit = letterEdit(before, ours);
  if (edit === null) return false;
  if (edit.removed && placeOfAll(theirs, before, edit.removed) !== null)
    return false;
  const rest = Array.from(textOfKey(last));
  const final = textChanges(edit.without, rest).find(
    ({ baseFrom, baseTo }) => baseFrom <= edit.place && edit.place <= baseTo,
  );
  if (!final || final.from === final.to) return false;
  // Letters that are still there in the end are `typedTextLanded`'s to find.
  if (!edit.removed && final.baseFrom === final.baseTo) return false;
  const enough =
    previous === "peer-match" ||
    letterCount(rest.slice(final.from, final.to)) >= LANDED_LETTERS;
  return enough && placeOfAll(theirs, rest, final) !== null;
}

/** Where `seed` holds the `typed` part of the writer's text in one piece, if it
 * holds all of that text and others added nothing directly before that part.
 * What they added there can have the same letters by chance. */
function placeOfAll(
  seed: readonly string[],
  text: readonly string[],
  typed: Range,
): number | null {
  // Beside a letter like it, a typed letter may just as well stand further left.
  const length = typed.to - typed.from;
  let first = typed.from;
  while (first > 0 && text[first - 1] === text[first - 1 + length]) first--;
  let start = typed.from;
  for (const { baseFrom, baseTo, from, to } of textChanges(text, seed)) {
    if (baseFrom !== baseTo) return null;
    if (baseFrom >= first && baseFrom < typed.to) return null;
    if (baseFrom < first) start += to - from;
  }
  return start;
}

/** Whether the writer changed a mark outside the text they `typed`, and the
 * seed does not have that change. */
function lacksMarkChange(
  base: Block,
  authored: Block,
  seed: Block,
  typed: Range,
): boolean {
  const was = characterMarks(base);
  const own = characterMarks(authored);
  const kept = characterMarks(seed);
  const changes = textChanges(
    textAndBreaks(base) ?? [],
    textAndBreaks(seed) ?? [],
  );
  for (const part of walk(was.length, changes)) {
    if (!("side" in part)) continue;
    const before = was[part.base];
    const seeded = kept[part.side];
    const after =
      own[
        part.base < typed.from ? part.base : part.base + typed.to - typed.from
      ];
    if (
      before.some((mark) => !mark.isInSet(after) && mark.isInSet(seeded)) ||
      after.some((mark) => !mark.isInSet(before) && !mark.isInSet(seeded))
    )
      return true;
  }
  return false;
}

function endsWithAll(text: readonly string[], end: readonly string[]): boolean {
  const start = text.length - end.length;
  return (
    start >= 0 &&
    end.every((character, index) => character === text[start + index])
  );
}

function letterCount(characters: readonly string[]): number {
  return characters.filter((character) => /\S/u.test(character)).length;
}

/**
 * The start of `left`, what the writer has still to place, as the text `at` one
 * place of the seed already holds it, and where. All of it may stand behind
 * another person's text, where an earlier return put it. Two words can begin
 * alike: short of all of it, only what ends with a word there counts. Too few
 * letters count for nothing, unless they follow an `earlier` edit found there.
 */
function landedRun(
  seed: readonly string[],
  at: Range | undefined,
  left: readonly string[],
  earlier: boolean,
): { readonly from: number; readonly length: number } {
  if (at === undefined) return { from: 0, length: 0 };
  const added = seed.slice(at.from, at.to);
  const enough = letterCount(left) >= LANDED_LETTERS;
  if (enough && endsWithAll(added, left))
    return { from: at.to - left.length, length: left.length };
  let length = sharedPrefix(added, left);
  if (length < left.length || !(earlier || enough))
    while (length > 0 && /\S/u.test(added[length] ?? " ")) length--;
  const certain =
    earlier ||
    length === left.length ||
    letterCount(left.slice(0, length)) >= LANDED_LETTERS;
  return { from: at.from, length: certain ? length : 0 };
}

function textOfKey(key: string): string {
  const value: unknown = JSON.parse(key);
  if (!isRecord(value) || !Array.isArray(value.content)) return "";
  return value.content
    .map((child: unknown) => {
      if (!isRecord(child)) return "";
      if (child.type === "hardBreak") return HARD_BREAK;
      return typeof child.text === "string" ? child.text : "";
    })
    .join("");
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
  landed: Range | null,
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
  let runFrom = 0;
  const parts = theirs.runs.flatMap((leaves, index): ChildPlacement[] => {
    const from = runFrom;
    const to = from + runCharacters(ours.runs[index]).length;
    runFrom = to + 1;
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
        landed:
          landed !== null && landed.from >= from && landed.to <= to
            ? { from: landed.from - from, to: landed.to - from }
            : null,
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

/**
 * The writer only added text to the paragraph, in one place, and the seed's
 * paragraph is the writer's text, with or without text added in one place
 * after the writer's own: a server that took the writer's words, and perhaps
 * later ones, its writer's or another's, on a document whose history does not
 * name them. Placing the authored paragraph beside it would show those words
 * twice. Text added before the end of the writer's could have taken the
 * writer's characters' places, so it proves nothing. A writer who removed or
 * replaced text is not held by a seed that still has it, nor is a writer's
 * mark the seed's characters lack, nor a mark the writer removed. All must hold text only: a hard break or
 * another inline element is not text, and its change stays the merge's to
 * place.
 */
function holdsAuthoredText(
  base: Block | undefined,
  authored: Block,
  seed: Block,
): boolean {
  const before = base === undefined ? [] : plainParagraphCharacters(base);
  const ours = plainParagraphCharacters(authored);
  const theirs = plainParagraphCharacters(seed);
  return (
    before !== undefined &&
    ours !== undefined &&
    theirs !== undefined &&
    ours.length > 0 &&
    addsInOnePlace(ours, before) &&
    addsInOnePlace(theirs, ours) &&
    sharedPrefix(theirs, ours) >=
      sharedPrefix(ours, before) + ours.length - before.length &&
    holdsAuthoredMarks(authored, seed, ours, theirs) &&
    (base === undefined || keepsBaseMarks(base, authored, before, ours))
  );
}

/** Each character's marks, in a paragraph that holds text only. */
function characterMarks(block: Block): (readonly Mark[])[] {
  const value = block.body.values.get(block.child);
  const marks: (readonly Mark[])[] = [];
  if (!value || !("type" in value)) return marks;
  value.forEach((child) => {
    marks.push(...Array.from(textOrBreak(child) ?? "", () => child.marks));
  });
  return marks;
}

/**
 * Every mark on the base's characters is still on the writer's, matched as
 * `addsInOnePlace` matched them: a writer who removed a mark changed the
 * paragraph, and a seed that still has the mark does not hold that change.
 */
function keepsBaseMarks(
  base: Block,
  authored: Block,
  before: readonly string[],
  ours: readonly string[],
): boolean {
  const was = characterMarks(base);
  const own = characterMarks(authored);
  const prefix = sharedPrefix(ours, before);
  return was.every((marks, index) => {
    const at = index < prefix ? index : ours.length - (before.length - index);
    return marks.every((mark) => mark.isInSet(own[at] ?? []));
  });
}

/**
 * Every mark on the writer's characters is on the seed's characters too,
 * matched as `addsInOnePlace` matched them: the shared prefix, then the end.
 */
function holdsAuthoredMarks(
  authored: Block,
  seed: Block,
  ours: readonly string[],
  theirs: readonly string[],
): boolean {
  const own = characterMarks(authored);
  const kept = characterMarks(seed);
  const prefix = sharedPrefix(theirs, ours);
  return own.every((marks, index) => {
    const at = index < prefix ? index : theirs.length - (ours.length - index);
    return marks.every((mark) => mark.isInSet(kept[at] ?? []));
  });
}

/** `longer` is `shorter`, or `shorter` with text added in one place. */
function addsInOnePlace(
  longer: readonly string[],
  shorter: readonly string[],
): boolean {
  return (
    longer.length >= shorter.length &&
    sharedEdges(longer, shorter) === shorter.length
  );
}

const HARD_BREAK = "\n";

function textOrBreak(inline: ProseMirrorNode): string | undefined {
  return inline.type.name === "hardBreak" ? HARD_BREAK : inline.text;
}

/** A paragraph's characters, a hard break as one of them. `undefined` where it
 * holds another inline element. */
function textAndBreaks(block: Block): string[] | undefined {
  const value = block.body.values.get(block.child);
  if (!value || !("type" in value) || value.type.name !== "paragraph")
    return undefined;
  const parts = value.children.map(textOrBreak);
  return parts.some((part) => part === undefined)
    ? undefined
    : Array.from(parts.join(""));
}

function plainParagraphCharacters(block: Block): string[] | undefined {
  const value = block.body.values.get(block.child);
  if (!value || !("type" in value)) return undefined;
  for (let index = 0; index < value.childCount; index++)
    if (!value.child(index).isText) return undefined;
  return paragraphCharacters(block);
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

function mergeContainer(
  base: Block,
  authored: Block,
  seed: Block,
  placing: Placing,
): Block | null {
  const original = container(base);
  const edited = container(authored);
  const peer = container(seed);
  if (
    !original ||
    !edited ||
    !peer ||
    !original.value.sameMarkup(edited.value) ||
    !original.value.sameMarkup(peer.value)
  )
    return null;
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
  const peer = project(base, seed, common, {
    missing,
    edited: edits,
    later: placing.later,
  });
  const merged: Block[] = [];
  for (let index = 0; index <= base.length; index++) {
    const localInsert = authored.inserts.get(index) ?? [];
    const peerInsert = peer.inserts.get(index) ?? [];
    for (let k = 0; k < Math.max(localInsert.length, peerInsert.length); k++)
      merged.push(
        ...mergeSlot(undefined, localInsert[k], peerInsert[k], placing),
      );
    merged.push(
      ...mergeSlot(
        base[index],
        authored.slots.get(index),
        peer.slots.get(index),
        placing,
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
