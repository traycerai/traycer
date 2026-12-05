// At each parent and textblock, keep equal ends, then anchor units that occur
// once on each side of the remaining run and cross no other anchor. Descend
// into one-to-one gaps of the same kind and replace every other gap in one
// step. Text units are runs of whitespace or non-whitespace and individual
// inline nodes. Within a run, keep the common character prefix and suffix
// and replace the middle. Apply marks after matching the underlying units.
import {
  Fragment,
  Mark,
  Slice,
  type Node as ProseMirrorNode,
} from "@tiptap/pm/model";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import {
  AddMarkStep,
  AddNodeMarkStep,
  RemoveMarkStep,
  RemoveNodeMarkStep,
  ReplaceStep,
} from "@tiptap/pm/transform";
import { isRecord } from "@/lib/editor/prosemirror-json";

interface UnitPair {
  readonly before: number;
  readonly after: number;
}

function commonEnds(before: readonly string[], after: readonly string[]) {
  const limit = Math.min(before.length, after.length);
  let prefix = 0;
  let suffix = 0;
  while (prefix < limit && before[prefix] === after[prefix]) prefix += 1;
  while (
    suffix < limit - prefix &&
    before[before.length - suffix - 1] === after[after.length - suffix - 1]
  ) {
    suffix += 1;
  }
  return { prefix, suffix };
}

function uniqueIndexes(
  units: readonly string[],
  start: number,
  end: number,
): Map<string, number | null> {
  const indices = new Map<string, number | null>();
  for (let index = start; index < end; index += 1) {
    const key = units[index];
    indices.set(key, indices.has(key) ? null : index);
  }
  return indices;
}

function alignedUnits(
  before: readonly string[],
  after: readonly string[],
): UnitPair[] {
  const { prefix, suffix } = commonEnds(before, after);
  const beforeEnd = before.length - suffix;
  const afterEnd = after.length - suffix;
  const newIndices = uniqueIndexes(after, prefix, afterEnd);
  const candidates: UnitPair[] = [];
  let largest = -1;
  const increasing = new Set<UnitPair>();
  for (const [key, oldIndex] of uniqueIndexes(before, prefix, beforeEnd)) {
    const newIndex = newIndices.get(key);
    if (oldIndex === null || newIndex === null || newIndex === undefined)
      continue;
    const pair = { before: oldIndex, after: newIndex };
    candidates.push(pair);
    if (newIndex > largest) increasing.add(pair);
    largest = Math.max(largest, newIndex);
  }

  const anchors: UnitPair[] = [];
  for (let i = suffix - 1; i >= 0; i -= 1) {
    anchors.push({ before: beforeEnd + i, after: afterEnd + i });
  }
  let smallest = afterEnd;
  for (const pair of candidates.reverse()) {
    if (pair.after < smallest && increasing.has(pair)) anchors.push(pair);
    smallest = Math.min(smallest, pair.after);
  }
  for (let i = prefix - 1; i >= 0; i -= 1) {
    anchors.push({ before: i, after: i });
  }
  return anchors;
}

function canonicalKey(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) =>
    isRecord(entry)
      ? Object.fromEntries(
          Object.keys(entry)
            .sort()
            .map((name) => [name, entry[name]]),
        )
      : entry,
  );
}

function withoutMarks(node: ProseMirrorNode): ProseMirrorNode {
  const unmarked = node.mark(Mark.none);
  return node.isLeaf
    ? unmarked
    : unmarked.copy(Fragment.fromArray(node.children.map(withoutMarks)));
}

function blockKey(node: ProseMirrorNode): string {
  return canonicalKey(withoutMarks(node).toJSON());
}

function updateMarks(
  transaction: Transaction,
  { from, to }: { readonly from: number; readonly to: number },
  before: ProseMirrorNode,
  after: readonly Mark[],
): void {
  if (Mark.sameSet(before.marks, after)) return;
  const removed = before.marks.filter((mark) => !mark.isInSet(after));
  const added = after.filter((mark) => !mark.isInSet(before.marks));
  const retained = before.marks.filter((mark) => mark.isInSet(after));
  const rebuilt = added.reduce<readonly Mark[]>(
    (marks, mark) => mark.addToSet(marks),
    retained,
  );
  const sameOrder = Mark.sameSet(rebuilt, after);
  for (const mark of sameOrder ? removed : before.marks) {
    transaction.step(
      before.isText
        ? new RemoveMarkStep(from, to, mark)
        : new RemoveNodeMarkStep(from, mark),
    );
  }
  for (const mark of sameOrder ? added : after) {
    transaction.step(
      before.isText
        ? new AddMarkStep(from, to, mark)
        : new AddNodeMarkStep(from, mark),
    );
  }
}

function updateInlineMarks(
  transaction: Transaction,
  position: number,
  before: Fragment,
  after: Fragment,
): void {
  if (before.eq(after)) return;

  let beforeIndex = 0;
  let afterIndex = 0;
  let old = before.child(beforeIndex);
  let next = after.child(afterIndex);
  let oldEnd = old.nodeSize;
  let newEnd = next.nodeSize;
  for (let offset = 0; offset < before.size;) {
    const end = Math.min(oldEnd, newEnd);
    updateMarks(
      transaction,
      { from: position + offset, to: position + end },
      old,
      next.marks,
    );
    offset = end;
    if (offset === before.size) break;
    if (offset === oldEnd) {
      old = before.child(++beforeIndex);
      oldEnd += old.nodeSize;
    }
    if (offset === newEnd) {
      next = after.child(++afterIndex);
      newEnd += next.nodeSize;
    }
  }
}

type InlineUnit =
  | {
      readonly kind: "word" | "space";
      readonly text: string;
      readonly offset: number;
      readonly key: string;
    }
  | {
      readonly kind: "node";
      readonly node: ProseMirrorNode;
      readonly offset: number;
      readonly key: string;
    };

function inlineUnits(block: ProseMirrorNode): InlineUnit[] {
  const units: InlineUnit[] = [];
  // Unmarking and merging text lets a word span several differently marked text nodes.
  const content = Fragment.fromArray(
    block.children.map((child) => child.mark(Mark.none)),
  );
  content.forEach((node, offset) => {
    if (node.text !== undefined) {
      let start = offset;
      for (const run of node.text.matchAll(/\s+|\S+/gu)) {
        const value = run[0];
        units.push({
          kind: /^\s/u.test(value) ? "space" : "word",
          text: value,
          offset: start,
          key: `text:${value}`,
        });
        start += value.length;
      }
    } else {
      units.push({
        kind: "node",
        node,
        offset,
        key: node.isAtom
          ? `atom:${canonicalKey([node.type.name, node.attrs])}`
          : `inline:${blockKey(node)}`,
      });
    }
  });
  return units;
}

function replaceRange(
  transaction: Transaction,
  from: number,
  to: number,
  after: Fragment,
): void {
  transaction.step(new ReplaceStep(from, to, new Slice(after, 0, 0)));
}

interface InlineContent {
  readonly units: readonly InlineUnit[];
  readonly content: Fragment;
}

function inlineGap(
  before: InlineContent,
  after: InlineContent,
  start: UnitPair,
  end: UnitPair,
) {
  const old = before.units.at(start.before);
  const next = after.units.at(start.after);
  const from = old?.offset ?? before.content.size;
  const to = before.units.at(end.before)?.offset ?? before.content.size;
  const insertFrom = next?.offset ?? after.content.size;
  const insertTo = after.units.at(end.after)?.offset ?? after.content.size;
  if (
    end.before !== start.before + 1 ||
    end.after !== start.after + 1 ||
    old === undefined ||
    next === undefined ||
    old.kind === "node" ||
    next.kind !== old.kind
  ) {
    return { from, to, insert: after.content.cut(insertFrom, insertTo) };
  }

  const oldChars = [...old.text];
  const nextChars = [...next.text];
  const { prefix, suffix } = commonEnds(oldChars, nextChars);
  const leadingSize = oldChars.slice(0, prefix).join("").length;
  const trailingSize = oldChars.slice(oldChars.length - suffix).join("").length;
  return {
    from: from + leadingSize,
    to: to - trailingSize,
    insert: after.content.cut(
      insertFrom + leadingSize,
      insertTo - trailingSize,
    ),
  };
}

function replaceTextblockContent(
  transaction: Transaction,
  contentStart: number,
  before: ProseMirrorNode,
  after: ProseMirrorNode,
): void {
  const oldUnits = inlineUnits(before);
  const nextUnits = inlineUnits(after);
  const oldInline = { units: oldUnits, content: before.content };
  const nextInline = { units: nextUnits, content: after.content };
  const anchors = alignedUnits(
    oldUnits.map((unit) => unit.key),
    nextUnits.map((unit) => unit.key),
  );
  let right = { before: oldUnits.length, after: nextUnits.length };
  for (const left of [...anchors, { before: -1, after: -1 }]) {
    const start = { before: left.before + 1, after: left.after + 1 };
    if (start.before < right.before || start.after < right.after) {
      const { from, to, insert } = inlineGap(
        oldInline,
        nextInline,
        start,
        right,
      );
      replaceRange(transaction, contentStart + from, contentStart + to, insert);
    }

    if (left.before >= 0) {
      const old = oldUnits[left.before];
      const next = nextUnits[left.after];
      if (
        old.kind === "node" &&
        next.kind === "node" &&
        !old.node.content.eq(next.node.content)
      ) {
        replaceContent(
          transaction,
          old.node,
          next.node,
          contentStart + old.offset + 1,
        );
      }
    }
    right = left;
  }
  const current = transaction.doc.nodeAt(contentStart - 1);
  if (current === null) throw new Error("Missing mapped textblock");
  updateInlineMarks(transaction, contentStart, current.content, after.content);
}

function updateBlock(
  transaction: Transaction,
  position: number,
  before: ProseMirrorNode,
  after: ProseMirrorNode,
): void {
  if (before.eq(after)) return;
  for (const key of Object.keys(after.attrs)) {
    const value: unknown = after.attrs[key];
    if (
      !before.hasMarkup(
        before.type,
        { ...before.attrs, [key]: value },
        before.marks,
      )
    ) {
      transaction.setNodeAttribute(position, key, value);
    }
  }
  if (!before.isLeaf) replaceContent(transaction, before, after, position + 1);
  updateMarks(
    transaction,
    { from: position, to: position + after.nodeSize },
    before,
    after.marks,
  );
}

function replaceContent(
  transaction: Transaction,
  previous: ProseMirrorNode,
  candidate: ProseMirrorNode,
  contentStart: number,
): void {
  if (previous.content.eq(candidate.content)) return;
  if (previous.inlineContent) {
    replaceTextblockContent(transaction, contentStart, previous, candidate);
    return;
  }

  const offsets: number[] = [];
  previous.forEach((_block, offset) => offsets.push(contentStart + offset));
  offsets.push(contentStart + previous.content.size);
  const anchors = alignedUnits(
    previous.children.map(blockKey),
    candidate.children.map(blockKey),
  );
  let right = { before: previous.childCount, after: candidate.childCount };
  for (const left of [...anchors, { before: -1, after: -1 }]) {
    const oldStart = left.before + 1;
    const newStart = left.after + 1;
    if (oldStart < right.before || newStart < right.after) {
      const old = previous.children.at(oldStart);
      const next = candidate.children.at(newStart);
      if (
        right.before === oldStart + 1 &&
        right.after === newStart + 1 &&
        old !== undefined &&
        next !== undefined &&
        old.type === next.type
      ) {
        updateBlock(transaction, offsets[oldStart], old, next);
      } else {
        replaceRange(
          transaction,
          offsets[oldStart],
          offsets[right.before],
          Fragment.fromArray(candidate.children.slice(newStart, right.after)),
        );
      }
    }
    if (left.before >= 0) {
      updateBlock(
        transaction,
        offsets[left.before],
        previous.child(left.before),
        candidate.child(left.after),
      );
    }
    right = left;
  }
}

/** Build the swap against the drained state and an already projected successor. */
export function buildDocumentSwapTransaction(
  state: EditorState,
  candidate: ProseMirrorNode,
): Transaction {
  const previous = state.doc;
  if (!previous.sameMarkup(candidate)) {
    throw new Error("Document swap requires matching root markup");
  }
  candidate.check();
  const transaction = state.tr.setMeta("addToHistory", false);
  if (previous.eq(candidate)) return transaction;

  replaceContent(transaction, previous, candidate, 0);
  if (!transaction.doc.eq(candidate)) {
    throw new Error("Document swap steps did not reproduce the successor");
  }
  return transaction;
}
