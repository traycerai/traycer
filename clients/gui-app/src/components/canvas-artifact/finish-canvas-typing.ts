/** The note, board name and page name fields, whose text is an edit once they are left. */
const TYPING =
  "[data-canvas-note-text], [data-canvas-board-handle] input, [data-canvas-page-name]";

/**
 * Leaves the canvas field that is being typed in, so that its text becomes an
 * edit now. Removing a field or closing the app does not reliably do it.
 */
export function finishCanvasTyping(within: Node): void {
  const field = document.activeElement;
  if (
    field instanceof HTMLElement &&
    within.contains(field) &&
    field.matches(TYPING)
  )
    field.blur();
}
