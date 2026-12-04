import { Fragment, type Node as ProseMirrorNode } from "@tiptap/pm/model";

/**
 * Three-way merge of one body's blocks, and of the words in one block.
 *
 * The servers merge a window's edit with a saved one by
 * `mergeDocumentsThreeWay`, in the server's repository. Words are aligned and
 * ordered here as they are there, with the new copy as the saved side: the
 * same tokens, the same longest common subsequence down to its ties, and at
 * one place the saved insertion first. A difference would put the same two
 * insertions in one order in the window and in the other on the server.
 */

/**
 * Up to this many (base × side) pairs the alignment is the servers' own. Past
 * it they build no table, and {@link distantUnits} aligns the parts.
 */
const CELL_BUDGET = 1_000_000;

/** What one side put in place of the base units `baseStart` to `baseEnd`. */
interface Hunk<T> {
  readonly baseStart: number;
  readonly baseEnd: number;
  readonly units: readonly T[];
  readonly keys: readonly string[];
}

interface Keyed<T> {
  readonly units: readonly T[];
  readonly keys: readonly string[];
}

/** The longest common subsequence, as (base index, side index) pairs. */
function longestCommonUnits(
  base: readonly string[],
  side: readonly string[],
): [number, number][] {
  const stride = side.length + 1;
  const from = new Uint8Array((base.length + 1) * stride);
  let previousRow = new Int32Array(stride);
  let currentRow = new Int32Array(stride);
  for (let i = 1; i <= base.length; i++) {
    for (let j = 1; j <= side.length; j++) {
      let best = 0;
      let direction = 0;
      if (base[i - 1] === side[j - 1]) {
        best = previousRow[j - 1] + 1;
        direction = 1;
      }
      if (previousRow[j] > best) {
        best = previousRow[j];
        direction = 2;
      }
      if (currentRow[j - 1] > best) {
        best = currentRow[j - 1];
        direction = 3;
      }
      currentRow[j] = best;
      from[i * stride + j] = direction;
    }
    [previousRow, currentRow] = [currentRow, previousRow];
  }

  const matches: [number, number][] = [];
  let i = base.length;
  let j = side.length;
  while (i > 0 && j > 0) {
    const direction = from[i * stride + j];
    if (direction === 1) matches.push([--i, --j]);
    else if (direction === 2) i--;
    else j--;
  }
  return matches.reverse();
}

/** How many units the two share from the start, and then from the end. */
function sharedEnds(
  base: readonly string[],
  side: readonly string[],
): { readonly start: number; readonly end: number } {
  const shorter = Math.min(base.length, side.length);
  let start = 0;
  while (start < shorter && base[start] === side[start]) start++;
  let end = 0;
  while (end < shorter - start && base.at(-1 - end) === side.at(-1 - end))
    end++;
  return { start, end };
}

/**
 * The units that are once in each, in an order both agree on: a moved one is
 * left out, with those it was moved past.
 */
function singleUnits(
  base: readonly string[],
  side: readonly string[],
): [number, number][] {
  const places = (units: readonly string[]) => {
    const place = new Map<string, number>();
    for (const [index, unit] of units.entries())
      place.set(unit, place.has(unit) ? -1 : index);
    return place;
  };
  const inSide = places(side);
  const candidates = [...places(base)].flatMap(([unit, baseIndex]) => {
    const sideIndex = inSide.get(unit) ?? -1;
    return baseIndex < 0 || sideIndex < 0
      ? []
      : [[baseIndex, sideIndex] as [number, number]];
  });
  let last = -1;
  const ascending = candidates.map(([, sideIndex]) => {
    const isPast = sideIndex > last;
    last = Math.max(last, sideIndex);
    return isPast;
  });
  let next = side.length;
  return candidates
    .toReversed()
    .filter(([, sideIndex], index) => {
      const isBefore = sideIndex < next;
      next = Math.min(next, sideIndex);
      return isBefore && ascending[candidates.length - 1 - index];
    })
    .reverse();
}

/**
 * An alignment of two long runs: the ends they share, the units that are once
 * in each, and between two of those the longest common subsequence again. A
 * part that is still too long has no common unit, so it counts as replaced.
 */
function distantUnits(
  base: readonly string[],
  side: readonly string[],
): [number, number][] {
  const { start, end } = sharedEnds(base, side);
  const baseEnd = base.length - end;
  const sideEnd = side.length - end;

  const matches: [number, number][] = Array.from({ length: start }, (_, at) => [
    at,
    at,
  ]);
  let from: [number, number] = [start, start];
  const between = (baseTo: number, sideTo: number): void => {
    const [baseFrom, sideFrom] = from;
    if ((baseTo - baseFrom) * (sideTo - sideFrom) > CELL_BUDGET) return;
    for (const [baseIndex, sideIndex] of longestCommonUnits(
      base.slice(baseFrom, baseTo),
      side.slice(sideFrom, sideTo),
    ))
      matches.push([baseFrom + baseIndex, sideFrom + sideIndex]);
  };
  for (const [baseIndex, sideIndex] of singleUnits(
    base.slice(start, baseEnd),
    side.slice(start, sideEnd),
  )) {
    between(start + baseIndex, start + sideIndex);
    matches.push([start + baseIndex, start + sideIndex]);
    from = [start + baseIndex + 1, start + sideIndex + 1];
  }
  between(baseEnd, sideEnd);
  for (let at = 0; at < end; at++) matches.push([baseEnd + at, sideEnd + at]);
  return matches;
}

function commonUnits(
  base: readonly string[],
  side: readonly string[],
): [number, number][] {
  return base.length * side.length > CELL_BUDGET
    ? distantUnits(base, side)
    : longestCommonUnits(base, side);
}

/** Everything `side` changed. */
function diffHunks<T>(base: readonly string[], side: Keyed<T>): Hunk<T>[] {
  const hunks: Hunk<T>[] = [];
  let baseIndex = 0;
  let sideIndex = 0;
  for (const [nextBase, nextSide] of [
    ...commonUnits(base, side.keys),
    [base.length, side.keys.length],
  ]) {
    if (nextBase > baseIndex || nextSide > sideIndex)
      hunks.push({
        baseStart: baseIndex,
        baseEnd: nextBase,
        units: side.units.slice(sideIndex, nextSide),
        keys: side.keys.slice(sideIndex, nextSide),
      });
    baseIndex = nextBase + 1;
    sideIndex = nextSide + 1;
  }
  return hunks;
}

/** An insertion takes no base range, so it is inside one only when strictly so. */
function overlaps(
  a: Pick<Hunk<unknown>, "baseStart" | "baseEnd">,
  b: Pick<Hunk<unknown>, "baseStart" | "baseEnd">,
): boolean {
  return a.baseStart < b.baseEnd && b.baseStart < a.baseEnd;
}

function isSameChange(a: Hunk<unknown>, b: Hunk<unknown>): boolean {
  return (
    a.baseStart === b.baseStart &&
    a.baseEnd === b.baseEnd &&
    a.keys.length === b.keys.length &&
    a.keys.every((key, index) => key === b.keys[index])
  );
}

interface SidedHunk<T> extends Hunk<T> {
  readonly side: "seed" | "local";
}

/** In base order; at one place an insertion first, and the seed's before ours. */
function inBaseOrder<T>(
  seed: readonly Hunk<T>[],
  local: readonly Hunk<T>[],
): SidedHunk<T>[] {
  return [
    ...seed.map((hunk) => ({ ...hunk, side: "seed" as const })),
    ...local.map((hunk) => ({ ...hunk, side: "local" as const })),
  ].sort((a, b) => a.baseStart - b.baseStart || a.baseEnd - b.baseEnd);
}

/** One stretch of the base with what each side made of it. */
export interface MergeRegion {
  readonly base: readonly ProseMirrorNode[];
  readonly local: readonly ProseMirrorNode[];
  readonly seed: readonly ProseMirrorNode[];
}

/**
 * Which of `blocks` is `block` with changes: the one that shares the most words
 * with it. Null when none shares a word, or two share as many.
 */
function counterpartOf(
  block: ProseMirrorNode,
  blocks: readonly ProseMirrorNode[],
): number | null {
  const text = (each: ProseMirrorNode) => each.textContent.match(/\S+/g) ?? [];
  const words = text(block);
  const shared = blocks.map((each) => commonUnits(words, text(each)).length);
  const most = Math.max(0, ...shared);
  return most > 0 && shared.filter((count) => count === most).length === 1
    ? shared.indexOf(most)
    : null;
}

/**
 * A run of blocks replaced by as many is read as each block changed in place.
 * Where one block became several, or several became one, the one it is with
 * changes is told by its words, and the others were added or deleted beside it.
 */
function blockByBlock(
  base: readonly ProseMirrorNode[],
  hunk: Hunk<ProseMirrorNode>,
): readonly Hunk<ProseMirrorNode>[] {
  const { baseStart, baseEnd, units, keys } = hunk;
  const part = (
    baseFrom: number,
    baseTo: number,
    from: number,
    to: number,
  ): Hunk<ProseMirrorNode>[] =>
    baseFrom === baseTo && from === to
      ? []
      : [
          {
            baseStart: baseFrom,
            baseEnd: baseTo,
            units: units.slice(from, to),
            keys: keys.slice(from, to),
          },
        ];
  const replaced = base.slice(baseStart, baseEnd);
  if (replaced.length === units.length)
    return units.flatMap((_, at) =>
      part(baseStart + at, baseStart + at + 1, at, at + 1),
    );
  const inUnits =
    replaced.length === 1 ? counterpartOf(replaced[0], units) : null;
  if (inUnits !== null)
    return [
      ...part(baseStart, baseStart, 0, inUnits),
      ...part(baseStart, baseEnd, inUnits, inUnits + 1),
      ...part(baseEnd, baseEnd, inUnits + 1, units.length),
    ];
  const inBase = units.length === 1 ? counterpartOf(units[0], replaced) : null;
  if (inBase !== null)
    return [
      ...part(baseStart, baseStart + inBase, 0, 0),
      ...part(baseStart + inBase, baseStart + inBase + 1, 0, 1),
      ...part(baseStart + inBase + 1, baseEnd, 1, 1),
    ];
  return [hunk];
}

/**
 * Splits a run of blocks so that changes to different blocks are in different
 * regions, however close the blocks are.
 */
export function splitMergeRegions(
  run: MergeRegion,
  key: (block: ProseMirrorNode) => string,
): MergeRegion[] {
  const keys = run.base.map(key);
  const hunksOf = (blocks: readonly ProseMirrorNode[]) =>
    diffHunks(keys, { units: blocks, keys: blocks.map(key) }).flatMap((hunk) =>
      blockByBlock(run.base, hunk),
    );
  const seed = hunksOf(run.seed);
  const local = hunksOf(run.local);

  const regions: MergeRegion[] = [];
  let position = 0;
  let open: SidedHunk<ProseMirrorNode>[] = [];
  let range = { baseStart: 0, baseEnd: 0 };
  const sideOf = (side: "seed" | "local"): ProseMirrorNode[] => {
    const blocks: ProseMirrorNode[] = [];
    let cursor = range.baseStart;
    for (const hunk of open) {
      if (hunk.side !== side) continue;
      blocks.push(...run.base.slice(cursor, hunk.baseStart), ...hunk.units);
      cursor = hunk.baseEnd;
    }
    return [...blocks, ...run.base.slice(cursor, range.baseEnd)];
  };
  const close = (): void => {
    if (open.length === 0) return;
    regions.push({
      base: run.base.slice(range.baseStart, range.baseEnd),
      local: sideOf("local"),
      seed: sideOf("seed"),
    });
    position = range.baseEnd;
    open = [];
  };
  const keep = (to: number): void => {
    const base = run.base.slice(position, to);
    if (base.length > 0) regions.push({ base, local: base, seed: base });
    position = to;
  };
  for (const hunk of inBaseOrder(seed, local)) {
    const samePlace =
      hunk.baseStart === range.baseStart && hunk.baseEnd === range.baseEnd;
    if (open.length > 0 && (samePlace || overlaps(range, hunk))) {
      open.push(hunk);
      range = {
        baseStart: range.baseStart,
        baseEnd: Math.max(range.baseEnd, hunk.baseEnd),
      };
      continue;
    }
    close();
    keep(hunk.baseStart);
    open = [hunk];
    range = hunk;
  }
  close();
  keep(run.base.length);
  return regions;
}

/** A word with the pieces its marks split it into, or one inline atom. */
type Word = readonly ProseMirrorNode[];

/** Runs of whitespace and of everything else, whatever marks they carry. */
function wordsOf(block: ProseMirrorNode): Keyed<Word> | null {
  const children: ProseMirrorNode[] = [];
  block.forEach((node) => {
    children.push(node);
  });
  if (children.some((node) => !node.isText && !node.isAtom)) return null;

  const words: ProseMirrorNode[][] = [];
  let open: "space" | "word" | null = null;
  for (const node of children) {
    if (!node.isText) {
      words.push([node]);
      open = null;
      continue;
    }
    for (const text of node.text?.match(/\s+|\S+/g) ?? []) {
      const kind = /^\s/.test(text) ? "space" : "word";
      const piece = node.type.schema.text(text, node.marks);
      if (kind === open) words.at(-1)?.push(piece);
      else words.push([piece]);
      open = kind;
    }
  }
  return {
    units: words,
    keys: words.map((word) =>
      JSON.stringify(word.map((piece): unknown => piece.toJSON())),
    ),
  };
}

/** All that `side` changed, as the one span between the ends it left alone. */
function changedSpan<T>(base: readonly string[], side: Keyed<T>): Hunk<T> {
  const { units, keys } = side;
  const { start, end } = sharedEnds(base, keys);
  return {
    baseStart: start,
    baseEnd: base.length - end,
    units: units.slice(start, units.length - end),
    keys: keys.slice(start, keys.length - end),
  };
}

function isPlainText(block: ProseMirrorNode): boolean {
  return block.children.every(
    ({ isText, marks }) => isText && marks.length === 0,
  );
}

interface SidedChanges<T> {
  readonly seed: readonly Hunk<T>[];
  readonly local: readonly Hunk<T>[];
}

/** Both sides' changes to one block's words, or null where they overlap. */
function composableChanges(
  base: readonly string[],
  local: Keyed<Word>,
  seed: Keyed<Word>,
  isPlain: boolean,
): SidedChanges<Word> | null {
  const localHunks = diffHunks(base, local);
  // A change both sides made is made once, as the servers do.
  const seedHunks = diffHunks(base, seed).filter(
    (hunk) => !localHunks.some((ours) => isSameChange(ours, hunk)),
  );
  if (
    !localHunks.some((ours) => seedHunks.some((hunk) => overlaps(ours, hunk)))
  )
    return { seed: seedHunks, local: localHunks };
  // Between repeated words an alignment can place a change where the other
  // side's is. Each side's change as one span does not: where the two spans are
  // apart, each lies in words the other left alone. As on the servers, for text
  // without marks.
  const ours = changedSpan(base, local);
  const theirs = changedSpan(base, seed);
  return isPlain &&
    (ours.baseEnd <= theirs.baseStart || theirs.baseEnd <= ours.baseStart)
    ? { seed: [theirs], local: [ours] }
    : null;
}

/**
 * Our change and the seed's to one text block, in one block: null when they
 * are not of one kind, or both changed the same words.
 */
function mergeWords(
  base: ProseMirrorNode,
  local: ProseMirrorNode,
  seed: ProseMirrorNode,
): ProseMirrorNode | null {
  if (!base.isTextblock || !base.sameMarkup(local) || !base.sameMarkup(seed))
    return null;
  const baseWords = wordsOf(base);
  const localWords = wordsOf(local);
  const seedWords = wordsOf(seed);
  if (baseWords === null || localWords === null || seedWords === null)
    return null;
  const changes = composableChanges(
    baseWords.keys,
    localWords,
    seedWords,
    [base, local, seed].every(isPlainText),
  );
  if (changes === null) return null;

  const words: Word[] = [];
  let position = 0;
  for (const hunk of inBaseOrder(changes.seed, changes.local)) {
    words.push(
      ...baseWords.units.slice(position, hunk.baseStart),
      ...hunk.units,
    );
    position = hunk.baseEnd;
  }
  words.push(...baseWords.units.slice(position));
  const content = Fragment.fromArray(words.flat());
  return seed.type.validContent(content) ? seed.copy(content) : null;
}

/**
 * A region both sides changed, merged inside its one block, or null when that
 * block's place or the words' is not clear.
 */
export function mergeRegionWords({
  base,
  local,
  seed,
}: MergeRegion): readonly ProseMirrorNode[] | null {
  if (base.length !== 1 || local.length !== 1 || seed.length !== 1) return null;
  const merged = mergeWords(base[0], local[0], seed[0]);
  return merged === null ? null : [merged];
}
