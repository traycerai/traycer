// Positions follow ProseMirror Changeset's simplified diff, which expands
// mixed changes within a word to whole-word replacements where possible.
// Reconcile marks and attributes separately on the content the diff keeps.
import { ChangeSet, simplifyChanges, type Change } from "@tiptap/pm/changeset";
import {
  Mark,
  type Fragment,
  type Node as ProseMirrorNode,
} from "@tiptap/pm/model";
import {
  TextSelection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import {
  AddMarkStep,
  AddNodeMarkStep,
  RemoveMarkStep,
  RemoveNodeMarkStep,
  ReplaceStep,
  StepMap,
} from "@tiptap/pm/transform";

interface ChangeRange {
  readonly fromA: number;
  readonly toA: number;
  readonly fromB: number;
  readonly toB: number;
}

function changedBlocks(
  before: ProseMirrorNode,
  after: ProseMirrorNode,
): ChangeRange {
  let prefix = 0;
  let suffix = 0;
  let from = 0;
  let toA = before.content.size;
  let toB = after.content.size;
  const count = Math.min(before.childCount, after.childCount);
  while (prefix < count && before.child(prefix).eq(after.child(prefix))) {
    from += before.child(prefix).nodeSize;
    prefix += 1;
  }
  while (suffix + prefix < count) {
    const old = before.child(before.childCount - suffix - 1);
    const next = after.child(after.childCount - suffix - 1);
    if (!old.eq(next)) break;
    toA -= old.nodeSize;
    toB -= next.nodeSize;
    suffix += 1;
  }
  return { fromA: from, fromB: from, toA, toB };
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

function updateAttributes(
  transaction: Transaction,
  position: number,
  before: ProseMirrorNode,
  after: ProseMirrorNode,
): void {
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
}

function updateMarkup(
  transaction: Transaction,
  position: number,
  before: Fragment,
  after: Fragment,
): number | null {
  if (before.eq(after)) return null;
  if (before.size !== after.size) return position;

  let beforeIndex = 0;
  let afterIndex = 0;
  let old = before.child(beforeIndex);
  let next = after.child(afterIndex);
  let oldEnd = old.nodeSize;
  let newEnd = next.nodeSize;
  for (let offset = 0; offset < before.size;) {
    const from = position + offset;
    const end = Math.min(oldEnd, newEnd);
    if (old.type !== next.type) return from;
    if (!old.isText) {
      if (oldEnd !== newEnd) return from;
      updateAttributes(transaction, from, old, next);
      const mismatch = updateMarkup(
        transaction,
        from + 1,
        old.content,
        next.content,
      );
      if (mismatch !== null) return mismatch;
    }
    updateMarks(transaction, { from, to: position + end }, old, next.marks);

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
  return null;
}

function restoreProvenCaretMarks(
  state: EditorState,
  transaction: Transaction,
): void {
  const selection = state.selection;
  if (
    state.storedMarks === null ||
    !(selection instanceof TextSelection) ||
    !selection.empty ||
    !(transaction.selection instanceof TextSelection) ||
    !transaction.selection.empty
  )
    return;
  const before = transaction.mapping.mapResult(selection.head, -1);
  const after = transaction.mapping.mapResult(selection.head, 1);
  if (
    !before.deleted &&
    !after.deleted &&
    before.pos === after.pos &&
    transaction.selection.head === after.pos
  ) {
    transaction.setStoredMarks(
      transaction.selection.$head.parent.type.allowedMarks(state.storedMarks),
    );
  }
}

function applyChanges(
  state: EditorState,
  candidate: ProseMirrorNode,
  changes: readonly ChangeRange[],
): Transaction | number {
  const transaction = state.tr.setMeta("addToHistory", false);
  for (let index = changes.length - 1; index >= 0; index -= 1) {
    const { fromA, toA, fromB, toB } = changes[index];
    try {
      const step = new ReplaceStep(fromA, toA, candidate.slice(fromB, toB));
      if (transaction.maybeStep(step).failed !== null) return index;
    } catch (error) {
      if (error instanceof RangeError) return index;
      throw error;
    }
  }

  const mismatch =
    updateMarkup(transaction, 0, transaction.doc.content, candidate.content) ??
    transaction.doc.content.findDiffStart(candidate.content);
  if (mismatch === null) {
    restoreProvenCaretMarks(state, transaction);
    return transaction;
  }
  const index = changes.findIndex((change) => change.toB >= mismatch);
  return index < 0 ? changes.length - 1 : index;
}

function blockEdges(doc: ProseMirrorNode): number[] {
  const positions: number[] = [];
  doc.forEach((_node, offset) => positions.push(offset));
  positions.push(doc.content.size);
  return positions;
}

interface PairedEdge {
  readonly before: number;
  readonly after: number;
  readonly change: number;
}

function expandToBlocks(
  before: ProseMirrorNode,
  after: ProseMirrorNode,
  changes: readonly ChangeRange[],
  failed: number,
): ChangeRange[] | null {
  const oldEdges = blockEdges(before);
  const newEdges = new Set(blockEdges(after));
  let start: PairedEdge | undefined;
  let end: PairedEdge | undefined;

  // Search matching block boundaries in the unchanged gaps on both sides.
  // Absorb changes crossed by either boundary into the replacement.
  for (let i = failed; i >= 0 && start === undefined; i -= 1) {
    const { fromA, fromB } = changes[i];
    const lower = i === 0 ? 0 : changes[i - 1].toA;
    const delta = fromB - fromA;
    const edge = oldEdges.findLast(
      (pos) => pos >= lower && pos <= fromA && newEdges.has(pos + delta),
    );
    if (edge !== undefined)
      start = { before: edge, after: edge + delta, change: i };
  }
  for (let i = failed; i < changes.length && end === undefined; i += 1) {
    const { toA, toB } = changes[i];
    const upper = changes.at(i + 1)?.fromA ?? before.content.size;
    const delta = toB - toA;
    const edge = oldEdges.find(
      (pos) => pos >= toA && pos <= upper && newEdges.has(pos + delta),
    );
    if (edge !== undefined)
      end = { before: edge, after: edge + delta, change: i };
  }
  if (start === undefined || end === undefined) return null;
  const original = changes[failed];
  if (
    start.change === failed &&
    end.change === failed &&
    start.before === original.fromA &&
    end.before === original.toA
  ) {
    return null;
  }
  return [
    ...changes.slice(0, start.change),
    {
      fromA: start.before,
      toA: end.before,
      fromB: start.after,
      toB: end.after,
    },
    ...changes.slice(end.change + 1),
  ];
}

/** The changeset diff of the blocks that differ, before any widening. */
function diffDocuments(
  before: ProseMirrorNode,
  after: ProseMirrorNode,
): { readonly range: ChangeRange; readonly changes: readonly Change[] } {
  const range = changedBlocks(before, after);
  const map = new StepMap([
    range.fromA,
    range.toA - range.fromA,
    range.toB - range.fromB,
  ]);
  const diff = ChangeSet.create<null>(before).addSteps(after, [map], null);
  return { range, changes: diff.changes };
}

/**
 * Maps positions in `before` to `after` through the changeset diff as it
 * finds it, not widened to whole words, so a position next to a change keeps
 * its place instead of joining the change.
 */
export function documentChangeMap(
  before: ProseMirrorNode,
  after: ProseMirrorNode,
): StepMap {
  if (before.eq(after)) return StepMap.empty;
  return new StepMap(
    diffDocuments(before, after).changes.flatMap(
      ({ fromA, toA, fromB, toB }) => [fromA, toA - fromA, toB - fromB],
    ),
  );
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
  if (previous.eq(candidate)) return state.tr.setMeta("addToHistory", false);

  const diff = diffDocuments(previous, candidate);
  const range = diff.range;
  let changes: readonly ChangeRange[] = simplifyChanges(
    diff.changes,
    candidate,
  );
  for (;;) {
    const result = applyChanges(state, candidate, changes);
    if (typeof result !== "number" && result.doc.eq(candidate)) return result;
    if (typeof result !== "number" || result < 0) break;
    const widened = expandToBlocks(previous, candidate, changes, result);
    if (widened === null) break;
    changes = widened;
  }

  const fallback = applyChanges(state, candidate, [range]);
  if (typeof fallback === "number" || !fallback.doc.eq(candidate)) {
    throw new Error("Document swap steps did not reproduce the successor");
  }
  return fallback;
}
