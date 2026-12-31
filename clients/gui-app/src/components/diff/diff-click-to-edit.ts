import type { FileDiffMetadata } from "@pierre/diffs";
import type { Editor } from "@pierre/diffs/edit";

interface DisplayedRows {
  readonly lines: readonly string[];
  readonly index: number;
}

export interface DiffEditCaret {
  readonly lineNumber: number;
  readonly character: number;
  readonly rows?: DisplayedRows;
}

export type AttachedEditor = Editor<"file"> | Editor<"file-diff">;

const attachedEditors = new Map<string, AttachedEditor>();

export function registerDiffEditor(
  surfaceId: string,
  editor: AttachedEditor,
): () => void {
  attachedEditors.set(surfaceId, editor);
  return () => {
    if (attachedEditors.get(surfaceId) === editor) {
      attachedEditors.delete(surfaceId);
    }
  };
}

export function getRegisteredDiffEditor(
  surfaceId: string,
): AttachedEditor | undefined {
  return attachedEditors.get(surfaceId);
}

// A partial patch stores hunks back to back. Only the rows within the
// clicked hunk have continuous line numbers.
export function displayedRows(
  file: FileDiffMetadata,
  lineNumber: number,
): DisplayedRows | undefined {
  if (!file.isPartial)
    return lineNumber > file.additionLines.length
      ? undefined
      : { lines: file.additionLines, index: lineNumber - 1 };
  const hunk = file.hunks.find(
    (h) =>
      lineNumber >= h.additionStart &&
      lineNumber < h.additionStart + h.additionCount,
  );
  if (!hunk) return undefined;
  return {
    lines: file.additionLines.slice(
      hunk.additionLineIndex,
      hunk.additionLineIndex + hunk.additionCount,
    ),
    index: lineNumber - hunk.additionStart,
  };
}

interface Anchor {
  readonly index: number;
  readonly match: number;
}

interface Anchors {
  readonly before: Anchor | undefined;
  readonly after: Anchor | undefined;
  readonly nearest: Anchor | undefined;
}

interface RowMatches {
  unique: boolean;
  closest: number | undefined;
}

// Only nonblank lines unique on both sides can bound an edit. Keep the
// nearest occurrence of repeated text too, for a hunk without such bounds.
function indexMatches(
  original: readonly string[],
  lines: readonly string[],
  clicked: number,
): Map<string, RowMatches> {
  const positions = new Map<string, RowMatches>();
  for (const line of original) {
    positions.set(line, {
      unique: line.trim() !== "" && !positions.has(line),
      closest: undefined,
    });
  }
  for (const [index, line] of lines.entries()) {
    const entry = positions.get(line);
    if (entry === undefined) continue;
    if (entry.closest !== undefined) {
      entry.unique = false;
      if (Math.abs(index - clicked) >= Math.abs(entry.closest - clicked))
        continue;
    }
    entry.closest = index;
  }
  return positions;
}

// The row may have a copy elsewhere in the file. Count occurrences only
// inside the matching interval, keeping their order for runs of equal lines.
function exactRow(
  { lines: original, index }: DisplayedRows,
  lineNumber: number,
  lines: readonly string[],
  { before, after }: Anchors,
): number | undefined {
  const clicked = original[index];
  const end = after?.match ?? lines.length;
  // With no lower bound a partial hunk omits an unknown number of earlier
  // copies. Keep a matching row in place before counting from the top.
  if (
    !before &&
    index < lineNumber - 1 &&
    lineNumber <= end &&
    lines[lineNumber - 1] === clicked
  )
    return lineNumber - 1;
  let occurrence = 1;
  for (let i = (before?.index ?? -1) + 1; i < index; i++) {
    if (original[i] === clicked) occurrence++;
  }
  let last: number | undefined;
  for (let i = (before?.match ?? -1) + 1; i < end; i++) {
    if (lines[i] !== clicked) continue;
    last = i;
    if (--occurrence === 0) break;
  }
  return last;
}

function findAnchors(
  original: readonly string[],
  clicked: number,
  positions: ReadonlyMap<string, RowMatches>,
): Anchors {
  let before: Anchor | undefined;
  let after: Anchor | undefined;
  let nearest: Anchor | undefined;
  for (const [index, line] of original.entries()) {
    const entry = positions.get(line);
    if (entry?.closest === undefined) continue;
    const match = entry.closest;
    // Prefer the following row when both neighbors are equally near.
    if (
      nearest === undefined ||
      Math.abs(index - clicked) <= Math.abs(nearest.index - clicked)
    ) {
      nearest = { index, match };
    }
    if (!entry.unique || index === clicked) continue;
    if (index < clicked) before = { index, match };
    else {
      after = { index, match };
      break;
    }
  }
  return { before, after, nearest };
}

// A commented copy can contain the entire old statement. Prefer candidates
// starting with the same word or punctuation, then compare the fraction of
// both lines that survived without counting overlapping ends twice.
const firstToken = /^(?:[\p{ID_Continue}$]+|\S)/u;

function sharedEnds(clicked: string, candidate: string): number {
  const limit = Math.min(clicked.length, candidate.length);
  let prefix = 0;
  while (prefix < limit && clicked[prefix] === candidate[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < limit - prefix &&
    clicked.at(-suffix - 1) === candidate.at(-suffix - 1)
  )
    suffix++;
  const shared = prefix + suffix;
  if (shared < 6 || shared * 2 < limit) return 0;
  const similarity = (2 * shared) / (clicked.length + candidate.length);
  const sameStart =
    firstToken.exec(clicked)?.[0] === firstToken.exec(candidate)?.[0];
  return sameStart ? 1 + similarity : similarity;
}

function replacementRow(
  lines: readonly string[],
  { start, end }: { start: number; end: number },
  original: string,
  offset: number,
): number {
  // Only an empty interval represents a deletion. Otherwise even a stale
  // offset beyond the interval must land inside it, never on a boundary.
  if (start === end) return Math.min(end, lines.length - 1);
  let best = Math.max(start, Math.min(offset, end - 1));
  // A wide replacement has little reliable local context. Bound the work
  // even for a very long clicked line or a completely rewritten file.
  if (end - start > 64) return best;
  const clicked = original.trim();

  let score = 0;
  for (let i = start; i < end; i++) {
    const shared = sharedEnds(clicked, lines[i].trim());
    if (
      shared > score ||
      (shared === score && Math.abs(i - offset) < Math.abs(best - offset))
    ) {
      best = i;
      score = shared;
    }
  }
  return best;
}

function mapClickedRow(
  rows: DisplayedRows,
  lineNumber: number,
  text: string,
): number {
  // Git numbers the displayed patch by LF. Pierre's document also starts
  // a new row on a lone CR, including in a file with mixed line endings.
  const lines = text.split(/\r\n|\r|\n/);
  const original = rows.lines.map((line) => line.replace(/\r?\n$/, ""));
  const positions = indexMatches(original, lines, lineNumber - 1);
  const clicked = original[rows.index];
  const direct = positions.get(clicked);
  if (direct?.unique && direct.closest !== undefined) return direct.closest + 1;
  const anchors = findAnchors(original, rows.index, positions);
  const { before, after, nearest } = anchors;
  if (nearest === undefined) return Math.min(lineNumber, lines.length);
  const anchor = before ?? after;
  if (anchor === undefined || (before && after && before.match >= after.match))
    return nearest.match + 1;

  const exact = exactRow(
    { lines: original, index: rows.index },
    lineNumber,
    lines,
    anchors,
  );
  if (exact !== undefined) return exact + 1;

  const end = after?.match ?? lines.length;
  const start = (before?.match ?? -1) + 1;
  const offset = anchor.match + rows.index - anchor.index;
  return replacementRow(lines, { start, end }, clicked, offset) + 1;
}

export function focusDiffEditor(
  editor: AttachedEditor,
  caret: DiffEditCaret,
): void {
  const { lineNumber, character, rows } = caret;
  editor.focus({
    lineNumber:
      rows === undefined
        ? lineNumber
        : mapClickedRow(rows, lineNumber, editor.getText()),
    character,
    preventScroll: true,
  });
}

export function isDiffEditActivationGesture(
  event: MouseEvent | PointerEvent,
): boolean {
  if (
    event.button !== 0 ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  ) {
    return false;
  }

  const pathTarget = event.composedPath()[0];
  if (!(pathTarget instanceof Node)) return true;
  const selection = pathTarget.ownerDocument?.getSelection();
  if (
    selection === undefined ||
    selection === null ||
    selection.isCollapsed ||
    selection.anchorNode === null ||
    selection.focusNode === null
  ) {
    return true;
  }

  const targetRoot = pathTarget.getRootNode();
  return (
    selection.anchorNode.getRootNode() !== targetRoot ||
    selection.focusNode.getRootNode() !== targetRoot
  );
}

export function resolveTokenCaretCharacter(input: {
  readonly lineCharStart: number;
  readonly lineCharEnd: number;
  readonly tokenElement: HTMLElement;
  readonly clientX: number;
  readonly clientY: number;
}): number {
  const { lineCharEnd, lineCharStart, tokenElement } = input;
  const characterCount = Math.max(0, lineCharEnd - lineCharStart);
  if (characterCount === 0) return lineCharStart;

  if (tokenElement.getClientRects().length > 1) {
    const offset = resolveLineCaretCharacter({
      lineElement: tokenElement,
      clientX: input.clientX,
      clientY: input.clientY,
    });
    return Math.min(lineCharStart + offset, lineCharEnd);
  }
  const bounds = tokenElement.getBoundingClientRect();
  if (bounds.width <= 0) return lineCharStart;
  const relativeX = Math.min(
    Math.max(input.clientX - bounds.left, 0),
    bounds.width,
  );
  const characterOffset = Math.round(
    (relativeX / bounds.width) * characterCount,
  );
  return Math.min(lineCharStart + characterOffset, lineCharEnd);
}

/**
 * Diffs emits a line callback without token metadata while its first
 * highlighted AST is still being prepared. Measure the rendered text nodes so
 * that path still restores the clicked UTF-16 character instead of column 0.
 */
export function resolveLineCaretCharacter(input: {
  readonly lineElement: HTMLElement;
  readonly clientX: number;
  readonly clientY?: number;
}): number {
  const { lineElement, clientX, clientY } = input;
  const walker = lineElement.ownerDocument.createTreeWalker(lineElement, 4);
  const range = lineElement.ownerDocument.createRange();
  let character = 0;
  let textNode = walker.nextNode();

  while (textNode !== null) {
    const text = textNode.nodeValue ?? "";
    if (
      text.length > 0 &&
      (clientY !== undefined ||
        !isNodeEntirelyLeftOfClick(range, textNode, text, clientX))
    ) {
      const offset = resolveOffsetWithinNode(range, textNode, text, input);
      if (offset !== null) return character + offset;
    }
    character += text.length;
    textNode = walker.nextNode();
  }

  return character;
}

// Measures the whole node before walking it one UTF-16 code unit at a time -
// a long line (a minified bundle, say) can carry thousands of characters
// across many highlighted-token text nodes, and most of them sit entirely
// left of the click. Skip those in one measurement instead of one Range +
// getBoundingClientRect per character.
function isNodeEntirelyLeftOfClick(
  range: Range,
  textNode: Node,
  text: string,
  clientX: number,
): boolean {
  range.setStart(textNode, 0);
  range.setEnd(textNode, text.length);
  const bounds = range.getBoundingClientRect();
  return (bounds.width > 0 || bounds.height > 0) && clientX > bounds.right;
}

function resolveOffsetWithinNode(
  range: Range,
  textNode: Node,
  text: string,
  { clientX, clientY }: { readonly clientX: number; readonly clientY?: number },
): number | null {
  for (let offset = 0; offset < text.length; offset += 1) {
    range.setStart(textNode, offset);
    range.setEnd(textNode, offset + 1);
    const bounds = range.getBoundingClientRect();
    if (bounds.width > 0 || bounds.height > 0) {
      if (clientY !== undefined) {
        if (bounds.bottom <= clientY) continue;
        if (bounds.top > clientY) return offset;
      }
      const midpoint = bounds.left + bounds.width / 2;
      if (clientX <= midpoint) return offset;
    }
  }
  return null;
}
