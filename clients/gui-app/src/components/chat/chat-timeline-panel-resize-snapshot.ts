/**
 * Keeps a divider drag from laying out the rows nobody sees. Pure DOM, no
 * React and no LegendList API surface - `chat-timeline.tsx` calls these from a
 * `registerPanelResizeParticipant` capture/clear pair (see
 * `lib/layout/panel-resizing-class.ts`), once per drag.
 *
 * A row out of view keeps the width it had when the drag began. Its own layout
 * containment and an unchanged width let the engine reuse the row's layout at
 * every pointer move, and its height, which LegendList has measured, stays the
 * same. One reflow on release brings it to the final width.
 *
 * The row must stay drawn: a row holds size containers (`@container`, a diff),
 * and Chromium 156 stops the page when `content-visibility` skips a box that
 * holds one (`content-visibility-source.test.ts`).
 */
const MESSAGE_ROW_SELECTOR = "[data-message-id][data-row-key]";

function messageRows(scrollableNode: HTMLElement): HTMLElement[] {
  return [
    ...scrollableNode.querySelectorAll<HTMLElement>(MESSAGE_ROW_SELECTOR),
  ];
}

/**
 * One-shot, bounded geometry walk over `scrollableNode`'s OWN mounted rows -
 * never the whole document, so each mounted `ChatTimeline` only ever holds its
 * own rows. A row is on screen when its rect vertically intersects the
 * scrollable node's own viewport rect, boundary-inclusive (a row straddling
 * the edge counts, so a reader never sees a row at an old width). Rows are
 * always full-width within the scroller, so only the vertical axis matters.
 *
 * Every read comes before the first write, so the walk costs one layout.
 *
 * Self-healing: widths an earlier drag left behind are taken off first. The
 * registry isolates a participant's `clear` failure rather than letting it
 * block the drag lifecycle, so a width can outlive its drag.
 */
export function holdOffscreenRowWidths(scrollableNode: HTMLElement): void {
  releaseRowWidths(scrollableNode);
  const viewport = scrollableNode.getBoundingClientRect();
  const offscreen = messageRows(scrollableNode).flatMap((row) => {
    const rect = row.getBoundingClientRect();
    return rect.bottom >= viewport.top && rect.top <= viewport.bottom
      ? []
      : [{ row, width: getComputedStyle(row).width }];
  });
  for (const { row, width } of offscreen) {
    row.style.width = width;
  }
}

/** Gives every row of this scrollable node the list's width again. */
export function releaseRowWidths(scrollableNode: HTMLElement): void {
  for (const row of messageRows(scrollableNode)) {
    row.style.removeProperty("width");
  }
}
