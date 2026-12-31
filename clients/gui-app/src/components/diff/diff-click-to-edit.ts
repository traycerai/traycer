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

function uniqueMatches(
  original: readonly string[],
  lines: readonly string[],
): Map<string, number | "missing" | "duplicate"> {
  // Only lines unique on both sides can anchor the replacement. Index the
  // displayed hunk and scan the seed once, even for a full rewrite.
  const positions = new Map<string, number | "missing" | "duplicate">();
  for (const line of original) {
    if (line.trim() !== "")
      positions.set(line, positions.has(line) ? "duplicate" : "missing");
  }
  for (const [index, line] of lines.entries()) {
    const position = positions.get(line);
    if (position !== undefined)
      positions.set(line, position === "missing" ? index : "duplicate");
  }
  return positions;
}

function mapClickedRow(
  rows: DisplayedRows,
  lineNumber: number,
  text: string,
): number {
  const lines = text.split(/\r?\n/);
  const fallback = Math.min(lineNumber, lines.length);
  const original = rows.lines.map((line) => line.replace(/\r?\n$/, ""));
  const positions = uniqueMatches(original, lines);
  const clicked = positions.get(original[rows.index]);
  if (typeof clicked === "number") return clicked + 1;
  let before: { index: number; match: number } | undefined;
  let after: { index: number; match: number } | undefined;
  for (const [index, line] of original.entries()) {
    const match = positions.get(line);
    if (typeof match !== "number") continue;
    if (index < rows.index) before = { index, match };
    else if (index > rows.index) {
      after = { index, match };
      break;
    }
  }
  // Without an ordered match, retain the click's coordinates. A lone
  // following anchor measures the offset backwards through a partial hunk.
  if (before === undefined) {
    if (after === undefined) return fallback;
    return Math.max(1, after.match - (after.index - rows.index) + 1);
  }
  if (after !== undefined && before.match >= after.match) return fallback;
  // Keep the offset within the changed block. A deleted row lands on the
  // following line, or the last available row at the end of the document.
  const target = before.match + rows.index - before.index;
  return Math.min(target, after?.match ?? lines.length - 1) + 1;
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
