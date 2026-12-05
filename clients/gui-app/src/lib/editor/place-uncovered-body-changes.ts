import {
  Fragment,
  Mark,
  type Node as ProseMirrorNode,
  Slice,
} from "@tiptap/pm/model";
import { ReplaceStep, type Step } from "@tiptap/pm/transform";
import {
  mergeRegionWords,
  splitMergeRegions,
  type MergeRegion,
} from "./three-way-merge";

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

type BodyRun = MergeRegion;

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
 * How a gap both sides changed is combined:
 * - `"append"`: the seed's blocks stay and every changed local block follows.
 * - `"by-block"`: each block is taken from the side that changed it. A block
 *   both changed is combined as under `"append"`.
 * - `"by-word"`: also, two changes to one text block are merged inside it.
 */
type BodyCombining = "append" | ProvedBodyPlacement;

/** How a change made on text the seed is proved to hold is combined with it. */
export type ProvedBodyPlacement = "by-block" | "by-word";

interface Placing {
  readonly key: BlockKey;
  readonly combining: BodyCombining;
  readonly counterparts: CounterpartCollector | null;
}

type SameAuthoredNode = (base: Block, local: Block) => boolean;
interface CounterpartCollector {
  readonly sameAuthoredNode: SameAuthoredNode;
  readonly counterparts: Map<Block, Block>;
  readonly ambiguous: Set<Block>;
}

export interface BodyChangePlacementWithCounterparts extends BodyChangePlacement {
  readonly counterparts: ReadonlyMap<ProseMirrorNode, ProseMirrorNode>;
}

function recordCounterpart(
  collector: CounterpartCollector | null,
  output: Block,
  seed: Block,
): void {
  if (collector === null || collector.ambiguous.has(output)) return;
  const previous = collector.counterparts.get(output);
  if (previous !== undefined && previous !== seed) {
    collector.counterparts.delete(output);
    collector.ambiguous.add(output);
  } else collector.counterparts.set(output, seed);
}

function makeCollector(
  sameAuthoredNode: SameAuthoredNode,
): CounterpartCollector {
  return { sameAuthoredNode, counterparts: new Map(), ambiguous: new Set() };
}

export function placeUncoveredBodyChangesWithCounterparts(
  base: Block,
  local: Block,
  seed: Block,
  sameAuthoredNode: SameAuthoredNode,
): BodyChangePlacementWithCounterparts {
  const collector = makeCollector(sameAuthoredNode);
  const placement = placeBodyChanges(base, local, seed, {
    combining: "append",
    sameAuthoredNodes: null,
    collector,
  });
  return { ...placement, counterparts: collector.counterparts };
}

export function placeProvedBodyChangesWithCounterparts(
  base: Block,
  local: Block,
  seed: Block,
  {
    proof,
    sameAuthoredNode,
  }: {
    readonly proof:
      | ProvedBodyPlacement
      | {
          readonly combining: ProvedBodyPlacement;
          readonly sameAuthoredNodes: readonly boolean[];
        };
    readonly sameAuthoredNode: SameAuthoredNode;
  },
): BodyChangePlacementWithCounterparts {
  const collector = makeCollector(sameAuthoredNode);
  const options =
    typeof proof === "string"
      ? { combining: proof, sameAuthoredNodes: null }
      : proof;
  const placement = placeBodyChanges(base, local, seed, {
    ...options,
    collector,
  });
  return { ...placement, counterparts: collector.counterparts };
}

/**
 * Replay whole blocks from a covered body onto a fresh body of the same schema.
 * Keep both writers' words when they changed the same block or its slot cannot
 * be identified. Preserve seeded blocks except to replace or delete a proven
 * unchanged counterpart. Keep the local structure where the schema allows it,
 * lifting whole changed containers when needed to keep their content.
 *
 * A seed span equal to base receives the exact local span, including duplicates.
 * If a peer deleted the very block the window duplicated, the first replay
 * restores one copy. Replaying again after a rejected completion sees that
 * copy equal to base and restores the second. No words are lost.
 */
export function placeUncoveredBodyChanges(
  base: Block,
  local: Block,
  seed: Block,
): BodyChangePlacement {
  return placeBodyChanges(base, local, seed, {
    combining: "append",
    sameAuthoredNodes: null,
    collector: null,
  });
}

/**
 * The same, for a local change that was never given to a server, made on a
 * `base` the seed is proved to hold. What the seed has besides is saved, and
 * none of it is the local change come back, so a second copy of a block would
 * only repeat words typed once. `"by-word"` needs a seed that holds the words
 * of `base`; `"by-block"` reads that from the block itself.
 */
export function placeProvedBodyChanges(
  base: Block,
  local: Block,
  seed: Block,
  proof:
    | ProvedBodyPlacement
    | {
        readonly combining: ProvedBodyPlacement;
        readonly sameAuthoredNodes: readonly boolean[];
      },
): BodyChangePlacement {
  return placeBodyChanges(
    base,
    local,
    seed,
    typeof proof === "string"
      ? { combining: proof, sameAuthoredNodes: null, collector: null }
      : { ...proof, collector: null },
  );
}

function placeBodyChanges(
  base: Block,
  local: Block,
  seed: Block,
  options: {
    readonly combining: BodyCombining;
    readonly sameAuthoredNodes: readonly boolean[] | null;
    readonly collector: CounterpartCollector | null;
  },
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
  const placing = {
    key,
    combining: options.combining,
    counterparts: options.collector,
  };
  const correspondence =
    options.sameAuthoredNodes === null
      ? null
      : placeProvedNodeAttributes(run, options.sameAuthoredNodes, key);
  const plan = validateSplices(
    seed,
    run.seed,
    correspondence ?? planSplices(run, placing),
  );
  if (plan === null) {
    options.collector?.counterparts.clear();
    options.collector?.ambiguous.clear();
    return { steps: [], unplaced };
  }
  if (correspondence !== null) {
    for (const splice of correspondence) {
      if (splice.to === splice.from + 1 && splice.blocks.length === 1)
        recordCounterpart(
          options.collector,
          splice.blocks[0],
          run.seed[splice.from],
        );
    }
  }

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

/** Replace attribute-only edits where both the authored identity and target are unique. */
// eslint-disable-next-line complexity -- Every check narrows the proved correspondence.
function placeProvedNodeAttributes(
  run: BodyRun,
  sameAuthoredNodes: readonly boolean[],
  key: BlockKey,
): Splice[] | null {
  if (
    run.base.length !== run.local.length ||
    run.base.length !== run.seed.length ||
    sameAuthoredNodes.length !== run.base.length ||
    sameAuthoredNodes.some((same) => !same)
  )
    return null;
  const baseCounts = new Map<string, number>();
  const targets = new Map<string, number[]>();
  for (const block of run.base) {
    const value = key(block);
    baseCounts.set(value, (baseCounts.get(value) ?? 0) + 1);
  }
  for (const [index, block] of run.seed.entries()) {
    const value = key(block);
    const positions = targets.get(value) ?? [];
    positions.push(index);
    targets.set(value, positions);
  }
  if (
    [...baseCounts].some(
      ([value, count]) => count !== 1 || targets.get(value)?.length !== 1,
    )
  )
    return null;
  const splices: Splice[] = [];
  for (const [index, before] of run.base.entries()) {
    const after = run.local[index];
    if (before.eq(after)) continue;
    const positions = targets.get(key(before));
    if (
      before.type !== after.type ||
      !before.content.eq(after.content) ||
      !Mark.sameSet(before.marks, after.marks) ||
      baseCounts.get(key(before)) !== 1 ||
      positions?.length !== 1 ||
      !run.seed[positions[0]].eq(before)
    )
      return null;
    splices.push({ from: positions[0], to: positions[0] + 1, blocks: [after] });
  }
  return splices.length > 0 ? splices.sort((a, b) => a.from - b.from) : null;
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

function planSplices(run: BodyRun, placing: Placing): Splice[] {
  return visitGaps(run, placing.key, (gap, bounds) => {
    if (equalBlocks(gap.base, gap.local) || equalBlocks(gap.local, gap.seed))
      return [];
    const blocks = placeGap(gap, placing);
    const splice = trimSplice(gap.seed, blocks, bounds);
    return splice === null ? [] : [splice];
  });
}

function placeGap(run: BodyRun, placing: Placing): readonly Block[] {
  const split =
    placing.combining === "append"
      ? [run]
      : splitMergeRegions(run, placing.key);
  const regions = alignSeedRegions(run, split) ?? [run];
  return regions.flatMap((region) => placeRegion(region, placing));
}

function alignSeedRegions(
  run: BodyRun,
  regions: readonly BodyRun[],
): BodyRun[] | null {
  const aligned: BodyRun[] = [];
  let offset = 0;
  for (const region of regions) {
    const seed = run.seed.slice(offset, offset + region.seed.length);
    if (!equalBlocks(region.seed, seed)) return null;
    aligned.push({ ...region, seed });
    offset += seed.length;
  }
  return offset === run.seed.length ? aligned : null;
}

function placeRegion(run: BodyRun, placing: Placing): readonly Block[] {
  const { base, local, seed } = run;
  if (equalBlocks(local, base) || equalBlocks(local, seed)) return seed;
  if (equalBlocks(seed, base)) {
    recordAuthoredCounterparts(base, local, seed, placing.counterparts);
    return local;
  }
  if (base.length === 1 && local.length === 1 && seed.length === 1) {
    const nested = mergeContainer(base[0], local[0], seed[0], placing);
    if (nested !== null) return [nested];
  }
  const merged = placing.combining === "by-word" ? mergeRegionWords(run) : null;
  if (merged !== null) {
    recordCounterpart(placing.counterparts, merged[0], seed[0]);
    return merged;
  }

  // An ambiguous run has no counterpart we may remove. Its suffix is the
  // anchored placement of an earlier additive replay, including multiplicity.
  const changed = changedBlocks(base, local, placing.key);
  const covered = suffixCoverage(seed, changed);
  return [...seed, ...changed.slice(covered)];
}

function mergeContainer(
  base: Block,
  local: Block,
  seed: Block,
  placing: Placing,
): Block | null {
  if (
    base.isLeaf ||
    base.isTextblock ||
    (listItem(base) && placing.combining === "append") ||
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
  const nested =
    placing.counterparts === null
      ? null
      : makeCollector(placing.counterparts.sameAuthoredNode);
  const plan = validateSplices(
    seed,
    run.seed,
    planSplices(run, { ...placing, counterparts: nested }),
  );
  if (plan === null) return null;
  if (
    (base.type.name === "table" || base.type.name === "tableRow") &&
    plan.content.childCount !== seed.childCount
  ) {
    // Adding a cell or an unmatched row can make a valid PM tree an invalid
    // grid. Preserve it and lift the edited enclosing table beside it.
    return null;
  }
  mergeCounterpartEvidence(placing.counterparts, nested);
  const output = seed.copy(plan.content);
  recordCounterpart(placing.counterparts, output, seed);
  return output;
}

function mergeCounterpartEvidence(
  target: CounterpartCollector | null,
  source: CounterpartCollector | null,
): void {
  if (source === null || target === null) return;
  for (const output of source.ambiguous) {
    target.counterparts.delete(output);
    target.ambiguous.add(output);
  }
  for (const [output, counterpart] of source.counterparts)
    recordCounterpart(target, output, counterpart);
}

function recordAuthoredCounterparts(
  base: readonly Block[],
  local: readonly Block[],
  seed: readonly Block[],
  collector: CounterpartCollector | null,
): void {
  if (collector === null) return;
  for (const output of local) {
    const matches = base.flatMap((node, index) =>
      collector.sameAuthoredNode(node, output) ? [index] : [],
    );
    if (matches.length !== 1) continue;
    const index = matches[0];
    if (
      local.filter((node) => collector.sameAuthoredNode(base[index], node))
        .length !== 1
    )
      continue;
    recordCounterpart(collector, output, seed[index]);
    if (!base[index].isLeaf && !output.isLeaf && !seed[index].isLeaf) {
      const run = childrenOf(base[index], output, seed[index]);
      if (equalBlocks(run.base, run.seed))
        recordAuthoredCounterparts(run.base, run.local, run.seed, collector);
    }
  }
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
