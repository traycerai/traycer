import { useState } from "react";
import { focusOpenTab } from "./focus-open-tab";

/**
 * Where a window over the page gives the keyboard as it closes
 * (`onCloseAutoFocus`): back to what opened it, or to the page's open tab when
 * the window's own press took that away. The Settings window behind would
 * otherwise take it as a whole. `opener` is what opened it, for a window opened
 * from a menu, which is gone by then. Null for what has the keyboard as the
 * window opens: call it in the window itself.
 */
export function useFocusAfterClose(
  opener: HTMLElement | null,
): (event: Event) => void {
  const [openedBy] = useState(() => opener ?? pressed(document.activeElement));
  const [page] = useState(() => openedBy?.closest("[data-slot=tabs]") ?? null);
  return (event) => {
    if (page === null || !(openedBy instanceof HTMLElement)) return;
    event.preventDefault();
    if (openedBy.isConnected) openedBy.focus();
    else focusOpenTab(page);
  };
}

/** `focused`, or the select whose list it was picked from: the list is gone when the window closes. */
function pressed(focused: Element | null): Element | null {
  const list = focused?.closest("[role=listbox]") ?? null;
  return list === null
    ? focused
    : document.querySelector(`[aria-controls="${CSS.escape(list.id)}"]`);
}
