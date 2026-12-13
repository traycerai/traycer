import type { MouseEvent } from "react";

/**
 * A mouse press on the bordered box around an answer, outside the typing line
 * itself, focuses the line: the box's padding is part of the field. A press
 * inside the line is left to the browser, so selecting text still works.
 */
export function focusAnswerOnFramePress(event: MouseEvent<HTMLElement>): void {
  if (event.button !== 0 || !(event.target instanceof Element)) return;
  if (event.target.closest('[role="textbox"]') !== null) return;
  const line = event.currentTarget.querySelector('[role="textbox"]');
  if (!(line instanceof HTMLElement) || line.getAttribute("aria-disabled")) {
    return;
  }
  event.preventDefault();
  line.focus();
}
