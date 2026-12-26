import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  draftWithBoxBelow,
  editorNodeSize,
} from "@/components/chat/composer/draft-with-box-below";
import { contentHasInput } from "@/lib/composer/composer-content";
import {
  joinTypedText,
  textChanges,
  type JoinStep,
} from "@/lib/editor/join-typed-text";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import type { DraftSelection } from "@/stores/composer/composer-draft-store";

interface Unit {
  readonly letter: string;
  readonly node: JsonContent;
  readonly position: number;
}

// The editor counts UTF-16 positions, a chip as one and paragraph boundaries
// as two. The text join counts Unicode characters. Keep the source node with
// each character so marks and attachments survive in either direction.
function units(doc: JsonContent, atoms: Map<string, string>): Unit[] {
  const result: Unit[] = [];
  let position = 1;
  for (const [index, block] of (doc.content ?? []).entries()) {
    if (index > 0) {
      result.push({ letter: "\n", node: block, position });
      position += 2;
    }
    for (const node of block.content ?? []) {
      if (node.type === "text") {
        for (const letter of node.text ?? "") {
          result.push({ letter, node, position });
          position += letter.length;
        }
      } else {
        const key = JSON.stringify(node);
        const letter =
          atoms.get(key) ?? String.fromCodePoint(0xf0000 + atoms.size);
        atoms.set(key, letter);
        result.push({ letter, node, position });
        position++;
      }
    }
  }
  return result;
}

function width({ node, letter }: Unit): number {
  if (node.type === "paragraph") return 2;
  return node.type === "text" ? letter.length : 1;
}

/** A sent draft is gone, including all unchanged words and attachments. */
function additions(base: string[], local: string[]): JoinStep[] {
  const words = (letters: string[]) =>
    letters
      .join("")
      .match(/\s*[^\s\u{f0000}-\u{ffffd}]+|[\u{f0000}-\u{ffffd}]|\s+/gu) ?? [];
  const original = words(base);
  const ours = words(local);
  const offsets = [0];
  for (const word of ours)
    offsets.push(offsets[offsets.length - 1] + Array.from(word).length);
  const runs: JoinStep[] = [];
  for (const change of textChanges(original, ours)) {
    const start = offsets[change.from];
    const before = Array.from(
      original.slice(change.baseFrom, change.baseTo).join(""),
    );
    const after = local.slice(start, offsets[change.to]);
    const edits = textChanges(before, after);
    // Keep a replacement whole, including shared letters (Monday → Tuesday).
    // For an extension or a deletion keep only the characters actually added.
    const replaced =
      edits.some((h) => h.baseTo > h.baseFrom) &&
      edits.some((h) => h.to > h.from);
    let fromWord = 0;
    while (
      replaced &&
      before[fromWord] === after[fromWord] &&
      fromWord < after.length &&
      /\s/u.test(after[fromWord])
    )
      fromWord++;
    for (const { from, to } of replaced
      ? [{ from: fromWord, to: after.length }]
      : edits)
      for (let index = from; index < to; index++)
        runs.push({ kind: "add", local: start + index });
  }
  // A new paragraph's leading boundary follows a paragraph that was sent.
  const first = runs.findIndex(
    (step) => step.kind === "add" && local[step.local] !== "\n",
  );
  return first > 0 ? runs.slice(first) : runs;
}

const letters = (items: readonly Unit[]) => items.map((item) => item.letter);
const graphemeSegmenter = new Intl.Segmenter(undefined, {
  granularity: "grapheme",
});

function isWordEndUnit(unit: Unit, following: Unit | undefined): boolean {
  if (unit.node.type === "hardBreak" || /\s/u.test(unit.letter)) return true;
  if (!/\p{P}/u.test(unit.letter)) return false;
  return following === undefined || !/[\p{L}\p{N}]/u.test(following.letter);
}

interface UnitSlice {
  readonly items: readonly Unit[];
  readonly from: number;
  readonly to: number;
}

function commonPrefixLength(a: UnitSlice, b: UnitSlice): number {
  const limit = Math.min(a.to - a.from, b.to - b.from);
  let count = 0;
  while (
    count < limit &&
    a.items[a.from + count].letter === b.items[b.from + count].letter
  ) {
    count++;
  }
  return count;
}

interface GraphemeWindow {
  readonly offsets: Int32Array;
  readonly total: number;
  readonly segments: Intl.Segments;
}

function buildGraphemeWindow(
  items: readonly Unit[],
  from: number,
  to: number,
  tail: Unit | undefined,
): GraphemeWindow {
  const count = to - from;
  const offsets = new Int32Array(count + 2);
  const parts: string[] = [];
  let total = 0;
  for (let i = 0; i < count; i++) {
    offsets[i] = total;
    const { letter } = items[from + i];
    parts.push(letter);
    total += letter.length;
  }
  offsets[count] = total;
  if (tail !== undefined) {
    parts.push(tail.letter);
    total += tail.letter.length;
  }
  offsets[count + 1] = total;
  return {
    offsets,
    total,
    segments: graphemeSegmenter.segment(parts.join("")),
  };
}

function isGraphemeBoundary(window: GraphemeWindow, index: number): boolean {
  const offset = window.offsets[index];
  return (
    offset === window.total ||
    window.segments.containing(offset)?.index === offset
  );
}

function buildNextNonMark(
  items: readonly Unit[],
  from: number,
  to: number,
): Int32Array {
  const count = to - from;
  const next = new Int32Array(count);
  let current = to;
  for (let i = count - 1; i >= 0; i--) {
    if (!/\p{M}/u.test(items[from + i].letter)) current = from + i;
    next[i] = current;
  }
  return next;
}

interface InsertionSlide {
  readonly before: readonly Unit[];
  readonly start: number;
  readonly baseFrom: number;
  readonly baseTo: number;
  readonly ours: readonly Unit[];
  readonly mineFrom: number;
  readonly mineTo: number;
  readonly theirs: readonly Unit[];
  readonly otherFrom: number;
  readonly otherTo: number;
}

function canSlideInsertionLeft(slide: InsertionSlide, shift: number): boolean {
  const mineFrom = slide.mineFrom - shift;
  const mineTo = slide.mineTo - shift;
  const otherFrom = slide.otherFrom - shift;
  const otherTo = slide.otherTo - shift;
  if (
    mineFrom <= 0 ||
    mineTo <= mineFrom ||
    otherFrom <= 0 ||
    otherTo <= otherFrom
  )
    return false;
  const ch = slide.before[slide.baseFrom - shift - 1].letter;
  return (
    slide.ours[mineTo - 1].letter === ch &&
    slide.theirs[otherTo - 1].letter === ch &&
    slide.ours[mineFrom - 1].letter === ch &&
    slide.theirs[otherFrom - 1].letter === ch
  );
}

function maxLeftSlide(slide: InsertionSlide): number {
  if (slide.baseFrom !== slide.baseTo) return 0;
  let shift = 0;
  while (
    slide.baseFrom - shift > slide.start &&
    canSlideInsertionLeft(slide, shift)
  ) {
    shift++;
  }
  return shift;
}

interface ShiftSearch {
  readonly before: readonly Unit[];
  readonly baseTo: number;
  readonly shortSlice: UnitSlice;
  readonly longSlice: UnitSlice;
  readonly shortLen: number;
  readonly windowStart: number;
  nextNonMark: Int32Array | null;
}

function unitAfterBoundaryAt(
  search: ShiftSearch,
  boundaryIndex: number,
  longEnd: number,
  following: Unit | undefined,
): Unit | undefined {
  if (boundaryIndex + 1 >= longEnd) return following;
  search.nextNonMark ??= buildNextNonMark(
    search.longSlice.items,
    search.windowStart,
    search.longSlice.to,
  );
  const candidate = search.nextNonMark[boundaryIndex + 1 - search.windowStart];
  return candidate < longEnd ? search.longSlice.items[candidate] : following;
}

function wordEndAtShift(search: ShiftSearch, shift: number): boolean {
  const longEnd = search.longSlice.to - shift;
  const boundaryIndex = search.longSlice.from - shift + search.shortLen;
  const boundaryUnit = search.longSlice.items[boundaryIndex];
  const following = search.before[search.baseTo - shift];
  if (
    isWordEndUnit(
      boundaryUnit,
      /\p{P}/u.test(boundaryUnit.letter)
        ? unitAfterBoundaryAt(search, boundaryIndex, longEnd, following)
        : undefined,
    )
  )
    return true;
  const previous = search.shortSlice.items[search.shortSlice.to - 1 - shift];
  return previous.node.type === "hardBreak" || /\s/u.test(previous.letter);
}

function matchingInsertionShift(slide: InsertionSlide): number | null {
  const mine: UnitSlice = {
    items: slide.ours,
    from: slide.mineFrom,
    to: slide.mineTo,
  };
  const peer: UnitSlice = {
    items: slide.theirs,
    from: slide.otherFrom,
    to: slide.otherTo,
  };
  const mineLen = mine.to - mine.from;
  const peerLen = peer.to - peer.from;
  const shortSlice = mineLen < peerLen ? mine : peer;
  const longSlice = shortSlice === mine ? peer : mine;
  const shortLen = shortSlice.to - shortSlice.from;
  const longLen = longSlice.to - longSlice.from;
  const prefix = commonPrefixLength(shortSlice, longSlice);
  if (shortLen === longLen) return prefix === shortLen ? 0 : null;
  if (shortLen === 0) return null;
  const maxShift = maxLeftSlide(slide);
  const minShift = shortLen - prefix;
  if (minShift > maxShift) return null;
  const windowStart = longSlice.from - maxShift;
  const search: ShiftSearch = {
    before: slide.before,
    baseTo: slide.baseTo,
    shortSlice,
    longSlice,
    shortLen,
    windowStart,
    nextNonMark: null,
  };
  let graphemes: GraphemeWindow | null = null;
  for (let shift = minShift; shift <= maxShift; shift++) {
    if (!wordEndAtShift(search, shift)) continue;
    graphemes ??= buildGraphemeWindow(
      longSlice.items,
      windowStart,
      longSlice.to,
      slide.before[slide.baseTo],
    );
    if (isGraphemeBoundary(graphemes, maxShift - shift + shortLen))
      return shift;
  }
  return null;
}

// Two identical edits of a word count once, even when one writer has
// already gone on typing in another part of the draft.
function withSharedEdits(before: Unit[], ours: Unit[], theirs: Unit[]): Unit[] {
  const base = letters(before);
  const mine = textChanges(base, letters(ours));
  const peer = new Map(
    textChanges(base, letters(theirs)).map((change) => [
      change.baseFrom,
      change,
    ]),
  );
  const result: Unit[] = [];
  let start = 0;
  for (const change of mine) {
    const other = peer.get(change.baseFrom);
    if (!other || other.baseTo !== change.baseTo) continue;
    const shift = matchingInsertionShift({
      before,
      start,
      baseFrom: change.baseFrom,
      baseTo: change.baseTo,
      ours,
      mineFrom: change.from,
      mineTo: change.to,
      theirs,
      otherFrom: other.from,
      otherTo: other.to,
    });
    if (shift === null) continue;
    const baseFrom = change.baseFrom - shift;
    const baseTo = change.baseTo - shift;
    const local = ours.slice(change.from - shift, change.to - shift);
    const saved = theirs.slice(other.from - shift, other.to - shift);
    const shorter = local.length < saved.length ? local : saved;
    for (let i = start; i < baseFrom; i++) result.push(before[i]);
    const stripMarks = baseFrom === baseTo && local.length !== saved.length;
    for (const part of shorter)
      result.push(
        stripMarks
          ? { ...part, node: { ...part.node, marks: undefined } }
          : part,
      );
    start = baseTo;
  }
  return result.concat(before.slice(start));
}

// Map exact matches by their position in the original. A trailing empty
// paragraph may have become the note or disappeared when blocks were joined.
function unchangedBlocks(
  base: string[],
  blocks: JsonContent[],
): Map<number, number> {
  const matches = new Map<number, number>();
  const keys = blocks.map((block) => JSON.stringify(block));
  let original = 0;
  let next = 0;
  for (const edit of textChanges(base, keys)) {
    while (next < edit.from) matches.set(original++, next++);
    original = edit.baseTo;
    next = edit.to;
  }
  while (next < blocks.length) matches.set(original++, next++);
  return matches;
}

function joinBlocks(
  base: JsonContent,
  local: JsonContent,
  selection: DraftSelection | null,
  saved: JsonContent,
) {
  const before = (base.content ?? []).map((block) => JSON.stringify(block));
  const ours = local.content ?? [];
  const deleted = !contentHasInput(saved);
  const kept = unchangedBlocks(before, ours);
  const omit = new Set(kept.values());
  const map = (offset: number) => {
    let start = 0;
    let removed = 0;
    for (const [index, block] of ours.entries()) {
      if (start >= offset) break;
      const size = editorNodeSize(block);
      if (omit.has(index)) removed += Math.min(size, offset - start);
      start += size;
    }
    return Math.max(1, offset - removed);
  };
  const remaining = { ...local, content: ours.filter((_, i) => !omit.has(i)) };
  const caret = selection && {
    from: map(selection.from),
    to: map(selection.to),
  };
  if (deleted)
    return contentHasInput(remaining)
      ? { content: remaining, selection: caret }
      : { content: saved, selection: null };

  // Remove a locally deleted block only where the other writer left the
  // original intact. Keep a changed block, even at the same position.
  const theirs = saved.content ?? [];
  const remove = new Set<number>();
  for (const [original, index] of unchangedBlocks(before, theirs)) {
    if (!kept.has(original)) remove.add(index);
  }
  const trimmed = {
    ...saved,
    content: theirs.filter((_, i) => !remove.has(i)),
  };
  if (!contentHasInput(trimmed) && !contentHasInput(remaining))
    return draftWithBoxBelow(saved, local, selection);
  return draftWithBoxBelow(trimmed, remaining, caret);
}

function joinLetters(
  before: string[],
  ours: string[],
  theirs: string[],
): JoinStep[] {
  // Appending punctuation changes no existing word, even when the saved
  // version also changed the word immediately before the insertion.
  const at = before.length;
  const suffix = ours.slice(at).join("");
  if (
    at > 0 &&
    /^\p{P}+$/u.test(suffix) &&
    !theirs.join("").endsWith(suffix) &&
    before.every((c, i) => ours[i] === c)
  ) {
    return [
      ...joinTypedText(before, before, theirs),
      ...ours
        .slice(at)
        .map<JoinStep>((_, i) => ({ kind: "add", local: at + i })),
    ];
  }
  return joinTypedText(before, ours, theirs);
}

export function joinComposerEdits(
  base: JsonContent | undefined,
  local: JsonContent,
  selection: DraftSelection | null,
  saved: JsonContent,
): { content: JsonContent; selection: DraftSelection | null } {
  if (jsonValuesEqual(local, saved) || jsonValuesEqual(base, saved))
    return { content: local, selection };
  if (jsonValuesEqual(local, base)) return { content: saved, selection: null };
  if (!base) return draftWithBoxBelow(saved, local, selection);
  if (
    [base, local, saved].some((doc) =>
      doc.content?.some((block) => block.type !== "paragraph"),
    )
  )
    return joinBlocks(base, local, selection, saved);
  const atoms = new Map<string, string>();
  const original = units(base, atoms);
  const ours = units(local, atoms);
  const theirs = units(saved, atoms);
  const before = contentHasInput(saved)
    ? withSharedEdits(original, ours, theirs)
    : original;
  const steps = contentHasInput(saved)
    ? joinLetters(letters(before), letters(ours), letters(theirs))
    : additions(letters(before), letters(ours));
  return assemble(steps, { before, ours, theirs }, saved, selection);
}

function assemble(
  steps: JoinStep[],
  { before, ours, theirs }: { before: Unit[]; ours: Unit[]; theirs: Unit[] },
  saved: JsonContent,
  selection: DraftSelection | null,
) {
  let paragraph: JsonContent = {
    ...saved.content?.[0],
    type: "paragraph",
    content: [],
  };
  const blocks = [paragraph];
  let position = 1;
  const positions = new Map<number, number>();
  for (const step of steps) {
    if (step.kind === "remove") continue;
    const own =
      step.kind === "space" || step.local === null
        ? undefined
        : ours[step.local];
    let part: Unit;
    if (step.kind === "space")
      part = { node: { type: "text" }, letter: " ", position };
    else if (step.kind === "add") part = ours[step.local];
    else {
      part = theirs[step.saved];
      if (
        own &&
        step.base !== null &&
        !jsonValuesEqual(before[step.base].node.marks, own.node.marks)
      )
        part = own;
    }
    if (own) {
      if (!positions.has(own.position)) positions.set(own.position, position);
      positions.set(own.position + width(own), position + width(part));
    }
    position += width(part);
    const { node, letter } = part;
    if (node.type === "paragraph") {
      paragraph = { ...node, content: [] };
      blocks.push(paragraph);
      continue;
    }
    appendInline(paragraph, node, letter);
  }
  const at = (offset: number) => {
    const exact = positions.get(offset);
    if (exact !== undefined) return exact;
    if (offset === 1) return 1;
    for (const [own, mapped] of positions) if (own >= offset) return mapped;
    return position;
  };
  return {
    content: { ...saved, content: blocks },
    selection: selection && { from: at(selection.from), to: at(selection.to) },
  };
}

function appendInline(
  paragraph: JsonContent,
  node: JsonContent,
  letter: string,
): void {
  const children = (paragraph.content ??= []);
  const previous = children.at(-1);
  if (node.type !== "text") children.push(node);
  else if (
    previous?.type === "text" &&
    jsonValuesEqual(previous.marks, node.marks)
  )
    previous.text = (previous.text ?? "") + letter;
  else children.push({ ...node, text: letter });
}
