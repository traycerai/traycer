import {
  Fragment,
  type Node as ProseMirrorNode,
  Slice,
} from "@tiptap/pm/model";
import { ReplaceStep, type Step } from "@tiptap/pm/transform";

export interface UnplacedBodyChange {
  readonly from: number;
  readonly to: number;
  readonly slice: Slice;
}

export interface BodyChangePlacement {
  readonly steps: readonly Step[];
  readonly unplaced: readonly UnplacedBodyChange[];
}

type Block = ProseMirrorNode;

interface BodyRun {
  readonly base: readonly Block[];
  readonly local: readonly Block[];
  readonly seed: readonly Block[];
}

interface Slot {
  readonly base: number;
  readonly local: number;
  readonly seed: number;
}

interface Splice {
  readonly from: number;
  readonly to: number;
  readonly blocks: readonly Block[];
}

interface PlacementPlan {
  readonly splices: readonly Splice[];
  readonly content: Fragment;
}

type BlockKey = (block: Block) => string;

/**
 * Replay whole blocks from a covered body onto a fresh body of the same schema.
 * Keep both writers' words when they changed the same block or its slot cannot
 * be identified. Preserve seeded blocks except to replace or delete a proven
 * unchanged counterpart. Keep the local structure where the schema allows it,
 * lifting or simplifying it when needed to keep the local text. If an exact
 * copy was inserted beside its twin just before restart, both copies can look
 * like one already-placed block. The same words are still present.
 */
export function placeUncoveredBodyChanges(
  base: Block,
  local: Block,
  seed: Block,
): BodyChangePlacement {
  if (base.eq(local) || local.eq(seed)) return { steps: [], unplaced: [] };
  const unplaced = [
    { from: 0, to: base.content.size, slice: new Slice(local.content, 0, 0) },
  ];
  if (base.type !== local.type || base.type !== seed.type)
    return { steps: [], unplaced };

  const keys = new WeakMap<Block, string>();
  const key: BlockKey = (block) => {
    const found = keys.get(block);
    if (found !== undefined) return found;
    const encoded = JSON.stringify(block.toJSON());
    keys.set(block, encoded);
    return encoded;
  };
  const run = childrenOf(base, local, seed);
  const proposed = planSplices(run, key);
  let plan = validateSplices(seed, run.seed, proposed);
  if (plan === null) {
    const simpler = plainParagraphSplices(run, seed, key);
    if (simpler !== null) plan = validateSplices(seed, run.seed, simpler);
  }
  if (plan === null) return { steps: [], unplaced };

  const offsets: number[] = [0];
  for (const block of run.seed)
    offsets.push(offsets[offsets.length - 1] + block.nodeSize);
  const steps = plan.splices
    .toReversed()
    .map(
      ({ from, to, blocks }) =>
        new ReplaceStep(
          offsets[from],
          offsets[to],
          new Slice(Fragment.fromArray(blocks), 0, 0),
        ),
    );
  return { steps, unplaced: [] };
}

function childrenOf(base: Block, local: Block, seed: Block): BodyRun {
  const children = (parent: Block): Block[] => {
    const blocks: Block[] = [];
    parent.forEach((block) => {
      blocks.push(block);
    });
    return blocks;
  };
  return { base: children(base), local: children(local), seed: children(seed) };
}

function planSplices(run: BodyRun, key: BlockKey): Splice[] {
  return visitGaps(run, key, (gap, bounds) => {
    if (equalBlocks(gap.base, gap.local) || equalBlocks(gap.local, gap.seed))
      return [];
    const blocks = placeGap(gap, key);
    const splice = trimSplice(gap.seed, blocks, bounds);
    return splice === null ? [] : [splice];
  });
}

function placeGap(run: BodyRun, key: BlockKey): readonly Block[] {
  const { base, local, seed } = run;
  if (base.length === 1 && seed.length === 1) {
    const original = base[0];
    const seeded = seed[0];
    const changed = local.at(0);
    if (
      local.length === 1 &&
      changed !== undefined &&
      !original.isLeaf &&
      !original.isTextblock &&
      original.sameMarkup(changed) &&
      original.sameMarkup(seeded)
    ) {
      const nested = mergeContainer(original, changed, seeded, key);
      if (nested !== null) return [nested];
      if (
        seeded.eq(original) &&
        original.type.name === "table" &&
        !sameTableGrid(original, changed)
      )
        return local;
    } else if (seeded.eq(original) && !hasDuplicateOf(local, original)) {
      return local;
    }
  }

  // An ambiguous run has no counterpart we may remove. Its suffix is the
  // anchored placement of an earlier additive replay, including multiplicity.
  const changed = changedBlocks(base, local, key);
  const covered = suffixCoverage(seed, changed);
  return [...seed, ...changed.slice(covered)];
}

function hasDuplicateOf(blocks: readonly Block[], original: Block): boolean {
  let found = false;
  for (const block of blocks) {
    if (!block.eq(original)) continue;
    if (found) return true;
    found = true;
  }
  return false;
}

function mergeContainer(
  base: Block,
  local: Block,
  seed: Block,
  key: BlockKey,
): Block | null {
  if (
    base.isLeaf ||
    base.isTextblock ||
    (listItem(base) && !seed.eq(base)) ||
    !base.sameMarkup(local) ||
    !base.sameMarkup(seed)
  )
    return null;
  if (
    base.type.name === "table" &&
    !(sameTableGrid(base, local) && sameTableGrid(base, seed))
  ) {
    return null;
  }

  const run = childrenOf(base, local, seed);
  const plan = validateSplices(seed, run.seed, planSplices(run, key));
  if (plan === null) return null;
  if (
    (base.type.name === "table" || base.type.name === "tableRow") &&
    plan.content.childCount !== seed.childCount
  ) {
    // Adding a cell or an unmatched row can make a valid PM tree an invalid
    // grid. Preserve it and lift the edited enclosing table beside it.
    return null;
  }
  return seed.copy(plan.content);
}

function sameTableGrid(base: Block, candidate: Block): boolean {
  if (base.childCount !== candidate.childCount) return false;
  for (let row = 0; row < base.childCount; row++) {
    const left = base.child(row);
    const right = candidate.child(row);
    if (!left.sameMarkup(right) || left.childCount !== right.childCount)
      return false;
    for (let cell = 0; cell < left.childCount; cell++) {
      if (!left.child(cell).sameMarkup(right.child(cell))) return false;
    }
  }
  return true;
}

function listItem(block: Block): boolean {
  return block.type.name === "listItem" || block.type.name === "taskItem";
}

function canPruneForRestoration(block: Block): boolean {
  const first = block.firstChild;
  return (
    listItem(block) ||
    (first !== null && listItem(first)) ||
    block.type.name === "blockquote"
  );
}

function changedBlocks(
  base: readonly Block[],
  local: readonly Block[],
  key: BlockKey,
): Block[] {
  const remaining = new Map<string, number>();
  for (const block of base) {
    const id = key(block);
    remaining.set(id, (remaining.get(id) ?? 0) + 1);
  }

  const changed: Block[] = [];
  for (const [index, block] of local.entries()) {
    const id = key(block);
    const count = remaining.get(id) ?? 0;
    if (count > 0) {
      remaining.set(id, count - 1);
      continue;
    }

    const original = base.at(index);
    if (
      base.length === local.length &&
      original?.sameMarkup(block) &&
      canPruneForRestoration(block)
    ) {
      const children = childrenOf(original, block, original);
      const changedChildren = changedBlocks(children.base, children.local, key);
      if (changedChildren.length === 0) continue;
      const item = block.type.createAndFill(
        block.attrs,
        changedChildren,
        block.marks,
      );
      if (item !== null) {
        changed.push(item);
        continue;
      }
    }
    changed.push(block);
  }
  return changed;
}

function plainParagraphSplices(
  run: BodyRun,
  seed: Block,
  key: BlockKey,
): Splice[] | null {
  const paragraph = Object.values(seed.type.schema.nodes).find(
    (type) => type.name === "paragraph",
  );
  if (paragraph === undefined) return null;
  return visitGaps(run, key, (gap, bounds) => {
    const blocks = changedBlocks(gap.base, gap.local, key).map((block) => {
      const text = block.textBetween(0, block.content.size, "\n");
      return paragraph.create(
        null,
        text.length === 0 ? null : paragraph.schema.text(text),
      );
    });
    const covered = suffixCoverage(gap.seed, blocks);
    return [{ from: bounds.to, to: bounds.to, blocks: blocks.slice(covered) }];
  });
}

type VisitGap = (
  run: BodyRun,
  bounds: { readonly from: number; readonly to: number },
) => Splice[];

function visitGaps(run: BodyRun, key: BlockKey, visit: VisitGap): Splice[] {
  const splices: Splice[] = [];
  let begin: Slot = { base: 0, local: 0, seed: 0 };
  const end: Slot = {
    base: run.base.length,
    local: run.local.length,
    seed: run.seed.length,
  };
  for (const next of [...anchors(run, key), end]) {
    const gap = {
      base: run.base.slice(begin.base, next.base),
      local: run.local.slice(begin.local, next.local),
      seed: run.seed.slice(begin.seed, next.seed),
    };
    for (const splice of visit(gap, { from: begin.seed, to: next.seed }))
      splices.push(splice);
    begin = { base: next.base + 1, local: next.local + 1, seed: next.seed + 1 };
  }
  return splices;
}

function anchors(run: BodyRun, key: BlockKey): Slot[] {
  const base = uniqueSlots(run.base, key);
  const local = uniqueSlots(run.local, key);
  const seed = uniqueSlots(run.seed, key);
  const candidates: {
    readonly id: string;
    readonly base: number;
    readonly local: number;
  }[] = [];
  base.forEach((baseIndex, id) => {
    const localIndex = local.get(id);
    if (baseIndex < 0 || localIndex === undefined || localIndex < 0) return;
    if (run.base[baseIndex].eq(run.local[localIndex])) {
      candidates.push({ id, base: baseIndex, local: localIndex });
    }
  });

  // Establish base/local order before looking at seed. Otherwise restoring a
  // missing moved block could introduce a crossing on the second replay.
  const stable = orderedCandidates(candidates, (slot) => slot.local);
  const seeded = stable.flatMap((slot) => {
    const index = seed.get(slot.id);
    return index !== undefined &&
      index >= 0 &&
      run.base[slot.base].eq(run.seed[index])
      ? [{ base: slot.base, local: slot.local, seed: index }]
      : [];
  });
  return orderedCandidates(seeded, (slot) => slot.seed);
}

function orderedCandidates<Candidate>(
  candidates: readonly Candidate[],
  position: (candidate: Candidate) => number,
): Candidate[] {
  const increasing = new Set<Candidate>();
  let max = -1;
  for (const candidate of candidates) {
    const index = position(candidate);
    if (index > max) increasing.add(candidate);
    max = Math.max(max, index);
  }
  const ordered: Candidate[] = [];
  let min = Number.POSITIVE_INFINITY;
  for (const candidate of candidates.toReversed()) {
    const index = position(candidate);
    if (index < min && increasing.has(candidate)) ordered.push(candidate);
    min = Math.min(min, index);
  }
  return ordered.reverse();
}

function uniqueSlots(
  blocks: readonly Block[],
  key: BlockKey,
): Map<string, number> {
  const slots = new Map<string, number>();
  for (const [index, block] of blocks.entries()) {
    const id = key(block);
    slots.set(id, slots.has(id) ? -1 : index);
  }
  return slots;
}

function equalBlocks(left: readonly Block[], right: readonly Block[]): boolean {
  return (
    left.length === right.length &&
    left.every((block, index) => block.eq(right[index]))
  );
}

function suffixCoverage(
  seed: readonly Block[],
  changed: readonly Block[],
): number {
  const limit = Math.min(seed.length, changed.length);
  if (limit === 0) return 0;
  // Longest changed prefix at the seed suffix, in linear time even for repeats.
  const fallback = new Uint32Array(limit);
  let matched = 0;
  const advance = (block: Block): void => {
    while (matched > 0 && !block.eq(changed[matched]))
      matched = fallback[matched - 1];
    if (block.eq(changed[matched])) matched++;
  };
  for (let index = 1; index < limit; index++) {
    advance(changed[index]);
    fallback[index] = matched;
  }
  matched = 0;
  for (let index = seed.length - limit; index < seed.length; index++)
    advance(seed[index]);
  return matched;
}

function trimSplice(
  seed: readonly Block[],
  output: readonly Block[],
  bounds: { readonly from: number; readonly to: number },
): Splice | null {
  let prefix = 0;
  const limit = Math.min(seed.length, output.length);
  while (prefix < limit && seed[prefix].eq(output[prefix])) prefix++;
  let suffix = 0;
  while (
    prefix + suffix < limit &&
    seed[seed.length - suffix - 1].eq(output[output.length - suffix - 1])
  )
    suffix++;
  if (prefix === seed.length && prefix === output.length) return null;
  return {
    from: bounds.from + prefix,
    to: bounds.to - suffix,
    blocks: output.slice(prefix, output.length - suffix),
  };
}

function validateSplices(
  parent: Block,
  seed: readonly Block[],
  splices: readonly Splice[],
): PlacementPlan | null {
  if (splices.length === 0) return { splices, content: parent.content };
  const output: Block[] = [];
  let cursor = 0;
  for (const splice of splices) {
    for (; cursor < splice.from; cursor++) output.push(seed[cursor]);
    for (const block of splice.blocks) output.push(block);
    cursor = splice.to;
  }
  for (; cursor < seed.length; cursor++) output.push(seed[cursor]);
  const content = Fragment.fromArray(output);
  return parent.type.validContent(content) ? { splices, content } : null;
}
