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

// A modifier or initializer may change while the name survives. A new
// sibling can share both, so compare the name before the rest of the line.
interface Line {
  readonly text: string;
  readonly name: string | undefined;
  readonly tail: string;
}

function lineParts(raw: string): Line {
  const line = raw.trim();
  const head = line.split(/[:=(]/, 1)[0];
  const name =
    head === line ? undefined : head.match(/[\p{ID_Continue}$-]+/gu)?.at(-1);
  return { text: line, name, tail: line.slice(head.length) };
}

const commentStart = /^(?:\/\/|\/\*|#)/;

function similarity(a: Line, b: Line): number {
  const left = a.text;
  const right = b.text;
  if (left === right) return 4;
  if (commentStart.test(left) !== commentStart.test(right)) return 0;
  if (a.name !== b.name) return a.tail.length > 1 && a.tail === b.tail ? 1 : 0;
  const limit = Math.min(left.length, right.length);
  let prefix = 0;
  while (prefix < limit && left[prefix] === right[prefix]) prefix++;
  if (a.name !== undefined)
    return 2 + (2 * prefix) / (left.length + right.length);
  return prefix >= 6 ? prefix / limit : 0;
}

interface Alignment {
  readonly score: number;
  readonly distance: number;
  readonly nearest: Anchor | undefined;
}

function better(a: Alignment, b: Alignment): Alignment {
  if (a.score !== b.score) return a.score > b.score ? a : b;
  return a.distance <= b.distance ? a : b;
}

// Weighted ordered alignment. Each prefix can skip either final row or
// pair them. Keep only two rows of scores and the pair nearest the click.
function align(
  original: readonly Line[],
  lines: readonly Line[],
  clicked: number,
): Anchor | undefined {
  const empty: Alignment = { score: 0, distance: 0, nearest: undefined };
  let prev = Array.from({ length: lines.length + 1 }, () => empty);
  for (const [i, left] of original.entries()) {
    const next = [empty];
    for (const [j, right] of lines.entries()) {
      const skip = better(prev[j + 1], next[j]);
      const score = similarity(left, right);
      const prior = prev[j];
      const nearest = prior.nearest;
      next.push(
        score === 0
          ? skip
          : better(skip, {
              score: prior.score + score,
              distance: prior.distance + Math.abs(i - j),
              nearest:
                nearest === undefined ||
                Math.abs(i - clicked) <= Math.abs(nearest.index - clicked)
                  ? { index: i, match: j }
                  : nearest,
            }),
      );
    }
    prev = next;
  }
  return prev[lines.length].nearest;
}

function replacementRow(
  rows: DisplayedRows,
  lines: readonly string[],
  { before, after }: Anchors,
  lineNumber: number,
): number {
  const start = before ? before.match + 1 : 0;
  const end = after ? after.match : lines.length;
  if (start === end) return Math.min(end, lines.length - 1);
  const first = before ? before.index + 1 : 0;
  const last = after ? after.index : rows.lines.length;
  const index = rows.index - first;
  const m = last - first;
  const n = end - start;
  const clicked = rows.lines[rows.index];
  // A partial hunk can hide earlier copies. Don't count from the top when
  // there's no preceding boundary and the original row still matches.
  if (!before && lineNumber <= end && lines[lineNumber - 1] === clicked)
    return lineNumber - 1;
  // Cap the entire matrix, including long, narrow changes.
  const pair =
    m * n <= 4096
      ? align(
          rows.lines.slice(first, last).map(lineParts),
          lines.slice(start, end).map(lineParts),
          index,
        )
      : undefined;
  if (pair?.index === index) return start + pair.match;
  // Skipped rows may still have an exact copy inside the interval.
  const boundaryShift = before ? 0 : n - m;
  const shift = pair ? pair.match - pair.index : boundaryShift;
  const offset = index + (m === n ? 0 : shift);
  const target = Math.max(start, Math.min(start + offset, end - 1));
  return nearestCopy(lines, clicked, { start, end }, target);
}

function nearestCopy(
  lines: readonly string[],
  clicked: string,
  { start, end }: { start: number; end: number },
  target: number,
): number {
  const left = lines.lastIndexOf(clicked, target);
  const right = lines.indexOf(clicked, target);
  if (right < 0 || right >= end) return left >= start ? left : target;
  return left >= start && target - left <= right - target ? left : right;
}

function mapClickedRow(
  rows: DisplayedRows,
  lineNumber: number,
  text: string,
): number {
  // Git numbers the displayed patch by LF. Pierre's document also starts
  // a new row on a lone CR, including in a file with mixed line endings.
  const lines = text.split(/\r\n|\r|\n/);
  const original = rows.lines.map((line) => line.replace(/\r\n?$|\n$/, ""));
  const positions = indexMatches(original, lines, lineNumber - 1);
  const direct = positions.get(original[rows.index]);
  if (direct?.unique && direct.closest !== undefined) return direct.closest + 1;
  const anchors = findAnchors(original, rows.index, positions);
  const { before, after, nearest } = anchors;
  if (nearest === undefined) return Math.min(lineNumber, lines.length);
  if (!before && !after) return nearest.match + 1;
  if (before && after && before.match > after.match) {
    // Keep the click between neighbors that exchanged places.
    const origin = lineNumber - 1 - rows.index;
    return before.match === origin + after.index &&
      after.match === origin + before.index
      ? lineNumber
      : nearest.match + 1;
  }

  const displayed = { lines: original, index: rows.index };
  return replacementRow(displayed, lines, anchors, lineNumber) + 1;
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
