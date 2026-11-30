import { useEffect } from "react";

/**
 * Chips (images, files, mentions, slash commands) are `select-none`, so the
 * browser neither paints a selection over them nor copies their label. Two
 * document-wide listeners make a chip behave like the text around it, in a
 * prompt box and in a sent message alike:
 *
 * - a chip the live selection covers is marked `data-chip-selected`, which
 *   `index.css` tints with the colour selected text gets, and the mark follows
 *   the selection the way the text highlight does;
 * - while a copy runs, chips are laid out inline. A chip is a flex row, and the
 *   browser's copy turns every flex item into a line of its own, which left a
 *   line break wherever a chip was. The flex layout returns in the next frame,
 *   before anything is painted.
 *
 * What a sent message's chip copies as comes from its clipboard twin
 * (`ComposerChipClipboardTwin`); a prompt box writes its own clipboard.
 */

export const COMPOSER_CHIP_SELECTOR = "[data-composer-chip]";
export const CHIP_CLIPBOARD_TWIN_SELECTOR = "[data-composer-chip-twin]";
const CHIP_SELECTED_ATTRIBUTE = "data-chip-selected";
const CHIPS_INLINE_ATTRIBUTE = "data-chips-inline";

let retainCount = 0;
let markedChips = new Set<Element>();

/** Keeps the listeners installed while any surface that draws chips is mounted. */
export function useComposerChipSelection(): void {
  useEffect(() => retainComposerChipSelection(), []);
}

function retainComposerChipSelection(): () => void {
  retainCount += 1;
  if (retainCount === 1) {
    document.addEventListener("selectionchange", markChipsInSelection);
    document.addEventListener("copy", layOutChipsInlineForCopy);
  }
  return () => {
    retainCount -= 1;
    if (retainCount > 0) return;
    document.removeEventListener("selectionchange", markChipsInSelection);
    document.removeEventListener("copy", layOutChipsInlineForCopy);
    markChips(new Set());
  };
}

function markChipsInSelection(): void {
  const selection = document.getSelection();
  markChips(
    selection === null || selection.isCollapsed
      ? new Set()
      : chipsCoveredBy(selection),
  );
}

function chipsCoveredBy(selection: Selection): Set<Element> {
  const covered = new Set<Element>();
  for (let index = 0; index < selection.rangeCount; index += 1) {
    const range = rangeWithWholeChips(selection.getRangeAt(index));
    const scope = elementOf(range.commonAncestorContainer);
    if (scope === null) continue;
    for (const chip of scope.querySelectorAll(COMPOSER_CHIP_SELECTOR)) {
      if (rangeCovers(range, chip)) covered.add(chip);
    }
  }
  return covered;
}

/**
 * `range` with each end that falls inside a sent message's chip moved to an
 * edge of the chip, so that the chip is wholly in the range or wholly out of
 * it. The browser puts an end there whenever a selection begins or ends at a
 * chip: the chip's clipboard twin is the only text inside it a selection can
 * reach. An end that leaves all of the twin's text inside the range takes the
 * chip in; any other end leaves it out.
 */
export function rangeWithWholeChips(range: Range): Range {
  const whole = range.cloneRange();
  const start = chipEdgeOf(range.startContainer, range.startOffset, "start");
  const end = chipEdgeOf(range.endContainer, range.endOffset, "end");
  if (start !== null) whole.setStart(start.node, start.offset);
  if (end !== null) whole.setEnd(end.node, end.offset);
  return whole;
}

function chipEdgeOf(
  node: Node,
  offset: number,
  end: "start" | "end",
): { readonly node: Node; readonly offset: number } | null {
  const chip = elementOf(node)?.closest(COMPOSER_CHIP_SELECTOR) ?? null;
  const twinText =
    chip?.querySelector(CHIP_CLIPBOARD_TWIN_SELECTOR)?.firstChild ?? null;
  const parent = chip?.parentNode ?? null;
  if (chip === null || twinText === null || parent === null) return null;
  const point = document.createRange();
  point.setStart(node, offset);
  const twin = document.createRange();
  twin.selectNodeContents(twinText);
  const takesChipIn =
    end === "start"
      ? point.compareBoundaryPoints(Range.START_TO_START, twin) <= 0
      : point.compareBoundaryPoints(Range.END_TO_END, twin) >= 0;
  const before = Array.prototype.indexOf.call(parent.childNodes, chip);
  return {
    node: parent,
    offset: takesChipIn === (end === "start") ? before : before + 1,
  };
}

// Compared by boundary points rather than `Selection.containsNode`, which
// judges Chrome's adjusted selection: a selection set to a whole paragraph
// that opens with a chip is moved to start inside that chip.
function rangeCovers(range: Range, node: Node): boolean {
  const contents = document.createRange();
  contents.selectNodeContents(node);
  return (
    range.compareBoundaryPoints(Range.START_TO_START, contents) <= 0 &&
    range.compareBoundaryPoints(Range.END_TO_END, contents) >= 0
  );
}

function markChips(next: Set<Element>): void {
  for (const chip of markedChips) {
    if (!next.has(chip)) chip.removeAttribute(CHIP_SELECTED_ATTRIBUTE);
  }
  for (const chip of next) chip.setAttribute(CHIP_SELECTED_ATTRIBUTE, "");
  markedChips = next;
}

function layOutChipsInlineForCopy(event: ClipboardEvent): void {
  // Whoever prevented the default writes the clipboard itself (the prompt
  // box's editor, a sent message copying a selection of its own) and lays out
  // what it needs on its own.
  if (event.defaultPrevented) return;
  layOutChipsInlineUntilNextFrame();
}

/**
 * Lays every chip out inline until the next frame, so that text the browser
 * reads off the selection now (its own copy, `Selection.toString()`) keeps
 * each chip on its line.
 */
export function layOutChipsInlineUntilNextFrame(): void {
  const root = document.documentElement;
  if (root.hasAttribute(CHIPS_INLINE_ATTRIBUTE)) return;
  root.setAttribute(CHIPS_INLINE_ATTRIBUTE, "");
  requestAnimationFrame(() => root.removeAttribute(CHIPS_INLINE_ATTRIBUTE));
}

function elementOf(node: Node): Element | null {
  return node instanceof Element ? node : node.parentElement;
}
