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
  readonly block?: true;
  readonly unmatched?: true;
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
  readonly appendOnly?: true;
}

type MapPosition = (position: number, association: -1 | 1) => number;

const wordSegmenter = new Intl.Segmenter("und", { granularity: "word" });

/**
 * Plan content replay onto a fresh body from the same ProseMirror schema.
 * Seed content can be replaced only against a uniquely matched base block.
 * An unmatched edited block is placed beside the seed at its anchored gap.
 * A unique slot already showing the local inline edit can be consumed without
 * a match because coverage leaves all seed content untouched.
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
  collectSeedChanges(base, seed, 0, { local: localChanges, seed: seedChanges });
  const source: ReplaySource = {
    base,
    local,
    seed,
    localMap: changeMap(localChanges),
  };
  const seedMap = changeMap(seedChanges);
  let groups = groupChanges(localChanges, seedChanges);
  for (;;) {
    const plan = replayGroups(source, groups, seedMap);
    if (plan.failed === undefined) return { steps: plan.steps, unplaced: [] };

    const expanded = expandInsertion(base, groups, plan.failed);
    if (expanded === undefined) {
      const unplaced = localChanges.some(
        (change) => change.markup !== undefined,
      )
        ? [wholeBody]
        : localChanges.map(({ from, to, slice }) => ({ from, to, slice }));
      return { steps: [], unplaced };
    }
    groups = expanded;
  }
}

interface ReplaySource {
  readonly base: ProseMirrorNode;
  readonly local: ProseMirrorNode;
  readonly seed: ProseMirrorNode;
  readonly localMap: MapPosition;
}

interface ReplayPlan {
  readonly steps: Step[];
  readonly failed: ChangeGroup | undefined;
}

function replayGroups(
  source: ReplaySource,
  groups: readonly ChangeGroup[],
  seedMap: MapPosition,
): ReplayPlan {
  const { seed } = source;
  const steps: Step[] = [];
  let doc = seed;

  // Apply right to left so the seed coordinates stay valid.
  for (const group of groups.toReversed()) {
    if (group.local.length === 0 || insertionAlreadyPresent(group)) continue;

    const localRange = mapGroup(group, group.local, source.localMap);
    const seedRange = mapGroup(group, group.seed, seedMap);
    const markup = group.local.at(0)?.markup;
    if (
      !group.appendOnly &&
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

function expandInsertion(
  base: ProseMirrorNode,
  groups: readonly ChangeGroup[],
  failed: ChangeGroup,
): ChangeGroup[] | undefined {
  if (
    failed.from === 0 &&
    failed.to === base.content.size &&
    failed.appendOnly
  ) {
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

  // Retry insertion from the nearest encompassing block boundary.
  // Widening must never turn an incompatible edit into a seed replacement.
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
    appendOnly: true,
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

interface SeedDiff {
  readonly local: readonly Change[];
  readonly seed: Change[];
}

function collectSeedChanges(
  base: ProseMirrorNode,
  seed: ProseMirrorNode,
  start: number,
  edits: SeedDiff,
): void {
  if (base.inlineContent) {
    collectChanges(base, seed, start, edits.seed);
    return;
  }
  collectAnchoredChildren(
    { base, target: seed, start, changes: edits.seed },
    edits,
  );
}

type BlockSide = "local" | SeedDiff;

interface SiblingRun {
  readonly before: BlockUnit[];
  readonly after: BlockUnit[];
  readonly side: BlockSide;
}

function collectAnchoredChildren(
  collection: DiffCollection,
  side: BlockSide,
): void {
  const before = blockUnits(collection.base);
  const after = blockUnits(collection.target);
  const run: SiblingRun = { before, after, side };
  let left = 0;
  let right = 0;
  for (const anchor of orderedExactAnchors(before, after)) {
    const block = before[anchor.before];
    const from = collection.start + block.offset;
    if (
      side !== "local" &&
      touchesBlock(side.local, from, from + block.node.nodeSize)
    ) {
      // An anchor the replay itself can change would disappear on repeat.
      continue;
    }
    collectAnchoredGap(collection, run, {
      from: { from: left, to: anchor.before },
      to: { from: right, to: anchor.after },
    });
    if (side !== "local")
      collectSeedPair(collection, block, after[anchor.after], side);
    left = anchor.before + 1;
    right = anchor.after + 1;
  }
  collectAnchoredGap(collection, run, {
    from: { from: left, to: before.length },
    to: { from: right, to: after.length },
  });
}

function touchesBlock(
  changes: readonly Change[],
  from: number,
  to: number,
): boolean {
  let left = 0;
  let right = changes.length;
  while (left < right) {
    const center = Math.floor((left + right) / 2);
    if (changes[center].to <= from) left = center + 1;
    else right = center;
  }
  const change = changes.at(left);
  return change !== undefined && change.from < to;
}

interface BlockAnchor {
  readonly before: number;
  readonly after: number;
}

function orderedExactAnchors(
  before: BlockUnit[],
  after: BlockUnit[],
): BlockAnchor[] {
  const leftKeys = before.map(({ node }) => JSON.stringify(node.toJSON()));
  const rightKeys = after.map(({ node }) => JSON.stringify(node.toJSON()));
  const left = uniquePositions(leftKeys.map((key) => [key]));
  const right = uniquePositions(rightKeys.map((key) => [key]));
  const candidates = leftKeys.flatMap((key, index) => {
    const match = right.get(key);
    return left.get(key) === index &&
      match !== undefined &&
      match >= 0 &&
      before[index].node.eq(after[match].node)
      ? [{ before: index, after: match }]
      : [];
  });

  // Crossing equalities are moves, not evidence that those positions still
  // identify the same base blocks.
  const increasing: BlockAnchor[] = [];
  let greatest = -1;
  for (const candidate of candidates) {
    if (candidate.after > greatest) increasing.push(candidate);
    greatest = Math.max(candidate.after, greatest);
  }
  const ordered: BlockAnchor[] = [];
  let least = after.length;
  const increasingSet = new Set(increasing);
  for (const candidate of candidates.toReversed()) {
    if (candidate.after < least && increasingSet.has(candidate))
      ordered.push(candidate);
    least = Math.min(least, candidate.after);
  }
  return ordered.reverse();
}

function uniquePositions(
  keys: readonly (readonly string[])[],
): Map<string, number> {
  const positions = new Map<string, number>();
  for (const [index, values] of keys.entries()) {
    for (const value of values)
      positions.set(value, positions.has(value) ? -1 : index);
  }
  return positions;
}

function collectAnchoredGap(
  collection: DiffCollection,
  run: SiblingRun,
  indices: { readonly from: Range; readonly to: Range },
): void {
  const { before, after, side } = run;
  const removed = before.slice(indices.from.from, indices.from.to);
  const added = after.slice(indices.to.from, indices.to.to);
  if (removed.length === 0 && added.length === 0) return;

  if (removed.length === added.length) {
    if (side === "local") {
      for (const [index, block] of removed.entries()) {
        collectBlockPair(collection, block, added[index]);
      }
      return;
    }
    if (matchSeedRun(removed, added)) {
      for (const [index, block] of removed.entries()) {
        collectSeedPair(collection, block, added[index], side);
      }
      return;
    }
  }

  const left = blockRange(before, indices.from, collection.base.content.size);
  const right = blockRange(after, indices.to, collection.target.content.size);
  if (side !== "local") {
    // Keep an unmatched run together. Its suffix is the only place an
    // earlier additive restoration can be recognised.
    recordChange(collection, left, right, "unmatched");
    return;
  }

  // Exact duplicates can align local additions and deletions here. Their
  // position never grants permission to remove anything from the seed.
  visitDiff(removed, added, {
    equal: (before, after) => before.node.eq(after.node),
    changed: (before, after, removed, added) =>
      collectBlockChanges(collection, before, after, { removed, added }),
    matched: undefined,
    beforeEnd: left.to,
    afterEnd: right.to,
  });
}

function blockRange(units: BlockUnit[], indices: Range, size: number): Range {
  return {
    from: units.at(indices.from)?.offset ?? size,
    to: units.at(indices.to)?.offset ?? size,
  };
}

function matchSeedRun(before: BlockUnit[], after: BlockUnit[]): boolean {
  if (before.length === 1) {
    const original = before[0].node;
    const seeded = after[0].node;
    if (original.eq(seeded)) return true;
    if (!original.isTextblock || !seeded.isTextblock) {
      return !original.isLeaf && original.sameMarkup(seeded);
    }
    const originalWords = matchingWords(original);
    const seededWords = new Set(matchingWords(seeded));
    const common = originalWords.filter((word) => seededWords.has(word)).length;
    // A lone common word cannot anchor an otherwise rewritten paragraph.
    return (
      common > 0 &&
      common * 2 >= Math.max(originalWords.length, seededWords.size)
    );
  }

  // For a run of changed siblings, exact correspondence is the only stable
  // evidence. Fuzzy anchors could disappear once the first replay edits them.
  return (
    before.every(({ node }, index) => node.eq(after[index].node)) &&
    hasUniqueTextPairs(before, after)
  );
}

function hasUniqueTextPairs(before: BlockUnit[], after: BlockUnit[]): boolean {
  const left = before.map(({ node }) => matchingWords(node));
  const right = after.map(({ node }) => matchingWords(node));
  const leftPositions = uniquePositions(left);
  const rightPositions = uniquePositions(right);
  return before.every(({ node }, index) => {
    const target = after[index].node;
    if (
      node.isLeaf ||
      !(node.sameMarkup(target) || (node.isTextblock && target.isTextblock))
    ) {
      return false;
    }
    const common = left[index].filter((word) => rightPositions.has(word));
    return (
      common.length > 0 &&
      common.every(
        (word) =>
          leftPositions.get(word) === index &&
          rightPositions.get(word) === index,
      ) &&
      right[index].every(
        (word) => !leftPositions.has(word) || leftPositions.get(word) === index,
      )
    );
  });
}

function matchingWords(node: ProseMirrorNode): string[] {
  return [...new Set(node.textContent.match(/[\p{L}\p{N}]{3,}/gu))];
}

function collectSeedPair(
  collection: DiffCollection,
  before: BlockUnit,
  after: BlockUnit,
  edits: SeedDiff,
): void {
  if (before.node.isLeaf) return;
  recordMarkup(collection, before, after);
  collectSeedChanges(
    before.node,
    after.node,
    collection.start + before.offset + 1,
    edits,
  );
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
      changed: (left, right) => recordChange(collection, left, right, "inline"),
      matched: (left, right) => collectMarkChanges(collection, left, right),
      beforeEnd: base.content.size,
      afterEnd: target.content.size,
    });
    return;
  }

  collectAnchoredChildren(collection, "local");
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
        "block",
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
    recordChange(collection, before, after, "block");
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
    recordMarkup(collection, before, after);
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
    "block",
  );
}

function recordMarkup(
  collection: DiffCollection,
  before: BlockUnit,
  after: BlockUnit,
): void {
  if (before.node.sameMarkup(after.node)) return;
  // The opening token changes independently of inline content and position.
  const from = collection.start + before.offset;
  collection.changes.push({
    from,
    to: from + 1,
    slice: Slice.empty,
    markup: after.node,
  });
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
        "inline",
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
  kind: "inline" | "block" | "unmatched",
): void {
  const { base, target, start, changes } = collection;
  const content = target.content.cut(after.from, after.to);
  if (
    kind !== "unmatched" &&
    base.content.cut(before.from, before.to).eq(content)
  )
    return;
  changes.push({
    from: start + before.from,
    to: start + before.to,
    slice: new Slice(content, 0, 0),
    ...(kind === "block" ? { block: true } : {}),
    ...(kind === "unmatched" ? { unmatched: true } : {}),
  });
}

function changeMap(changes: readonly Change[]): MapPosition {
  const replacements: Change[] = [];
  const insertions: Change[] = [];
  for (const change of changes) {
    if (change.markup !== undefined) continue;
    if (change.from === change.to) insertions.push(change);
    else replacements.push(change);
  }

  // Keeping these maps separate preserves affinity at a shared boundary.
  const replaced = indexedStepMap(replacements);
  const inserted = indexedStepMap(insertions);
  return (position, association) =>
    replaced(position, association) +
    inserted(position, association) -
    position;
}

function indexedStepMap(changes: readonly Change[]): MapPosition {
  let offset = 0;
  const ranges = changes.map(({ from, to, slice }) => {
    const range = {
      from,
      offset,
      map: new StepMap([from, to - from, slice.size]),
    };
    offset += slice.size - (to - from);
    return range;
  });
  return (position, association) => {
    let left = 0;
    let right = ranges.length;
    while (left < right) {
      const center = Math.floor((left + right) / 2);
      if (ranges[center].from <= position) left = center + 1;
      else right = center;
    }
    if (left === 0) return position;
    const range = ranges[left - 1];
    return range.map.map(position, association) + range.offset;
  };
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
  if (group.appendOnly || group.seed.some((change) => change.unmatched)) {
    yield* unmatchedPlacements(source, group, localRange, seedRange);
    return;
  }

  yield new ReplaceStep(
    seedRange.from,
    seedRange.to,
    source.local.slice(localRange.from, localRange.to),
  );
}

function* unmatchedPlacements(
  source: ReplaySource,
  group: ChangeGroup,
  localRange: Range,
  seedRange: Range,
): Iterable<ReplaceStep> {
  const at = seedRange.to;
  const untouched = new ReplaceStep(at, at, Slice.empty);
  const seedBlocks = source.seed.slice(seedRange.from, seedRange.to).content;
  if (alreadyCoveredInline(source, group, seedBlocks)) {
    yield untouched;
    return;
  }

  const selected = editedBlocks(source, group);
  const localBlocks = source.local.slice(
    localRange.from,
    localRange.to,
  ).content;
  consumeExactSlots(
    source.base,
    { group, localBlocks, seedBlocks, localRange },
    selected,
  );
  if (coveredInRestructuredSlot(source.base, group, seedBlocks, selected)) {
    yield untouched;
    return;
  }

  const edited: ProseMirrorNode[] = [];
  localBlocks.forEach((node, offset) => {
    const block = retainEditedBlocks(node, localRange.from + offset, selected);
    if (block !== null) edited.push(block);
  });

  if (containsSelections(edited, selected)) {
    yield insertUncoveredBlocks(at, seedBlocks, edited);
  }
  const flattened = [...selected.entries()]
    .sort(([left], [right]) => left - right)
    .map(([, node]) => node);
  if (!Fragment.fromArray(flattened).eq(Fragment.fromArray(edited))) {
    yield insertUncoveredBlocks(at, seedBlocks, flattened);
  }
}

interface ExactSlotRun {
  readonly group: ChangeGroup;
  readonly localBlocks: Fragment;
  readonly seedBlocks: Fragment;
  readonly localRange: Range;
}

function consumeExactSlots(
  base: ProseMirrorNode,
  run: ExactSlotRun,
  selected: Map<number, ProseMirrorNode>,
): void {
  const { group, localBlocks, seedBlocks, localRange } = run;
  const baseBlocks = base.slice(group.from, group.to);
  if (
    baseBlocks.openStart !== 0 ||
    baseBlocks.openEnd !== 0 ||
    group.local.some((change) => change.block) ||
    baseBlocks.content.childCount !== localBlocks.childCount ||
    localBlocks.childCount !== seedBlocks.childCount
  )
    return;

  // An earlier in-place replay can consume the exact anchor it used.
  // Only an equal node at the same slot accounts for that change.
  localBlocks.forEach((node, offset, index) => {
    if (node.eq(seedBlocks.child(index)))
      selected.delete(localRange.from + offset);
  });
}

function insertUncoveredBlocks(
  at: number,
  seed: Fragment,
  blocks: readonly ProseMirrorNode[],
): ReplaceStep {
  const covered = coveredRestorationPrefix(seed, blocks);
  return new ReplaceStep(
    at,
    at,
    new Slice(Fragment.fromArray(blocks.slice(covered)), 0, 0),
  );
}

function containsSelections(
  edited: readonly ProseMirrorNode[],
  selected: ReadonlyMap<number, ProseMirrorNode>,
): boolean {
  const unseen = new Set(selected.values());
  for (const node of edited) {
    unseen.delete(node);
    node.descendants((child) => {
      unseen.delete(child);
    });
  }
  return unseen.size === 0;
}

function alreadyCoveredInline(
  source: ReplaySource,
  group: ChangeGroup,
  seedBlocks: Fragment,
): boolean {
  const base = source.base.nodeAt(group.from);
  const seed = seedBlocks.firstChild;
  if (
    !base?.isTextblock ||
    !seed?.isTextblock ||
    seedBlocks.childCount !== 1 ||
    base.nodeSize !== group.to - group.from ||
    group.local.some((change) => change.block)
  ) {
    return false;
  }

  const edits: Change[] = [];
  collectBlockPair(
    {
      base: source.base,
      target: source.seed,
      start: group.from,
      changes: edits,
    },
    { node: base, offset: 0 },
    { node: seed, offset: 0 },
  );
  return groupChanges(group.local, edits).every((change) => {
    if (change.local.length === 0 || insertionAlreadyPresent(change))
      return true;
    const local = change.local.at(0);
    const seeded = change.seed.at(0);
    return (
      local !== undefined &&
      seeded !== undefined &&
      change.local.length === 1 &&
      change.seed.length === 1 &&
      local.from === seeded.from &&
      local.to === seeded.to &&
      local.slice.eq(seeded.slice) &&
      (local.markup === undefined ||
        (seeded.markup !== undefined && local.markup.sameMarkup(seeded.markup)))
    );
  });
}

function coveredRestorationPrefix(
  seed: Fragment,
  edited: readonly ProseMirrorNode[],
): number {
  const limit = Math.min(seed.childCount, edited.length);
  if (limit === 0) return 0;

  // Prefix fallback lengths avoid a quadratic scan when many identical
  // blocks share an anchored restoration gap.
  const prefix = new Uint32Array(limit);
  let matched = 0;
  for (let index = 1; index < limit; index++) {
    matched = matchRestorationNode(edited[index], edited, prefix, matched);
    prefix[index] = matched;
  }
  matched = 0;
  for (let index = seed.childCount - limit; index < seed.childCount; index++) {
    matched = matchRestorationNode(seed.child(index), edited, prefix, matched);
  }
  return matched;
}

function matchRestorationNode(
  node: ProseMirrorNode,
  edited: readonly ProseMirrorNode[],
  prefix: Uint32Array,
  matched: number,
): number {
  while (matched > 0 && !node.eq(edited[matched])) {
    matched = prefix[matched - 1];
  }
  return node.eq(edited[matched]) ? matched + 1 : matched;
}

function editedBlocks(
  source: ReplaySource,
  group: ChangeGroup,
): Map<number, ProseMirrorNode> {
  const { base, local, localMap } = source;
  const selected = new Map<number, ProseMirrorNode>();
  for (const change of group.local) {
    if (change.block) {
      const start = localMap(change.from, -1);
      change.slice.content.forEach((node, offset) => {
        selected.set(start + offset, node);
      });
      continue;
    }
    const position = base.resolve(change.from);
    const start = localMap(
      change.markup === undefined && position.parent.isTextblock
        ? position.before()
        : change.from,
      1,
    );
    const node = local.nodeAt(start);
    if (node !== null) selected.set(start, node);
  }
  return selected;
}

function coveredInRestructuredSlot(
  base: ProseMirrorNode,
  group: ChangeGroup,
  seed: Fragment,
  edited: ReadonlyMap<number, ProseMirrorNode>,
): boolean {
  const removed = base.nodeAt(group.from);
  if (
    !removed ||
    removed.isTextblock ||
    removed.nodeSize !== group.to - group.from ||
    seed.childCount !== 1 ||
    edited.size !== 1 ||
    group.local.some((change) => change.block || change.markup !== undefined)
  )
    return false;
  const baseText = textblocksIn(Fragment.from(removed));
  const seedText = textblocksIn(seed);
  const [changed] = edited.values();
  return (
    baseText.length === 1 &&
    seedText.length === 1 &&
    changed.content.eq(seedText[0].content)
  );
}

function textblocksIn(content: Fragment): ProseMirrorNode[] {
  const nodes: ProseMirrorNode[] = [];
  content.descendants((node) => {
    if (node.isTextblock) nodes.push(node);
  });
  return nodes;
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
