import type { MouseEvent } from "react";

// The rich editor's line carries the role; the older card has a native textarea.
const ANSWER_LINE = '[role="textbox"], textarea';

/**
 * A mouse press on the bordered box around an answer, outside the typing line
 * itself, focuses the line: the box's padding is part of the field. A press
 * inside the line is left to the browser, so selecting text still works.
 */
export function focusAnswerOnFramePress(event: MouseEvent<HTMLElement>): void {
  if (event.button !== 0 || !(event.target instanceof Element)) return;
  // Portalled popups (the mention menu and its filter) bubble React mouse
  // events through this frame without living inside its DOM.
  if (!event.currentTarget.contains(event.target)) return;
  if (event.target.closest(ANSWER_LINE) !== null) return;
  // The send arrow acts on its own: the caret, or its absence, stays as it is.
  if (event.target.closest("button") !== null) {
    event.preventDefault();
    return;
  }
  const line = event.currentTarget.querySelector(ANSWER_LINE);
  if (
    !(line instanceof HTMLElement) ||
    line.getAttribute("aria-disabled") ||
    line.matches(":disabled")
  ) {
    return;
  }
  event.preventDefault();
  line.focus();
}
