import type { FileDiffMetadata } from "@pierre/diffs";
import type { Editor } from "@pierre/diffs/edit";

interface DisplayedRows {
  readonly lines: readonly string[];
  readonly index: number;
  readonly patch?: FileDiffMetadata;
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

// A partial patch stores hunks back to back. Snapshot its arrays before
// an expansion can replace them with a newer version of the file.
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
    lines: file.additionLines,
    index: hunk.additionLineIndex + lineNumber - hunk.additionStart,
    patch: { ...file },
  };
}

// The index can change outside the visible hunks between display and
// activation. Check the patch's Git blob ID before filling those gaps.
async function matchesBase(contents: string, oid: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const bytes = encoder.encode(contents);
  const header = encoder.encode(`blob ${bytes.length}\0`);
  const blob = new Uint8Array(header.length + bytes.length);
  blob.set(header);
  blob.set(bytes, header.length);
  // Object identity is optional for editing. Fall back to the clicked
  // coordinates if the browser cannot compute the Git object ID.
  const hash = await crypto.subtle.digest("SHA-1", blob).catch(() => null);
  if (hash === null) return false;
  return Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, "0"),
  )
    .join("")
    .startsWith(oid);
}

// Fill gaps between the displayed hunks from their verified base.
// A hunk alone cannot establish uniqueness even for its context.
export async function completeDiffCaret(
  caret: DiffEditCaret,
  base: string,
): Promise<DiffEditCaret> {
  const patch = caret.rows?.patch;
  if (!patch?.prevObjectId || !(await matchesBase(base, patch.prevObjectId)))
    return caret;
  const old = base === "" ? [] : base.split(/(?<=\n)/);
  const lines: string[] = [];
  let cursor = 0;
  for (const h of patch.hunks) {
    const start = h.deletionStart - (h.deletionCount ? 1 : 0);
    const target = h.additionStart - (h.additionCount ? 1 : 0);
    if (
      start < cursor ||
      start + h.deletionCount > old.length ||
      lines.length + start - cursor !== target
    )
      return caret;
    while (cursor < start) lines.push(old[cursor++]);
    // The blob ID identifies the base. With git diff -w, even the
    // deletion side's context can carry the worktree's indentation.
    cursor += h.deletionCount;
    for (let i = 0; i < h.additionCount; i++)
      lines.push(patch.additionLines[h.additionLineIndex + i]);
  }
  while (cursor < old.length) lines.push(old[cursor++]);
  return { ...caret, rows: { lines, index: caret.lineNumber - 1 } };
}

// An index is useful as a boundary only when the line occurs once on
// each side. Ignore whitespace so reindentation can preserve a boundary.
function uniqueRows(lines: readonly string[]): Map<string, number> {
  const positions = new Map<string, number>();
  for (const [index, line] of lines.entries())
    positions.set(line, positions.has(line) ? -1 : index);
  return positions;
}

function mapClickedRow(
  rows: DisplayedRows,
  lineNumber: number,
  text: string,
): number {
  // Git counts LF rows. The editor also treats a lone CR as a line break.
  const lines = text.split(/\r\n|\r|\n/);
  const clicked = rows.lines[rows.index].replace(/\r?\n$/, "");
  const match = lines.indexOf(clicked);
  const fallback =
    clicked.trim() !== "" &&
    match !== -1 &&
    match === lines.lastIndexOf(clicked)
      ? match + 1
      : Math.min(lineNumber, lines.length);

  if (rows.patch) return fallback;
  return anchoredRow(rows.lines, lines, rows.index, fallback - 1) + 1;
}

// Count collisions ignoring whitespace, but require internal spaces to
// agree before moving. ".card .title" and ".card.title" are different.
function anchoredRow(
  original: readonly string[],
  current: readonly string[],
  clicked: number,
  fallback: number,
): number {
  const key = (line: string) => line.replace(/\s+/g, "");
  const keys = original.map(key);
  const oldRows = uniqueRows(keys);
  const newRows = uniqueRows(current.map(key));
  let before: { index: number; shift: number } | undefined;
  for (const [index, line] of keys.entries()) {
    if (oldRows.get(line) !== index) continue;
    const target = newRows.get(line);
    if (target === undefined || target < 0) continue;
    if (original[index].trim() !== current[target].trim()) continue;
    if (index === clicked) return target;
    if (line === "") continue;
    // Two unchanged rows with the same displacement bound a gap of
    // unchanged size. A single neighbor cannot establish that shift.
    const shift = target - index;
    if (index < clicked) {
      before = { index, shift };
      continue;
    }
    if (before?.shift !== shift) return fallback;
    const row = clicked + shift;
    // A deletion and an insertion can cancel out. Don't move off a
    // matching copy onto different text just because the gap still fits.
    if (current[row].trim() === original[clicked].trim()) return row;
    if (current[fallback].trim() === original[clicked].trim()) return fallback;
    // Different text can only be pinned by two immediate neighbors.
    return index - before.index === 2 ? row : fallback;
  }
  return fallback;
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
