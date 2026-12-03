import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Selection } from "@tiptap/pm/state";
import { StepMap } from "@tiptap/pm/transform";
import { diffChars, diffWordsWithSpace } from "diff";

const NODE_OPEN = "";
const NODE_CLOSE = "";
const LEAF_NODE = "￼";
/** Limit the diff work done synchronously before returning focus. */
const MAX_EDIT_LENGTH = 512;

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

function changedMiddle(
  before: string,
  after: string,
  start: number,
): readonly number[] {
  const shorter = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < shorter && before[prefix] === after[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < shorter - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  )
    suffix += 1;
  return [
    start + prefix,
    before.length - prefix - suffix,
    after.length - prefix - suffix,
  ];
}

function changedRanges(
  before: string,
  after: string,
  start: number,
  granularity: "words" | "characters",
): readonly number[] {
  const options = { maxEditLength: MAX_EDIT_LENGTH };
  const changes =
    granularity === "words"
      ? diffWordsWithSpace(before, after, options)
      : diffChars(before, after, options);
  if (changes === undefined) {
    return granularity === "words"
      ? changedRanges(before, after, start, "characters")
      : changedMiddle(before, after, start);
  }
  const ranges: number[] = [];
  let position = start;
  let removed = "";
  let added = "";
  const closeRange = (): void => {
    if (removed !== "" && added !== "" && granularity === "words") {
      ranges.push(...changedRanges(removed, added, position, "characters"));
    } else if (removed !== "" || added !== "") {
      // A prepended block can share its opening marker with the original
      // block in the diff. Put the insertion before the original marker.
      const prependedBlock =
        removed === "" &&
        before[position - start - 1] === NODE_OPEN &&
        added.endsWith(NODE_OPEN);
      ranges.push(
        prependedBlock ? position - 1 : position,
        removed.length,
        added.length,
      );
    }
    position += removed.length;
    removed = "";
    added = "";
  };
  for (const change of changes) {
    if (change.removed) removed += change.value;
    else if (change.added) added += change.value;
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
  if (before === after) return StepMap.empty;
  // Keep unchanged words together before refining edits within a word.
  return new StepMap(changedRanges(before, after, 0, "words"));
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
  // At the start of a range, an insertion stays outside that range. A caret
  // or the other end of a range stays before the insertion.
  const association = (position: number): number =>
    !selection.empty && position === selection.from ? 1 : -1;
  return selection
    .getBookmark()
    .map({
      map: (position) => map.map(position, association(position)),
      mapResult: (position) => map.mapResult(position, association(position)),
    })
    .resolve(to);
}
