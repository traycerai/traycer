/**
 * The first client rect of a range is its first selected line; the whole-
 * selection bounding box is the fallback when the range exposes no line rects.
 * Used only when no transcript viewport is available to clip against.
 */
export function firstLineRect(range: Range): DOMRect {
  const rects = range.getClientRects();
  return rects.length > 0 ? rects[0] : range.getBoundingClientRect();
}

/** The 4 edges `rectsIntersect` needs - real `DOMRect`s satisfy this
 *  structurally, as does a synthesized bottom-overlay-clamped viewport rect
 *  (see `chatBottomOverlayClampedRect`) that isn't a real `DOMRect` instance. */
export interface QuoteViewportEdges {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

/**
 * The first selected line that is still visible inside `viewport` (the
 * transcript scroll container's rect, clamped to exclude the composer/queue
 * dock overlaying its bottom), or `null` when the whole selection has
 * scrolled out of view. When the selection start scrolls off the top, this
 * becomes the topmost still-visible line, so the popover "rides" the visible
 * portion instead of floating detached over app chrome.
 */
export function firstVisibleLineRect(
  range: Range,
  viewport: QuoteViewportEdges,
): DOMRect | null {
  return (
    Array.from(range.getClientRects()).find((rect) =>
      rectsIntersect(rect, viewport),
    ) ?? null
  );
}

/** Between the bubble and the words it stands beside or above. */
export const QUOTE_BUBBLE_GAP_PX = 6;

/**
 * The bubble stands above the words, except in a table with room beside them:
 * the line above a cell's is another row, which the bubble would cover.
 */
export function quotePlacement(args: {
  readonly range: Range;
  readonly anchor: DOMRect;
  readonly bubbleWidth: number;
  /** Where the pane ends: the room beside the words of a row's last cell. */
  readonly paneRight: number;
}): "right" | "top-start" {
  const { startContainer } = args.range;
  const element =
    startContainer instanceof Element
      ? startContainer
      : startContainer.parentElement;
  const cell = element?.closest("td, th") ?? null;
  if (cell === null) return "top-start";
  const roomEnd =
    cell.nextElementSibling === null
      ? args.paneRight
      : cell.getBoundingClientRect().right;
  return roomEnd - args.anchor.right >= args.bubbleWidth + QUOTE_BUBBLE_GAP_PX
    ? "right"
    : "top-start";
}

function rectsIntersect(a: DOMRect, b: QuoteViewportEdges): boolean {
  return (
    a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
  );
}
