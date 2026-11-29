import {
  Fragment,
  Mark,
  type Node as ProseMirrorNode,
  Slice,
} from "@tiptap/pm/model";
import {
  ReplaceAroundStep,
  ReplaceStep,
  type Step,
  StepMap,
} from "@tiptap/pm/transform";
import { diffArrays } from "diff";

export interface UnplacedBodyChange {
  readonly from: number;
  readonly to: number;
  readonly slice: Slice;
}

export interface BodyChangePlacement {
  readonly steps: readonly Step[];
  readonly unplaced: readonly UnplacedBodyChange[];
}

type Change = UnplacedBodyChange & {
  readonly markup?: ProseMirrorNode;
};

interface BlockUnit {
  readonly node: ProseMirrorNode;
  readonly offset: number;
}

type InlineUnit =
  | BlockUnit
  | { readonly offset: number; readonly text: string };

interface Range {
  readonly from: number;
  readonly to: number;
}

type VisitRun<Unit> = (
  before: Range,
  after: Range,
  removed: Unit[],
  added: Unit[],
) => void;

interface ChangeGroup {
  readonly from: number;
  to: number;
  readonly local: Change[];
  readonly seed: Change[];
  readonly ancestor?: boolean;
}

type MapPosition = (position: number, association: -1 | 1) => number;

const wordSegmenter = new Intl.Segmenter("und", { granularity: "word" });

/**
 * Plan content replay onto a fresh body from the same ProseMirror schema.
 * Apply steps in order. Unplaced changes use coordinates in the covered base.
 */
export function placeUncoveredBodyChanges(
  base: ProseMirrorNode,
  local: ProseMirrorNode,
  seed: ProseMirrorNode,
): BodyChangePlacement {
  if (base.eq(local) || seed.eq(local)) {
    return { steps: [], unplaced: [] };
  }

  const wholeBody = {
    from: 0,
    to: base.content.size,
    slice: new Slice(local.content, 0, 0),
  };
  if (base.type !== local.type || base.type !== seed.type) {
    return { steps: [], unplaced: [wholeBody] };
  }

  const localChanges: Change[] = [];
  const seedChanges: Change[] = [];
  collectChanges(base, local, 0, localChanges);
  collectChanges(base, seed, 0, seedChanges);
  const localMap = changeMap(localChanges);
  const seedMap = changeMap(seedChanges);

  const source: ReplaySource = { base, local, localMap };
  let groups = groupChanges(localChanges, seedChanges);
  for (;;) {
    const plan = replayGroups(source, seed, groups, seedMap);
    if (plan.failed === undefined) return { steps: plan.steps, unplaced: [] };
    const expanded = expandGroup(base, groups, plan.failed);
    if (expanded === undefined) {
      return { steps: [], unplaced: [wholeBody] };
    }
    groups = expanded;
  }
}

interface ReplaySource {
  readonly base: ProseMirrorNode;
  readonly local: ProseMirrorNode;
  readonly localMap: MapPosition;
}

interface ReplayPlan {
  readonly steps: Step[];
  readonly failed: ChangeGroup | undefined;
}

function replayGroups(
  source: ReplaySource,
  seed: ProseMirrorNode,
  groups: readonly ChangeGroup[],
  seedMap: MapPosition,
): ReplayPlan {
  const steps: Step[] = [];
  let doc = seed;

  // Apply right to left so the seed coordinates stay valid.
  for (const group of groups.toReversed()) {
    if (group.local.length === 0 || insertionAlreadyPresent(group)) continue;

    const localRange = mapGroup(group, group.local, source.localMap);
    const seedRange = mapGroup(group, group.seed, seedMap);
    const markup = group.local.at(0)?.markup;
    if (
      !group.ancestor &&
      markup !== undefined &&
      group.to === group.from + 1
    ) {
      const result = replayTextblockMarkup(
        source.base,
        doc,
        group,
        seedRange.from,
      );
      if (result === null) return { steps, failed: group };
      if (result !== undefined) {
        steps.push(result.step);
        doc = result.doc;
      }
      continue;
    }

    let applied = false;
    for (const step of replacementSteps(source, group, localRange, seedRange)) {
      if (step.slice.eq(seed.slice(step.from, step.to))) {
        applied = true;
        break;
      }
      const result = step.apply(doc);
      if (result.doc === null) continue;
      steps.push(step);
      doc = result.doc;
      applied = true;
      break;
    }
    if (!applied) return { steps, failed: group };
  }
  return { steps, failed: undefined };
}

function insertionAlreadyPresent(group: ChangeGroup): boolean {
  if (group.from !== group.to) return false;
  const inserted = group.local.at(0)?.slice.content;
  const seeded = group.seed.at(0)?.slice.content;
  if (inserted === undefined || seeded === undefined) return false;

  // Only consume the entire local insertion at the same base gap. In
  // inline content, avoid matching a word inside an unrelated longer word.
  const offsets = inlineUnits(seeded).map(({ offset }) => offset);
  const boundaries = new Set(offsets);
  boundaries.add(seeded.size);
  return offsets.some((from) => {
    const to = from + inserted.size;
    return boundaries.has(to) && seeded.cut(from, to).eq(inserted);
  });
}

interface MarkupReplay {
  readonly step: Step;
  readonly doc: ProseMirrorNode;
}

function replayTextblockMarkup(
  base: ProseMirrorNode,
  doc: ProseMirrorNode,
  group: ChangeGroup,
  position: number,
): MarkupReplay | null | undefined {
  const original = base.nodeAt(group.from);
  const current = doc.nodeAt(position);
  const local = group.local.at(0)?.markup;
  if (!original?.isTextblock || !current?.isTextblock || local === undefined)
    return null;

  const markup = mergeTextblockMarkup(original, local, current);
  if (current.sameMarkup(markup)) return undefined;
  if (!markup.type.validContent(current.content)) return null;

  // Replace the wrapper around the merged inline content without re-inserting it.
  const end = position + current.nodeSize;
  const step = new ReplaceAroundStep(
    position,
    end,
    position + 1,
    end - 1,
    new Slice(Fragment.from(markup), 0, 0),
    1,
    true,
  );
  const result = step.apply(doc);
  return result.doc === null ? null : { step, doc: result.doc };
}

function mergeTextblockMarkup(
  base: ProseMirrorNode,
  local: ProseMirrorNode,
  seed: ProseMirrorNode,
): ProseMirrorNode {
  if (base.type !== local.type || local.type !== seed.type) {
    return local.type.create(local.attrs, null, local.marks);
  }

  const attrs: Record<string, unknown> = { ...seed.attrs };
  const localAttrs: Readonly<Record<string, unknown>> = local.attrs;
  for (const [key, value] of Object.entries(localAttrs)) {
    if (
      !base.hasMarkup(base.type, { ...base.attrs, [key]: value }, base.marks)
    ) {
      attrs[key] = value;
    }
  }
  const marks = Mark.sameSet(base.marks, local.marks)
    ? seed.marks
    : local.marks;
  return local.type.create(attrs, null, marks);
}

function expandGroup(
  base: ProseMirrorNode,
  groups: readonly ChangeGroup[],
  failed: ChangeGroup,
): ChangeGroup[] | undefined {
  if (failed.from === 0 && failed.to === base.content.size && failed.ancestor) {
    return undefined;
  }

  const start = base.resolve(failed.from);
  let ancestor: Range = { from: 0, to: base.content.size };
  for (let depth = start.depth; depth > 0; depth--) {
    const from = start.before(depth);
    const to = start.after(depth);
    if (
      from <= failed.from &&
      to >= failed.to &&
      (from < failed.from || to > failed.to)
    ) {
      ancestor = { from, to };
      break;
    }
  }

  // Take the smallest enclosing replacement that can carry the later save.
  // Replay from seed so previously accepted disjoint steps are retained.
  const covered = groups.filter(
    (group) =>
      group === failed ||
      (ancestor.from === 0 && ancestor.to === base.content.size) ||
      (group.from < ancestor.to && group.to > ancestor.from),
  );
  const first = covered[0];
  const last = covered[covered.length - 1];
  const replacement: ChangeGroup = {
    from: Math.min(ancestor.from, first.from),
    to: Math.max(ancestor.to, last.to),
    local: covered.flatMap((group) => group.local),
    seed: covered.flatMap((group) => group.seed),
    ancestor: true,
  };
  const coveredGroups = new Set(covered);
  return groups.flatMap((group) => {
    if (group === first) return [replacement];
    return coveredGroups.has(group) ? [] : [group];
  });
}

interface DiffCollection {
  readonly base: ProseMirrorNode;
  readonly target: ProseMirrorNode;
  readonly start: number;
  readonly changes: Change[];
}

function collectChanges(
  base: ProseMirrorNode,
  target: ProseMirrorNode,
  start: number,
  changes: Change[],
): void {
  if (base.eq(target)) return;
  const collection: DiffCollection = { base, target, start, changes };

  if (base.inlineContent) {
    visitDiff(inlineUnits(base.content), inlineUnits(target.content), {
      equal: sameInlineUnit,
      changed: (left, right) => recordChange(collection, left, right),
      matched: (left, right) => collectMarkChanges(collection, left, right),
      beforeEnd: base.content.size,
      afterEnd: target.content.size,
    });
    return;
  }

  visitDiff(blockUnits(base), blockUnits(target), {
    equal: (left, right) => left.node.eq(right.node),
    changed: (left, right, removed, added) =>
      collectBlockChanges(collection, left, right, { removed, added }),
    matched: undefined,
    beforeEnd: base.content.size,
    afterEnd: target.content.size,
  });
}

function collectBlockChanges(
  collection: DiffCollection,
  left: Range,
  right: Range,
  blocks: { readonly removed: BlockUnit[]; readonly added: BlockUnit[] },
): void {
  const { removed, added } = blocks;
  if (added.length === 0) {
    // Keep adjacent deletions distinct so replay can restore an edited block
    // without undoing the deletion of any of its siblings.
    for (const unit of removed) {
      recordChange(
        collection,
        { from: unit.offset, to: unit.offset + unit.node.nodeSize },
        right,
      );
    }
    return;
  }

  const recordGap = (
    before: Range,
    after: Range,
    oldUnits: BlockUnit[],
    newUnits: BlockUnit[],
  ): void => {
    if (oldUnits.length === newUnits.length) {
      for (const [index, unit] of oldUnits.entries()) {
        const next = newUnits[index];
        collectBlockPair(collection, unit, next);
      }
      return;
    }
    recordChange(collection, before, after);
  };

  if (removed.length <= 1 && added.length <= 1) {
    return recordGap(left, right, removed, added);
  }

  // Exact siblings have already anchored this gap. Look for edited siblings
  // before pairing by position, which would otherwise shift on insert/delete.
  visitDiff(removed, added, {
    equal: (before, after) => resembles(before.node, after.node),
    changed: (before, after, oldUnits, newUnits) => {
      if (newUnits.length === 0) {
        collectBlockChanges(collection, before, after, {
          removed: oldUnits,
          added: newUnits,
        });
        return;
      }
      recordGap(before, after, oldUnits, newUnits);
    },
    matched: recordGap,
    beforeEnd: left.to,
    afterEnd: right.to,
  });
}

function collectBlockPair(
  collection: DiffCollection,
  before: BlockUnit,
  after: BlockUnit,
): void {
  const sameMarkup = before.node.sameMarkup(after.node);
  const textblocks = before.node.isTextblock && after.node.isTextblock;
  if ((!before.node.isLeaf && sameMarkup) || textblocks) {
    if (!sameMarkup) {
      // The opening token changes independently of the inline content.
      const from = collection.start + before.offset;
      collection.changes.push({
        from,
        to: from + 1,
        slice: Slice.empty,
        markup: after.node,
      });
    }
    return collectChanges(
      before.node,
      after.node,
      collection.start + before.offset + 1,
      collection.changes,
    );
  }
  recordChange(
    collection,
    { from: before.offset, to: before.offset + before.node.nodeSize },
    { from: after.offset, to: after.offset + after.node.nodeSize },
  );
}

function resembles(before: ProseMirrorNode, after: ProseMirrorNode): boolean {
  if (
    before.isLeaf ||
    (!before.sameMarkup(after) && !(before.isTextblock && after.isTextblock))
  ) {
    return false;
  }
  const left = before.textContent;
  const right = after.textContent;
  if (left.length === 0 || right.length === 0) return false;
  if (left.includes(right) || right.includes(left)) return true;

  const words = new Set(left.match(/[\p{L}\p{N}]+/gu));
  return (right.match(/[\p{L}\p{N}]+/gu) ?? []).some(
    (word) => word.length >= 4 && words.has(word),
  );
}

function sameInlineUnit(left: InlineUnit, right: InlineUnit): boolean {
  if ("text" in left) return "text" in right && left.text === right.text;
  return "node" in right && left.node.eq(right.node);
}

function blockUnits(node: ProseMirrorNode): BlockUnit[] {
  const result: BlockUnit[] = [];
  node.forEach((child, offset) => {
    result.push({ node: child, offset });
  });
  return result;
}

function inlineUnits(content: Fragment): InlineUnit[] {
  const result: InlineUnit[] = [];
  let text = "";
  let start = 0;
  const flush = () => {
    // A replaced word is one edit even if its spelling shares letters with
    // the base. Keep mark boundaries out of lexical alignment.
    for (const { segment, index } of wordSegmenter.segment(text)) {
      result.push({ text: segment, offset: start + index });
    }
    text = "";
  };
  content.forEach((child, offset) => {
    if (child.text !== undefined) {
      if (text.length === 0) start = offset;
      text += child.text;
    } else {
      flush();
      result.push({ node: child, offset });
    }
  });
  flush();
  return result;
}

function collectMarkChanges(
  collection: DiffCollection,
  left: Range,
  right: Range,
): void {
  const { base, target } = collection;
  const before = base.content.cut(left.from, left.to);
  const after = target.content.cut(right.from, right.to);
  if (before.eq(after)) return;

  let leftIndex = 0;
  let rightIndex = 0;
  let leftEnd = before.child(0).nodeSize;
  let rightEnd = after.child(0).nodeSize;
  for (let offset = 0; offset < before.size;) {
    const end = Math.min(leftEnd, rightEnd);
    if (
      !Mark.sameSet(
        before.child(leftIndex).marks,
        after.child(rightIndex).marks,
      )
    ) {
      recordChange(
        collection,
        { from: left.from + offset, to: left.from + end },
        { from: right.from + offset, to: right.from + end },
      );
    }
    if (end === before.size) break;
    if (end === leftEnd) leftEnd += before.child(++leftIndex).nodeSize;
    if (end === rightEnd) rightEnd += after.child(++rightIndex).nodeSize;
    offset = end;
  }
}

interface DiffOptions<Unit> {
  readonly equal: (before: Unit, after: Unit) => boolean;
  readonly changed: VisitRun<Unit>;
  readonly matched: VisitRun<Unit> | undefined;
  readonly beforeEnd: number;
  readonly afterEnd: number;
}

function visitDiff<Unit extends { readonly offset: number }>(
  before: Unit[],
  after: Unit[],
  options: DiffOptions<Unit>,
): void {
  const { equal, changed, matched, beforeEnd, afterEnd } = options;
  const diff = diffArrays(before, after, { comparator: equal });

  let left = 0;
  let right = 0;
  let gapLeft = 0;
  let gapRight = 0;
  function visit(run: VisitRun<Unit>): void {
    run(
      {
        from: before[gapLeft]?.offset ?? beforeEnd,
        to: before[left]?.offset ?? beforeEnd,
      },
      {
        from: after[gapRight]?.offset ?? afterEnd,
        to: after[right]?.offset ?? afterEnd,
      },
      before.slice(gapLeft, left),
      after.slice(gapRight, right),
    );
  }

  for (const part of diff) {
    if (part.removed) {
      left += part.count;
    } else if (part.added) {
      right += part.count;
    } else {
      if (left !== gapLeft || right !== gapRight) visit(changed);
      gapLeft = left;
      gapRight = right;
      left += part.count;
      right += part.count;
      if (matched !== undefined) visit(matched);
      gapLeft = left;
      gapRight = right;
    }
  }
  if (left !== gapLeft || right !== gapRight) visit(changed);
}

function recordChange(
  collection: DiffCollection,
  before: Range,
  after: Range,
): void {
  const { base, target, start, changes } = collection;
  const content = target.content.cut(after.from, after.to);
  if (base.content.cut(before.from, before.to).eq(content)) return;
  changes.push({
    from: start + before.from,
    to: start + before.to,
    slice: new Slice(content, 0, 0),
  });
}

function changeMap(changes: readonly Change[]): MapPosition {
  const replacements: number[] = [];
  const insertions: number[] = [];
  for (const { from, to, slice, markup } of changes) {
    if (markup !== undefined) continue;
    const ranges = from === to ? insertions : replacements;
    ranges.push(from, to - from, slice.size);
  }
  const replaced = new StepMap(replacements);
  const inserted = new StepMap(insertions);
  // StepMap stops at the first range touching a position. Map insertions
  // separately so an insertion at the end of a replacement keeps its bias.
  return (position, association) =>
    replaced.map(position, association) +
    inserted.map(position, association) -
    position;
}

function groupChanges(
  local: readonly Change[],
  seed: readonly Change[],
): ChangeGroup[] {
  const combined = [
    ...local.map((change) => ({ change, side: "local" as const })),
    ...seed.map((change) => ({ change, side: "seed" as const })),
  ].sort(
    (left, right) =>
      left.change.from - right.change.from || left.change.to - right.change.to,
  );

  const groups: ChangeGroup[] = [];
  for (const { change, side } of combined) {
    const last = groups.at(-1);
    // Insertions at the boundaries of a replacement survive on either side;
    // competing insertions into the same gap belong to one group.
    if (
      last !== undefined &&
      (change.from < last.to ||
        (last.from === last.to &&
          change.from === last.from &&
          change.to === change.from))
    ) {
      last.to = Math.max(last.to, change.to);
      last[side].push(change);
    } else {
      const group: ChangeGroup = {
        from: change.from,
        to: change.to,
        local: [],
        seed: [],
      };
      group[side].push(change);
      groups.push(group);
    }
  }
  return groups;
}

function mapGroup(
  group: Range,
  changes: readonly Change[],
  map: MapPosition,
): Range {
  const first = changes.at(0);
  const last = changes.at(-1);
  const insertionAtStart =
    first?.from === group.from && first.to === group.from;
  const insertionAtEnd = last?.from === group.to && last.to === group.to;
  const from = map(group.from, insertionAtStart ? -1 : 1);
  return {
    from,
    to:
      group.from === group.to && !insertionAtEnd
        ? from
        : map(group.to, insertionAtEnd ? 1 : -1),
  };
}

function* replacementSteps(
  source: ReplaySource,
  group: ChangeGroup,
  localRange: Range,
  seedRange: Range,
): Iterable<ReplaceStep> {
  const { base, local, localMap } = source;
  const [deletion] = group.seed;
  if (
    !group.ancestor &&
    group.seed.length === 1 &&
    deletion.from === group.from &&
    deletion.to === group.to
  ) {
    const removed = base.nodeAt(group.from);
    if (
      removed &&
      !removed.isTextblock &&
      removed.nodeSize === group.to - group.from &&
      deletion.slice.content.firstChild?.type !== removed.type
    ) {
      const edited = editedTextblocks(base, local, group, localMap);
      if (edited !== undefined) {
        if (replacementContainsEdits(deletion.slice.content, edited)) {
          yield new ReplaceStep(seedRange.from, seedRange.to, deletion.slice);
          return;
        }
        // Recover the edited descendants at the removed wrapper's location.
        // A different node inserted there by the seed keeps its content.
        const at = seedRange.to;
        const restored = restoreWrapper(local, localRange.from, edited);
        if (restored !== null) {
          const slice = new Slice(Fragment.from(restored), 0, 0);
          yield new ReplaceStep(at, at, slice);
        }
        const slice = new Slice(Fragment.fromArray([...edited.values()]), 0, 0);
        yield new ReplaceStep(at, at, slice);
      }
    }
  }
  yield new ReplaceStep(
    seedRange.from,
    seedRange.to,
    local.slice(localRange.from, localRange.to),
  );
}

function replacementContainsEdits(
  replacement: Fragment,
  edited: ReadonlyMap<number, ProseMirrorNode>,
): boolean {
  const textblocks: ProseMirrorNode[] = [];
  replacement.descendants((node) => {
    if (node.isTextblock) textblocks.push(node);
  });
  return (
    textblocks.length === edited.size &&
    [...edited.values()].every((node, index) =>
      node.content.eq(textblocks[index].content),
    )
  );
}

function editedTextblocks(
  base: ProseMirrorNode,
  local: ProseMirrorNode,
  group: ChangeGroup,
  localMap: MapPosition,
): Map<number, ProseMirrorNode> | undefined {
  const edited = new Map<number, ProseMirrorNode>();
  for (const change of group.local) {
    const position = base.resolve(change.from);
    if (!position.parent.isTextblock || change.to > position.end())
      return undefined;
    const start = localMap(position.before(), 1);
    const block = local.nodeAt(start);
    if (block === null) return undefined;
    edited.set(start, block);
  }
  return edited;
}

function retainEditedBlocks(
  node: ProseMirrorNode,
  position: number,
  edited: ReadonlyMap<number, ProseMirrorNode>,
): ProseMirrorNode | null {
  const block = edited.get(position);
  if (block !== undefined) return block;
  if (node.isLeaf || node.isTextblock) return null;

  const children: ProseMirrorNode[] = [];
  node.forEach((child, offset) => {
    const retained = retainEditedBlocks(child, position + offset + 1, edited);
    if (retained !== null) children.push(retained);
  });
  if (children.length === 0) return null;
  return node.type.createAndFill(node.attrs, children, node.marks);
}

function restoreWrapper(
  local: ProseMirrorNode,
  position: number,
  edited: ReadonlyMap<number, ProseMirrorNode>,
): ProseMirrorNode | null {
  const wrapper = local.nodeAt(position);
  if (wrapper === null) return null;
  const restored = retainEditedBlocks(wrapper, position, edited);
  if (restored === null) return null;

  const blocks = new Set(edited.values());
  restored.descendants((child) => {
    blocks.delete(child);
  });
  return blocks.size === 0 ? restored : null;
}
