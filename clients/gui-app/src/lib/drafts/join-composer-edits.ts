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

const letters = (items: Unit[]) => items.map((item) => item.letter);

function sameReplacement(shorter: Unit[], longer: Unit[]): boolean {
  if (
    shorter.length !== longer.length &&
    (shorter.length === 0 || !/\s/u.test(longer[shorter.length].letter))
  )
    return false;
  return shorter.every(({ letter }, index) => letter === longer[index].letter);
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
    const local = ours.slice(change.from, change.to);
    const saved = theirs.slice(other.from, other.to);
    const shorter = local.length < saved.length ? local : saved;
    const longer = shorter === local ? saved : local;
    if (!sameReplacement(shorter, longer)) continue;
    for (let i = start; i < change.baseFrom; i++) result.push(before[i]);
    for (const part of shorter) result.push(part);
    start = change.baseTo;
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

// Align both replacements to the same original range before the bounded
// diff can assign a shared suffix (such as the last digit) to just one side.
function sharedReplacement(base: string, local: string, saved: string) {
  const mine = changedSpan(base, local);
  const peer = changedSpan(base, saved);
  if (mine.to === mine.from || peer.to === peer.from) return null;
  const from = Math.min(mine.from, peer.from);
  const tail = base.length - Math.max(mine.to, peer.to);
  const shorter = local.length < saved.length ? local : saved;
  const longer = shorter === local ? saved : local;
  const part = shorter.slice(from, shorter.length - tail);
  const whole = longer.slice(from, longer.length - tail);
  if (
    !part ||
    !part.trim() ||
    base.slice(from, base.length - tail).includes(part)
  )
    return null;
  const at = whole.indexOf(part);
  if (at < 0 || (at > 0 && !/\s/u.test(whole.charAt(at - 1)))) return null;
  const end = at + part.length;
  if (end < whole.length && !/\s/u.test(whole.charAt(end))) return null;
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

function plainJoin(base: string, local: string, saved: string) {
  const common = sharedReplacement(base, local, saved);
  if (common) return common;
  const front = aroundDeletion(base, local, saved);
  if (front) return { text: front.text, map: (pos: number) => pos };
  const back = aroundDeletion(base, saved, local);
  if (back) return { text: back.text, map: (pos: number) => pos + back.start };
  if (saved.startsWith(base) || !local.startsWith(base)) return null;
  const suffix = local.slice(base.length);
  if (!/^\p{P}+$/u.test(suffix) || saved.endsWith(suffix)) return null;
  const map = (pos: number) =>
    pos > base.length
      ? pos + saved.length - base.length
      : Math.min(pos, saved.length + 1);
  return { text: saved + suffix, map };
}

function joinPlainParagraph(
  documents: JsonContent[],
  selection: DraftSelection | null,
) {
  const [base, local, saved] = documents.map((doc) => {
    const block = doc.content?.[0];
    if (doc.content?.length !== 1 || block?.content?.length !== 1)
      return undefined;
    const node = block.content[0];
    return node.type === "text" && !node.marks?.length ? node.text : undefined;
  });
  if (!base || !local || !saved) return null;
  const joined = plainJoin(base, local, saved);
  if (!joined) return null;
  const { text, map } = joined;
  return {
    content: {
      ...documents[2],
      content: documents[2].content?.map((block) => ({
        ...block,
        content: [{ type: "text", text }],
      })),
    },
    selection: selection && {
      from: map(selection.from),
      to: map(selection.to),
    },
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
  const plain = joinPlainParagraph(documents, selection);
  if (plain) return plain;
  const atoms = new Map<string, string>();
  const [original, ours, theirs] = splitRuns(documents).map((matches, index) =>
    units(documents[index], atoms, matches),
  );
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
