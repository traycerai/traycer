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

interface BlockPair {
  readonly before: number;
  readonly after: number;
}

interface KeyedBlock {
  readonly node: ProseMirrorNode;
  readonly key: string;
}

function keyedBlock(node: ProseMirrorNode): KeyedBlock {
  return {
    node,
    key: JSON.stringify(node.toJSON(), (_key, value: unknown) =>
      isRecord(value)
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((name) => [name, value[name]]),
          )
        : value,
    ),
  };
}

function blockIndexes(blocks: readonly KeyedBlock[]): Map<string, number[]> {
  const indexes = new Map<string, number[]>();
  for (const [index, { key }] of blocks.entries()) {
    const matching = indexes.get(key);
    if (matching === undefined) indexes.set(key, [index]);
    else matching.push(index);
  }
  return indexes;
}

function orderedPairs(
  before: readonly KeyedBlock[],
  after: readonly KeyedBlock[],
  uniqueOnly: boolean,
): BlockPair[] {
  const afterIndexes = blockIndexes(after);
  const candidates: BlockPair[] = [];
  for (const [key, oldIndexes] of blockIndexes(before)) {
    const newIndexes = afterIndexes.get(key);
    if (
      newIndexes === undefined ||
      oldIndexes.length !== newIndexes.length ||
      (uniqueOnly && oldIndexes.length !== 1)
    ) {
      continue;
    }
    for (const [ordinal, beforeIndex] of oldIndexes.entries()) {
      const afterIndex = newIndexes[ordinal];
      if (before[beforeIndex].node.eq(after[afterIndex].node)) {
        candidates.push({ before: beforeIndex, after: afterIndex });
      }
    }
  }
  candidates.sort((a, b) => a.before - b.before);

  // A moved pair can cross several other pairs. None of those pairs proves
  // the boundary of an unchanged run.
  const increasing = new Set<BlockPair>();
  let largest = -1;
  for (const pair of candidates) {
    if (pair.after > largest) increasing.add(pair);
    largest = Math.max(largest, pair.after);
  }
  const anchors: BlockPair[] = [];
  const crossedKeys = new Set<string>();
  let smallest = after.length;
  for (const pair of candidates.reverse()) {
    if (pair.after < smallest && increasing.has(pair)) anchors.push(pair);
    else crossedKeys.add(before[pair.before].key);
    smallest = Math.min(smallest, pair.after);
  }
  // A crossing among repeated blocks defeats their rank-based pairing.
  return anchors.filter((pair) => !crossedKeys.has(before[pair.before].key));
}

function alignedBlocks(
  previous: ProseMirrorNode,
  candidate: ProseMirrorNode,
): BlockPair[] {
  const before = previous.children.map(keyedBlock);
  const after = candidate.children.map(keyedBlock);
  const unique = orderedPairs(before, after, true);
  const anchors: BlockPair[] = [];
  let right = { before: before.length, after: after.length };
  for (const left of [...unique, { before: -1, after: -1 }]) {
    const beforeStart = left.before + 1;
    const afterStart = left.after + 1;
    if (beforeStart < right.before && afterStart < right.after) {
      // Balance occurrences within the proved gap. If its multiplicity
      // changes, the projection can't tell which copy survived.
      const gap = orderedPairs(
        before.slice(beforeStart, right.before),
        after.slice(afterStart, right.after),
        false,
      );
      for (const pair of gap) {
        anchors.push({
          before: beforeStart + pair.before,
          after: afterStart + pair.after,
        });
      }
    }
    if (left.before >= 0) anchors.push(left);
    right = left;
  }
  return anchors;
}

function inlineEnd(block: ProseMirrorNode, position: number): number {
  const { node, offset } = block.childAfter(position);
  return node !== null && !node.isText && offset < position
    ? offset + node.nodeSize
    : position;
}

function withoutInlineMarks(block: ProseMirrorNode): Fragment {
  return Fragment.fromArray(
    block.children.map((child) => child.mark(Mark.none)),
  );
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
    if (!Mark.sameSet(old.marks, next.marks)) {
      const removed = old.marks.filter((mark) => !mark.isInSet(next.marks));
      const added = next.marks.filter((mark) => !mark.isInSet(old.marks));
      const retained = old.marks.filter((mark) => mark.isInSet(next.marks));
      const rebuilt = added.reduce<readonly Mark[]>(
        (marks, mark) => mark.addToSet(marks),
        retained,
      );
      // Multiple marks of the same type can also change order.
      const sameOrder = Mark.sameSet(rebuilt, next.marks);
      const from = position + offset;
      const to = position + end;
      for (const mark of sameOrder ? removed : old.marks) {
        transaction.step(
          old.isText
            ? new RemoveMarkStep(from, to, mark)
            : new RemoveNodeMarkStep(from, mark),
        );
      }
      for (const mark of sameOrder ? added : next.marks) {
        transaction.step(
          old.isText
            ? new AddMarkStep(from, to, mark)
            : new AddNodeMarkStep(from, mark),
        );
      }
    }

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

function replaceTextblockContent(
  transaction: Transaction,
  contentStart: number,
  before: ProseMirrorNode,
  after: ProseMirrorNode,
): void {
  const beforeShape = withoutInlineMarks(before);
  const afterShape = withoutInlineMarks(after);
  const diffStart = beforeShape.findDiffStart(afterShape);
  if (diffStart === null) {
    updateInlineMarks(transaction, contentStart, before.content, after.content);
    return;
  }
  const diffEnd = beforeShape.findDiffEnd(afterShape);
  if (diffEnd === null) throw new Error("Missing textblock diff end");

  // Treat inline nodes as units even when their schema allows children.
  const { node, offset } = before.childAfter(diffStart);
  const start = node !== null && !node.isText ? offset : diffStart;
  const oldSuffix = inlineEnd(before, diffEnd.a);
  const newSuffix = inlineEnd(after, diffEnd.b);

  // The independently matched suffix can overlap the prefix on repeated
  // text. Shorten the suffix so the prefix stays and the middle is disjoint.
  const overlap = Math.max(0, start - Math.min(oldSuffix, newSuffix));
  const oldEnd = oldSuffix + overlap;
  const newEnd = newSuffix + overlap;
  transaction.step(
    new ReplaceStep(
      contentStart + start,
      contentStart + oldEnd,
      new Slice(after.content.cut(start, newEnd), 0, 0),
    ),
  );
  updateInlineMarks(
    transaction,
    contentStart,
    before.content.cut(0, start),
    after.content.cut(0, start),
  );
  updateInlineMarks(
    transaction,
    contentStart + newEnd,
    before.content.cut(oldEnd),
    after.content.cut(newEnd),
  );
}

function updateNodeAttributes(
  transaction: Transaction,
  position: number,
  before: ProseMirrorNode,
  after: ProseMirrorNode,
): boolean {
  if (before.isText) return false;
  if (before.sameMarkup(after)) return true;
  if (
    before.type !== after.type ||
    !before.type.create(after.attrs, null, before.marks).sameMarkup(after)
  ) {
    return false;
  }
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
  return true;
}

function replaceContent(
  transaction: Transaction,
  previous: ProseMirrorNode,
  candidate: ProseMirrorNode,
  contentStart: number,
): void {
  if (previous.isTextblock) {
    replaceTextblockContent(transaction, contentStart, previous, candidate);
    return;
  }

  const offsets: number[] = [];
  previous.forEach((_block, offset) => offsets.push(contentStart + offset));
  offsets.push(contentStart + previous.content.size);

  // Apply from right to left so each step can use the drained document's
  // offsets. The parent edges bound the first and last gaps.
  let right = { before: previous.childCount, after: candidate.childCount };
  const anchors = alignedBlocks(previous, candidate);
  for (const left of [...anchors, { before: -1, after: -1 }]) {
    const before = previous.children.slice(left.before + 1, right.before);
    const after = candidate.children.slice(left.after + 1, right.after);
    if (
      before.length !== after.length ||
      !before.every((block, index) => block.eq(after[index]))
    ) {
      const from = offsets[left.before + 1];
      const to = offsets[right.before];
      if (
        before.length === 1 &&
        after.length === 1 &&
        updateNodeAttributes(transaction, from, before[0], after[0])
      ) {
        if (!before[0].isLeaf) {
          replaceContent(transaction, before[0], after[0], from + 1);
        }
      } else {
        transaction.step(
          new ReplaceStep(from, to, new Slice(Fragment.fromArray(after), 0, 0)),
        );
      }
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
