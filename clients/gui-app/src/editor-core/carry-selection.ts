import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { TextSelection, type Selection } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import { StepMap } from "@tiptap/pm/transform";
import { diffChars, diffWordsWithSpace } from "diff";

const NODE_OPEN = "";
const NODE_CLOSE = "";
const LEAF_NODE = "￼";
/** Limit the diff work done synchronously before returning focus. */
const MAX_EDIT_LENGTH = 512;
const SELECTION_CONTEXT_LENGTH = 24;
const STARTS_WITH_WORD_CHARACTER = /^[\p{L}\p{M}\p{N}_]/u;
const ENDS_WITH_WORD_CHARACTER = /[\p{L}\p{M}\p{N}_]$/u;

interface SelectionMapping {
  readonly selection: Selection;
  fallback: { readonly start: number; readonly offset: number } | null;
}

interface TextComparison {
  readonly start: number;
  readonly byWords: boolean;
  readonly mapping: SelectionMapping;
}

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

function hasWordBefore(text: string, offset: number): boolean {
  return ENDS_WITH_WORD_CHARACTER.test(
    text.slice(Math.max(0, offset - 2), offset),
  );
}

function hasWordAfter(text: string, offset: number): boolean {
  return STARTS_WITH_WORD_CHARACTER.test(text.slice(offset, offset + 2));
}

function findSelectionContext(
  before: string,
  after: string,
  from: number,
  to: number,
): number | null {
  const selected = before.slice(from, to);
  const left = before.slice(Math.max(0, from - SELECTION_CONTEXT_LENGTH), from);
  const right = before.slice(to, to + SELECTION_CONTEXT_LENGTH);
  const wordBefore = left.match(/[\p{L}\p{M}\p{N}_]+$/u)?.[0] ?? "";
  const wordAfter = right.match(/^[\p{L}\p{M}\p{N}_]+/u)?.[0] ?? "";
  for (const [contextBefore, contextAfter] of [
    [left, right],
    [wordBefore, wordAfter],
    ["", ""],
  ]) {
    const text = contextBefore + selected + contextAfter;
    if (text === "") continue;
    const oldOffset = from - contextBefore.length;
    const newOffset = after.indexOf(text);
    if (
      newOffset >= 0 &&
      newOffset === after.lastIndexOf(text) &&
      oldOffset === before.indexOf(text) &&
      oldOffset === before.lastIndexOf(text) &&
      hasWordBefore(before, oldOffset) === hasWordBefore(after, newOffset) &&
      hasWordAfter(before, oldOffset + text.length) ===
        hasWordAfter(after, newOffset + text.length)
    ) {
      return newOffset + contextBefore.length;
    }
  }
  return null;
}

function changedMiddle(
  before: string,
  after: string,
  start: number,
  mapping: SelectionMapping,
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
  const middleStart = start + prefix;
  const oldMiddle = before.slice(prefix, before.length - suffix);
  const newMiddle = after.slice(prefix, after.length - suffix);
  const from = mapping.selection.from - middleStart;
  const to = mapping.selection.to - middleStart;
  const replacement = [middleStart, oldMiddle.length, newMiddle.length];
  if (to <= 0 || from >= oldMiddle.length) return replacement;

  // A unique match in a rewritten passage can be new text. Keep only a caret.
  const offset =
    from >= 0 && to <= oldMiddle.length
      ? findSelectionContext(oldMiddle, newMiddle, from, to)
      : null;
  mapping.fallback ??= { start: middleStart, offset: offset ?? 0 };
  return replacement;
}

function changedRanges(
  before: string,
  after: string,
  { start, byWords, mapping }: TextComparison,
): readonly number[] {
  const options = { maxEditLength: MAX_EDIT_LENGTH };
  const changes = byWords
    ? diffWordsWithSpace(before, after, options)
    : diffChars(before, after, options);
  if (changes === undefined) {
    return byWords
      ? changedRanges(before, after, { start, byWords: false, mapping })
      : changedMiddle(before, after, start, mapping);
  }
  const ranges: number[] = [];
  let position = start;
  let removed = "";
  let added = "";
  const closeRange = (): void => {
    if (removed !== "" && added !== "" && byWords) {
      ranges.push(
        ...changedRanges(removed, added, {
          start: position,
          byWords: false,
          mapping,
        }),
      );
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
  if (selection instanceof CellSelection) {
    const locate = (position: number): number | null => {
      const mapped = carrySelection(
        TextSelection.create(from, position + 2),
        from,
        to,
      );
      const resolved = mapped.$head;
      for (let depth = resolved.depth; depth > 0; depth -= 1) {
        const role: unknown = resolved.node(depth).type.spec.tableRole;
        if (role === "cell" || role === "header_cell")
          return resolved.before(depth);
      }
      return null;
    };
    const anchor = locate(selection.$anchorCell.pos);
    const head = locate(selection.$headCell.pos);
    if (anchor !== null && head !== null) {
      const tableAt = (pos: number): number | null => {
        const resolved = to.resolve(pos);
        for (let depth = resolved.depth; depth > 0; depth -= 1) {
          const role: unknown = resolved.node(depth).type.spec.tableRole;
          if (role === "table") return resolved.before(depth);
        }
        return null;
      };
      const anchorTable = tableAt(anchor);
      if (anchorTable !== null && anchorTable === tableAt(head))
        return CellSelection.create(to, anchor, head);
    }
  }
  const before = flatten(from);
  const after = flatten(to);
  const mapping: SelectionMapping = { selection, fallback: null };
  // Keep unchanged words together before refining edits within a word.
  const map =
    before === after
      ? StepMap.empty
      : new StepMap(
          changedRanges(before, after, { start: 0, byWords: true, mapping }),
        );
  if (mapping.fallback !== null) {
    const { start, offset } = mapping.fallback;
    const caret = to.resolve(map.map(start, -1) + offset);
    return TextSelection.between(caret, caret);
  }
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
