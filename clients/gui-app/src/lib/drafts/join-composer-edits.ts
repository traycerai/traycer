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

// A long plain paste has no marks or atom boundaries to map. Find the
// replacement in UTF-16 directly, without allocating a Unit per character.
function plain(doc: JsonContent) {
  if (!contentHasInput(doc)) return "";
  const paragraph = doc.content?.[0];
  const node = paragraph?.content?.[0];
  if (
    doc.content?.length === 1 &&
    paragraph?.type === "paragraph" &&
    paragraph.content?.length === 1 &&
    node?.type === "text" &&
    !node.marks?.length
  )
    return node.text ?? "";
  return null;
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

function joinLongText(
  before: string,
  ours: string,
  theirs: string,
  selection: DraftSelection | null,
) {
  const mine = changedSpan(before, ours);
  const other = changedSpan(before, theirs);
  const shift = theirs.length - before.length;
  const ahead = mine.to <= other.from && mine.from !== other.from;
  const behind = mine.from >= other.to;
  // Ambiguous overlap retains both insertions. A remote delete leaves only
  // the local replacement, never the unchanged draft around it.
  let at = other.from + other.inserted.length;
  if (ahead) at = mine.from;
  else if (behind) at = mine.from + shift;
  const cut = ahead || behind ? mine.to - mine.from : 0;
  const text = theirs.slice(0, at) + mine.inserted + theirs.slice(at + cut);
  const map = (pos: number) => {
    const offset = pos - 1;
    if (offset >= mine.from && offset <= mine.from + mine.inserted.length)
      return 1 + at + offset - mine.from;
    return Math.max(
      1,
      Math.min(text.length + 1, pos + (offset >= other.to ? shift : 0)),
    );
  };
  return {
    content: {
      type: "doc",
      content: [
        text
          ? { type: "paragraph", content: [{ type: "text", text }] }
          : { type: "paragraph" },
      ],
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
  const large = documents.some((doc) => editorNodeSize(doc) > 1024);
  if (large) {
    const [before, ours, theirs] = documents.map(plain);
    if (before !== null && ours !== null && theirs !== null)
      return joinLongText(before, ours, theirs, selection);
  }
  if (
    large ||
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
