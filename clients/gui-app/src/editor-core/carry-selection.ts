import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Selection } from "@tiptap/pm/state";
import { StepMap } from "@tiptap/pm/transform";
import { diffChars } from "diff";

const NODE_OPEN = "";
const NODE_CLOSE = "";
const LEAF_NODE = "￼";
/** Past this many changed characters the place is only estimated. */
const MAX_EDIT_LENGTH = 2000;

/** One character per position, so an index in it is a document position. */
function flatten(parent: ProseMirrorNode): string {
  let flat = "";
  parent.forEach((node) => {
    if (node.isText) flat += node.text ?? "";
    else if (node.isLeaf) flat += LEAF_NODE;
    else flat += NODE_OPEN + flatten(node) + NODE_CLOSE;
  });
  return flat;
}

function changedRanges(
  before: string,
  after: string,
  start: number,
): readonly number[] {
  const changes = diffChars(before, after, { maxEditLength: MAX_EDIT_LENGTH });
  if (changes === undefined) return [start, before.length, after.length];
  const ranges: number[] = [];
  let position = start;
  let removed = 0;
  let added = 0;
  const closeRange = (): void => {
    if (removed > 0 || added > 0) ranges.push(position, removed, added);
    position += removed;
    removed = 0;
    added = 0;
  };
  for (const change of changes) {
    if (change.removed) removed += change.value.length;
    else if (change.added) added += change.value.length;
    else {
      closeRange();
      position += change.value.length;
    }
  }
  closeRange();
  return ranges;
}

function mapBetween(from: ProseMirrorNode, to: ProseMirrorNode): StepMap {
  const before = flatten(from);
  const after = flatten(to);
  const shorter = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < shorter && before[prefix] === after[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < shorter - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  )
    suffix += 1;
  if (prefix === before.length && prefix === after.length) return StepMap.empty;
  return new StepMap(
    changedRanges(
      before.slice(prefix, before.length - suffix),
      after.slice(prefix, after.length - suffix),
      prefix,
    ),
  );
}

/**
 * `selection` at the same place of the text in `to`. The two documents can
 * have separate Yjs histories, so the text is all that links them. A place
 * whose text is gone becomes the place where that text was, and text added
 * right at a caret comes after it.
 */
export function carrySelection(
  selection: Selection,
  from: ProseMirrorNode,
  to: ProseMirrorNode,
): Selection {
  const map = mapBetween(from, to);
  return selection
    .getBookmark()
    .map({
      map: (position) => map.map(position, -1),
      mapResult: (position) => map.mapResult(position, -1),
    })
    .resolve(to);
}
