import { useState } from "react";
import { focusOpenTab } from "./focus-open-tab";

/**
 * Where a window over the page gives the keyboard as it closes
 * (`onCloseAutoFocus`): back to what opened it, or to the page's open tab when
 * the window's own press took that away. The Settings window behind would
 * otherwise take it as a whole. Call it in the window itself, so that what has
 * the keyboard as it opens is what opened it.
 */
export function useFocusAfterClose(): (event: Event) => void {
  const [openedBy] = useState(() => document.activeElement);
  const [page] = useState(() => openedBy?.closest("[data-slot=tabs]") ?? null);
  return (event) => {
    if (page === null || !(openedBy instanceof HTMLElement)) return;
    event.preventDefault();
    if (openedBy.isConnected) openedBy.focus();
    else focusOpenTab(page);
  };
}
