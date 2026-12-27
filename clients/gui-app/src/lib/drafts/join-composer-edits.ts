import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  draftWithBoxBelow,
  editorNodeSize,
} from "@/components/chat/composer/draft-with-box-below";
import { contentHasInput } from "@/lib/composer/composer-blocks";
import {
  composerWords,
  joinWords,
  textChanges,
  type JoinStep,
} from "@/lib/editor/join-typed-text";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import type { DraftSelection } from "@/stores/composer/composer-draft-store";

interface Unit {
  readonly letter: string;
  readonly run?: string;
  readonly node: JsonContent;
  readonly position: number;
}

// The editor counts UTF-16 positions, a chip as one and paragraph boundaries
// as two. The text join counts Unicode characters. Keep the source node with
// each character so marks and attachments survive in either direction.
function units(
  doc: JsonContent,
  atoms: Map<string, string>,
  matches: Map<number, number>,
): Unit[] {
  let at = 0;
  const result: Unit[] = [];
  let position = 1;
  function addText(node: JsonContent) {
    const text = node.text ?? "";
    const start = at;
    const end = start + text.length;
    while (at < end) {
      const next = matches.get(at);
      if (next !== undefined) {
        const run = text.slice(at - start, next - start);
        const key = "text:" + run;
        const letter =
          atoms.get(key) ?? String.fromCodePoint(0xf0000 + atoms.size);
        atoms.set(key, letter);
        result.push({ letter, run, node, position });
        position += run.length;
        at = next;
      } else {
        const letter = String.fromCodePoint(text.codePointAt(at - start) ?? 0);
        result.push({ letter, node, position });
        position += letter.length;
        at += letter.length;
      }
    }
  }
  for (const [index, block] of (doc.content ?? []).entries()) {
    if (index > 0) {
      result.push({ letter: "\n", node: block, position });
      position += 2;
    }
    for (const node of block.content ?? []) {
      if (node.type === "text") {
        addText(node);
      } else {
        const key = "node:" + JSON.stringify(node);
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

function width({ node, letter, run }: Unit): number {
  if (run) return run.length;
  if (node.type === "paragraph") return 2;
  return node.type === "text" ? letter.length : 1;
}

/** A sent draft is gone, including all unchanged words and attachments. */
function additions(base: string[], local: string[]): JoinStep[] {
  const original = composerWords(base.join(""));
  const ours = composerWords(local.join(""));
  const offsets = [0];
  for (const word of ours)
    offsets.push(offsets[offsets.length - 1] + Array.from(word).length);
  const runs: JoinStep[] = [];
  let wholeEnd = -1;
  const followsWholeWord = (at: number) =>
    wholeEnd === at - 1 && at > 0 && /^\s+$/u.test(ours[at - 1]);
  for (const change of textChanges(original, ours)) {
    const prior = original.slice(change.baseFrom, change.baseTo);
    for (let at = change.from; at < change.to; at++) {
      const start = offsets[at];
      const after = local.slice(start, offsets[at + 1]);
      // Never align letters across a word boundary. A replaced word stays
      // whole, while an extension contributes only the inserted characters.
      const before = prior.length === 1 ? prior[0] : undefined;
      const edits =
        before === undefined ? [] : textChanges(Array.from(before), after);
      const keepWhole =
        before === undefined ||
        (edits.some((h) => h.baseFrom < h.baseTo) &&
          edits.some((h) => h.from < h.to));
      // The separator between consecutive replacement words belongs to
      // the new phrase. Extensions alone have no such shared separator.
      if (keepWhole && followsWholeWord(at)) {
        for (let i = offsets[at - 1]; i < start; i++)
          runs.push({ kind: "add", local: i });
      }
      wholeEnd = keepWhole ? at + 1 : -1;
      for (const { from, to } of keepWhole
        ? [{ from: 0, to: after.length }]
        : edits)
        for (let index = from; index < to; index++)
          runs.push({ kind: "add", local: start + index });
    }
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
      ...joinWords(before, before, theirs, composerWords),
      ...ours
        .slice(at)
        .map<JoinStep>((_, i) => ({ kind: "add", local: at + i })),
    ];
  }
  return joinWords(before, ours, theirs, composerWords);
}

function joinAlignedBlock(
  block: JsonContent,
  mine: JsonContent,
  peer: JsonContent,
  caret: DraftSelection | null,
) {
  const doc = (part: JsonContent) => ({ type: "doc", content: [part] });
  const paragraph =
    block.type === "paragraph" &&
    mine.type === "paragraph" &&
    peer.type === "paragraph";
  if (
    !paragraph &&
    (!jsonValuesEqual(block, mine) || !jsonValuesEqual(block, peer))
  )
    return null;
  return paragraph
    ? joinComposerEdits(doc(block), doc(mine), caret, doc(peer))
    : { content: doc(block), selection: caret };
}
// Diff only the text between unchanged rich blocks. Each block has two
// boundary positions, and a selection can start and end in different ones.
function joinAlignedBlocks(
  base: JsonContent,
  local: JsonContent,
  selection: DraftSelection | null,
  saved: JsonContent,
) {
  const before = base.content ?? [];
  const ours = local.content ?? [];
  const theirs = saved.content ?? [];
  if (before.length !== ours.length || before.length !== theirs.length)
    return null;
  const blocks: JsonContent[] = [];
  let original = 0;
  let mapped = 0;
  const mappedSelection = selection && { ...selection };
  for (const [index, block] of before.entries()) {
    const mine = ours[index];
    const peer = theirs[index];
    const size = editorNodeSize(mine);
    const relative = (at: number) =>
      Math.max(1, Math.min(size - 1, at - original));
    const caret = selection && {
      from: relative(selection.from),
      to: relative(selection.to),
    };
    const joined = joinAlignedBlock(block, mine, peer, caret);
    if (!joined) return null;
    const next = joined.content.content ?? [];
    const span = next.reduce((sum, node) => sum + editorNodeSize(node), 0);
    const remap = (pos: number, key: "from" | "to") => {
      if (pos <= original || pos >= original + size) return undefined;
      return (
        mapped + (joined.selection?.[key] ?? Math.min(relative(pos), span - 1))
      );
    };
    if (mappedSelection) {
      mappedSelection.from =
        remap(selection.from, "from") ?? mappedSelection.from;
      mappedSelection.to = remap(selection.to, "to") ?? mappedSelection.to;
    }
    blocks.push(...next);
    original += size;
    mapped += span;
  }
  return {
    content: { ...saved, content: blocks },
    selection: mappedSelection,
  };
}

function changedSpan(before: string, after: string) {
  let left = 0;
  const limit = Math.min(before.length, after.length);
  while (left < limit && before.charCodeAt(left) === after.charCodeAt(left))
    left++;
  let tail = 0;
  while (
    tail < limit - left &&
    before.charCodeAt(before.length - tail - 1) ===
      after.charCodeAt(after.length - tail - 1)
  )
    tail++;
  // Neither boundary may split a surrogate pair.
  if (left && /[\uD800-\uDBFF]/u.test(before.charAt(left - 1))) left--;
  if (tail && /[\uDC00-\uDFFF]/u.test(before.charAt(before.length - tail)))
    tail--;
  return {
    from: left,
    to: before.length - tail,
    inserted: after.slice(left, after.length - tail),
  };
}

// A long matching run can occupy a single position in the diff. Keep its
// actual UTF-16 range for the editor. Split it wherever either side edited
// it or changed marks, so a run never hides an edit from the other side.
interface Match {
  readonly base: number;
  readonly side: number;
  readonly size: number;
}

function matchingRuns(base: string, side: string): Match[] {
  const runs: Match[] = [];
  const middle = changedSpan(base, side);
  const { from, to, inserted } = middle;
  if (from) runs.push({ base: 0, side: 0, size: from });
  if (base.length > to)
    runs.push({
      base: to,
      side: from + inserted.length,
      size: base.length - to,
    });
  if (from < to && inserted) {
    const original = base.slice(from, to);
    const at = inserted.indexOf(original);
    if (at >= 0)
      runs.push({ base: from, side: from + at, size: original.length });
    else matchMiddle(original, inserted, from, runs);
  }
  return runs;
}

// Bound the frontier for unrelated pastes. First align words, then lines
// if the word budget is exhausted. Unmatched text is kept verbatim.
function matchMiddle(
  original: string,
  inserted: string,
  offset: number,
  runs: Match[],
) {
  const words = /[\p{L}\p{M}\p{N}\p{Pc}]+|[^\S\n]+|[\s\S]/gu;
  const lines = /[^\n]*\n|[^\n]+$/gu;
  for (const pattern of [words, lines]) {
    const before = original.match(pattern) ?? [];
    const after = inserted.match(pattern) ?? [];
    const start = runs.length;
    let base = offset;
    let side = offset;
    let at = 0;
    for (const edit of textChanges(before, after)) {
      const size = before.slice(at, edit.baseFrom).join("").length;
      if (size) runs.push({ base, side, size });
      base += size + before.slice(edit.baseFrom, edit.baseTo).join("").length;
      side += size + after.slice(edit.from, edit.to).join("").length;
      at = edit.baseTo;
    }
    const size = offset + original.length - base;
    if (size) runs.push({ base, side, size });
    if (runs.length > start) return;
  }
}

function textLayout(doc: JsonContent) {
  const parts: string[] = [];
  const cuts = new Set<number>();
  let at = 0;
  for (const block of doc.content ?? [])
    for (const node of block.content ?? []) {
      if (!node.text) continue;
      parts.push(node.text);
      at += node.text.length;
      cuts.add(at);
    }
  return { text: parts.join(""), cuts, spans: new Map<number, number>() };
}

// With no shared words, the result keeps both replacements in full.
// Check the actual inserted text first. A shared beginning still needs
// the normal boundary check, even if neither side kept any original word.
function separateReplacements(texts: string[], matches: Match[][]) {
  const [base, local, saved] = texts;
  if (local.startsWith(saved) || saved.startsWith(local)) return false;
  const end = base.trimEnd().length;
  const trailing = base.slice(end);
  if (
    !texts.every(
      (text) =>
        /^\S/u.test(text) && text.slice(text.trimEnd().length) === trailing,
    )
  )
    return false;
  return matches.every((runs) => runs.every((run) => run.base >= end));
}

function splitRuns(documents: JsonContent[]) {
  const layouts = documents.map(textLayout);
  const [base, ...sides] = layouts;
  const matches = sides.map((side) => matchingRuns(base.text, side.text));
  if (
    layouts.every((layout) => layout.cuts.size === 1) &&
    separateReplacements(
      layouts.map((layout) => layout.text),
      matches,
    )
  ) {
    return layouts.map(({ text }) => new Map([[0, text.trimEnd().length]]));
  }
  for (const [index, runs] of matches.entries()) {
    for (const { base: from, side, size } of runs) {
      base.cuts.add(from);
      base.cuts.add(from + size);
      for (const cut of sides[index].cuts)
        if (cut > side && cut < side + size) base.cuts.add(from + cut - side);
    }
  }
  // Only fold complete, unchanged words. Leave both edges visible to
  // the word join and compare insertions in full, including separators.
  const cuts = [...base.cuts].sort((a, b) => a - b);
  let start = 0;
  for (const end of cuts) {
    const text = base.text.slice(start, end);
    const first = text.indexOf(" ");
    const last = text.lastIndexOf(" ");
    if (first >= 0 && last > first + 1) {
      const left = start + first + 1;
      const right = start + last;
      for (const [index, runs] of matches.entries()) {
        const match = runs.find(
          (run) => run.base <= start && run.base + run.size >= end,
        );
        if (!match) continue;
        const shift = match.side - match.base;
        sides[index].spans.set(left + shift, right + shift);
        base.spans.set(left, right);
      }
    }
    start = end;
  }
  return [base, ...sides].map(({ spans }) => spans);
}

// A correction can start or stop inside a word ("Jane" to "John"), or
// just remove its ending ("testing" to "test"). Compare the resulting
// words over one common range before aligning individual letters.
function correctionRange(base: string, local: string, saved: string) {
  const mine = changedSpan(base, local);
  const peer = changedSpan(base, saved);
  let from = Math.min(mine.from, peer.from);
  let tail = base.length - Math.max(mine.to, peer.to);
  const texts = [base, local, saved];
  const word = /[\p{L}\p{M}\p{N}\p{Pc}]/u;
  while (
    from > 0 &&
    word.test(base.charAt(from - 1)) &&
    texts.some((text) => word.test(text.charAt(from)))
  )
    from--;
  while (
    tail > 0 &&
    word.test(base.charAt(base.length - tail)) &&
    texts.some((text) => word.test(text.charAt(text.length - tail - 1)))
  )
    tail--;
  return { from, tail };
}

function phraseOffset(whole: string, part: string) {
  const at = whole.indexOf(part);
  if (at < 0 || (at > 0 && !/\s/u.test(whole.charAt(at - 1)))) return -1;
  const end = at + part.length;
  if (end === whole.length || /\s/u.test(whole.charAt(end))) return at;
  return /^\p{P}(?:\p{P}|\s|$)/u.test(whole.slice(end)) ? at : -1;
}

function sharedReplacement(base: string, local: string, saved: string) {
  const { from, tail } = correctionRange(base, local, saved);
  const shorter = local.length < saved.length ? local : saved;
  const longer = shorter === local ? saved : local;
  // Both discarded the same words and one then continued around what
  // remained. Do not take a longer version that still has the deleted text.
  const change = changedSpan(base, shorter);
  if (
    !change.inserted &&
    !longer.includes(base.slice(change.from, change.to).trim())
  ) {
    const start = phraseOffset(longer, shorter);
    if (start >= 0)
      return {
        text: longer,
        map: (pos: number) => (shorter === local ? pos + start : pos),
      };
  }
  const part = shorter.slice(from, shorter.length - tail);
  if (
    !part.trim() ||
    phraseOffset(base.slice(from, base.length - tail), part) >= 0
  )
    return null;
  const whole = longer.slice(from, longer.length - tail);
  const at = phraseOffset(whole, part);
  if (at < 0) return null;
  const map = (pos: number) => {
    if (shorter !== local || pos <= from) return pos;
    return (
      pos +
      (pos > local.length - tail + 1 ? longer.length - shorter.length : at)
    );
  };
  return { text: longer, map };
}

// The same deletion can align with either neighbouring space. When
// both writers kept the same middle, take their additions at either end.
function aroundDeletion(base: string, left: string, right: string) {
  const prefix = changedSpan(base, right).from;
  if (!prefix || !left.endsWith(base.slice(-1))) return null;
  const start = left.indexOf(base.slice(0, prefix));
  if (start <= 0) return null;
  const middle = left.slice(start);
  if (
    !right.startsWith(middle) ||
    middle.length <= prefix ||
    middle.length >= base.length
  )
    return null;
  if (changedSpan(base, middle).inserted) return null;
  return { text: left.slice(0, start) + right, start };
}

// Find the longest suffix of left that starts right. The prefix table
// keeps a run of repeated words linear even when only the last one differs.
function sharedEnding(left: string, right: string): number {
  const limit = Math.min(left.length, right.length);
  const borders = new Uint32Array(limit);
  const extend = (length: number, letter: string) => {
    while (length && right[length] !== letter) length = borders[length - 1];
    return right[length] === letter ? length + 1 : length;
  };
  for (let i = 1; i < limit; i++) {
    borders[i] = extend(borders[i - 1], right[i]);
  }
  let length = 0;
  for (let i = left.length - limit; i < left.length; i++) {
    length = extend(length, left[i]);
  }
  return length;
}

function oppositeAdditions(base: string, left: string, right: string) {
  // Ignore a shared trailing separator only while matching. The right
  // version supplies it in the result, after the writer's continuation.
  const tail = base.slice(base.trimEnd().length);
  const first =
    tail && left.endsWith(tail) && right.endsWith(tail)
      ? left.slice(0, -tail.length)
      : left;
  const length = sharedEnding(first, right);
  const start = first.length - length;
  if (
    !length ||
    !/\s/u.test(left.charAt(start - 1)) ||
    !/^(?:\s|\p{P}(?:\p{P}|\s|$))/u.test(right.slice(length))
  )
    return null;
  const shared = right.slice(0, length);
  // Matching part of a word or a phrase already in the original is
  // insufficient evidence that both writers made the same correction.
  if (!shared.trim() || phraseOffset(base, shared) >= 0) return null;
  return {
    text: left.slice(0, start) + right,
    start,
    prefixEnd: first.length + 1,
  };
}

function plainJoin(base: string, local: string, saved: string) {
  const common = sharedReplacement(base, local, saved);
  if (common) return common;
  const front = aroundDeletion(base, local, saved);
  if (front) return { text: front.text, map: (pos: number) => pos };
  const back = aroundDeletion(base, saved, local);
  if (back) return { text: back.text, map: (pos: number) => pos + back.start };
  const left = oppositeAdditions(base, local, saved);
  const right = oppositeAdditions(base, saved, local);
  if (left && !right) {
    const added = left.text.length - local.length;
    return {
      text: left.text,
      map: (pos: number) => (pos > left.prefixEnd ? pos + added : pos),
    };
  }
  if (right && !left)
    return { text: right.text, map: (pos: number) => pos + right.start };
  if (saved.startsWith(base) || !local.startsWith(base)) return null;
  const suffix = local.slice(base.length);
  if (!/^\p{P}+$/u.test(suffix) || saved.endsWith(suffix)) return null;
  const map = (pos: number) =>
    pos > base.length
      ? pos + saved.length - base.length
      : Math.min(pos, saved.length + 1);
  return { text: saved + suffix, map };
}

function sameTextStyle(base: JsonContent, node: JsonContent) {
  return (
    base.type === "text" &&
    node.type === "text" &&
    jsonValuesEqual(base.marks, node.marks) &&
    jsonValuesEqual(base.attrs, node.attrs)
  );
}

// An unchanged mention, mark or paragraph around a correction does not
// change how its text is joined. Only splice when the context matches
// exactly. The unit join handles changes to the structure or formatting.
function textRun(documents: JsonContent[]) {
  const [base, local, saved] = documents.map((doc) => doc.content ?? []);
  if (![local, saved].every((blocks) => blocks.length === base.length))
    return null;
  let offset = 0;
  let change = null;
  for (const [index, block] of base.entries()) {
    const blocks = [block, local[index], saved[index]];
    const [before, ours, theirs] = blocks.map((item) => item.content ?? []);
    if (before.length !== ours.length || before.length !== theirs.length)
      return null;
    for (const [at, node] of before.entries()) {
      const mine = ours[at];
      const peer = theirs[at];
      if (!jsonValuesEqual(node, mine) || !jsonValuesEqual(node, peer)) {
        if (
          change ||
          !node.text ||
          !mine.text ||
          !peer.text ||
          !sameTextStyle(node, mine) ||
          !sameTextStyle(node, peer)
        )
          return null;
        change = {
          index,
          at,
          offset,
          base: node.text,
          local: mine.text,
          saved: peer.text,
        };
      }
      offset += mine.text?.length ?? 1;
    }
    offset += 2;
  }
  return change;
}

function joinTextRun(
  documents: JsonContent[],
  selection: DraftSelection | null,
) {
  const run = textRun(documents);
  if (!run) return null;
  const { base, local, saved, offset } = run;
  const joined = plainJoin(base, local, saved);
  if (!joined) return null;
  const { text, map } = joined;
  const remap = (pos: number) => {
    if (pos <= offset) return pos;
    if (pos > offset + local.length + 1)
      return pos + text.length - local.length;
    return offset + map(pos - offset);
  };
  const blocks = [...(documents[2].content ?? [])];
  const block = blocks[run.index];
  const nodes = [...(block.content ?? [])];
  nodes[run.at] = { ...nodes[run.at], text };
  blocks[run.index] = { ...block, content: nodes };
  return {
    content: { ...documents[2], content: blocks },
    selection: selection && {
      from: remap(selection.from),
      to: remap(selection.to),
    },
  };
}

function wordsInParagraph(doc: JsonContent) {
  if (doc.content?.length !== 1) return null;
  const nodes = doc.content[0].content;
  if (nodes?.length !== 1 || nodes[0].type !== "text") return null;
  const text = nodes[0].text;
  if (!text || text.endsWith(" ") || /[^\S ]/u.test(text)) return null;
  return { node: nodes[0], text };
}

function wordEnd(text: string, start: number) {
  const space = text.indexOf(" ", start);
  return space < 0 ? text.length : space;
}

// After Send, matching spaces alone can pair every extension with the
// wrong word. Accept an alignment only if it explains the entire edit
// as intact words with suffixes and one additional word.
function extendedWords(
  before: string,
  after: string,
  selection: DraftSelection | null,
) {
  let text = "";
  let from = 1;
  let to = 1;
  function keep(start: number, end: number) {
    text += after.slice(start, end);
    if (!selection) return;
    from += Math.max(0, Math.min(end, selection.from - 1) - start);
    to += Math.max(0, Math.min(end, selection.to - 1) - start);
  }
  let added = false;
  let extensions = 0;
  let local = 0;
  for (let at = 0; at < before.length;) {
    const end = wordEnd(before, at);
    if (end === at) return null;
    const word = before.slice(at, end);
    if (!after.startsWith(word, local)) {
      const next = after.indexOf(" ", local);
      if (added || next <= local || !after.startsWith(word, next + 1))
        return null;
      // A leading word owns its following space. Else use the preceding one.
      if (local === 0) keep(0, next + 1);
      else keep(local - 1, next);
      added = true;
      local = next + 1;
    }
    const stop = wordEnd(after, local);
    if (stop > local + word.length) {
      keep(local + word.length, stop);
      extensions++;
    }
    local = stop + 1;
    at = end + 1;
  }
  if (extensions < 2) return null;
  if (added) {
    if (local !== after.length + 1) return null;
  } else {
    if (local >= after.length || after.includes(" ", local)) return null;
    keep(local - 1, after.length);
  }
  return { text, selection: selection && { from, to } };
}

function extensionsAfterSend(
  base: JsonContent,
  local: JsonContent,
  selection: DraftSelection | null,
  saved: JsonContent,
) {
  const original = wordsInParagraph(base);
  const current = wordsInParagraph(local);
  if (!original || !current || current.text.length <= original.text.length)
    return null;
  const result = extendedWords(original.text, current.text, selection);
  if (!result) return null;
  const node = { ...current.node, text: result.text };
  const block = { ...saved.content?.[0], type: "paragraph", content: [node] };
  return {
    content: { ...saved, content: [block] },
    selection: result.selection,
  };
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
  const documents = [base, local, saved];
  if (
    documents.some((doc) =>
      doc.content?.some((block) => block.type !== "paragraph"),
    )
  ) {
    if (documents.every((doc) => (doc.content?.length ?? 0) > 1)) {
      const aligned = joinAlignedBlocks(base, local, selection, saved);
      if (aligned) return aligned;
    }
    return joinBlocks(base, local, selection, saved);
  }
  const sent = !contentHasInput(saved);
  if (sent) {
    const extensions = extensionsAfterSend(base, local, selection, saved);
    if (extensions) return extensions;
  }
  const plain = joinTextRun(documents, selection);
  if (plain) return plain;
  const atoms = new Map<string, string>();
  const [original, ours, theirs] = splitRuns(documents).map((matches, index) =>
    units(documents[index], atoms, matches),
  );
  const before = !sent ? withSharedEdits(original, ours, theirs) : original;
  const steps = !sent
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
  function mapPosition(own: Unit, part: Unit) {
    if (!positions.has(own.position)) positions.set(own.position, position);
    positions.set(own.position + width(own), position + width(part));
    if (own.run && selection) {
      for (const offset of [selection.from, selection.to]) {
        if (offset > own.position && offset < own.position + own.run.length)
          positions.set(offset, position + offset - own.position);
      }
    }
  }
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
    if (own) mapPosition(own, part);
    position += width(part);
    const { node, letter } = part;
    if (node.type === "paragraph") {
      paragraph = { ...node, content: [] };
      blocks.push(paragraph);
      continue;
    }
    appendInline(paragraph, node, part.run ?? letter);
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
