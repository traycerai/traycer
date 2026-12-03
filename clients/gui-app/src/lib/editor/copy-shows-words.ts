import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  mergeRegionWords,
  splitMergeRegions,
  type MergeRegion,
} from "./three-way-merge";

function childrenOf(parent: ProseMirrorNode): readonly ProseMirrorNode[] {
  const children: ProseMirrorNode[] = [];
  parent.forEach((child) => {
    children.push(child);
  });
  return children;
}

function equalBlocks(
  left: readonly ProseMirrorNode[],
  right: readonly ProseMirrorNode[],
): boolean {
  return (
    left.length === right.length &&
    left.every((block, index) => block.eq(right[index]))
  );
}

/** One region of the three texts: the copy has what `local` made of `base`. */
function showsRegion(region: MergeRegion): boolean {
  const { base, local, seed } = region;
  if (equalBlocks(base, local) || equalBlocks(local, seed)) return true;
  if (base.length !== 1 || local.length !== 1 || seed.length !== 1)
    return false;
  if (base[0].isTextblock) {
    const merged = mergeRegionWords(region);
    return merged !== null && equalBlocks(merged, seed);
  }
  return (
    base[0].sameMarkup(local[0]) &&
    base[0].sameMarkup(seed[0]) &&
    copyShowsWords(base[0], local[0], seed[0])
  );
}

/**
 * Whether `copy` already has the change from `before` to `after`, where
 * somebody else has written in the same paragraph too: merging the change into
 * the copy by word leaves the copy as it is. The same words elsewhere do not
 * count, and neither does a place where both wrote and it cannot be told whose
 * words are there.
 */
export function copyShowsWords(
  before: ProseMirrorNode,
  after: ProseMirrorNode,
  copy: ProseMirrorNode,
): boolean {
  const regions = splitMergeRegions(
    {
      base: childrenOf(before),
      local: childrenOf(after),
      seed: childrenOf(copy),
    },
    (block) => JSON.stringify(block.toJSON()),
  );
  return regions?.every(showsRegion) ?? false;
}
