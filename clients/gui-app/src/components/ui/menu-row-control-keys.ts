import type { KeyboardEvent as ReactKeyboardEvent } from "react";

/** Keys that send focus from a control beside a menu's row back to the row; all but ArrowLeft then move on from it. */
const ROW_RETURN_KEYS = new Set([
  "ArrowLeft",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
]);

/** The keys of a second control at the end of a menu's row, reached from the row by ArrowRight. */
export function returnToMenuRow(
  event: ReactKeyboardEvent<HTMLElement>,
  row: HTMLElement | null,
): void {
  const { key } = event;
  if (!ROW_RETURN_KEYS.has(key)) return;
  event.preventDefault();
  event.stopPropagation();
  if (row === null) return;
  row.focus();
  // The menu moves between rows only from a row, so the row takes the key.
  if (key !== "ArrowLeft")
    row.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
}
