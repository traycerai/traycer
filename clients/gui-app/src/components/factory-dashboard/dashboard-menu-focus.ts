import type { FocusEvent } from "react";

/**
 * A menu that opened a field pulls the focus back while it closes, and gives
 * it to the field after. The field has not been left.
 */
export function focusWentToMenu(event: FocusEvent): boolean {
  return (
    event.relatedTarget instanceof Element &&
    event.relatedTarget.closest('[role="menu"]') !== null
  );
}
