import { useState } from "react";
import { focusOpenTab } from "./focus-open-tab";

/**
 * Where a window over the page gives the keyboard as it closes
 * (`onCloseAutoFocus`): back to what opened it, or to the page's open tab when
 * the window's own press took that away. The Settings window behind would
 * otherwise take it as a whole. `opener` is what opened it, for a window opened
 * from a menu, which is gone by then. Null for what has the keyboard as the
 * window opens: call it in the window itself. `rowKey` is the table's row the
 * window is about, which can be another element by then, as after a save that
 * put it first; null for none.
 */
export function useFocusAfterClose(
  opener: HTMLElement | null,
  rowKey: string | null,
): (event: Event) => void {
  const [openedBy] = useState(
    () => opener ?? controlOf(document.activeElement),
  );
  const [page] = useState(() => openedBy?.closest("[data-slot=tabs]") ?? null);
  return (event) => {
    const button =
      page !== null && openedBy !== null && openedBy.isConnected
        ? openedBy
        : openerOfRow(rowKey);
    if (button === null && page === null) return;
    event.preventDefault();
    if (button === null) focusOpenTab(page);
    else button.focus();
  };
}

function openerOfRow(rowKey: string | null): HTMLElement | null {
  return rowKey === null
    ? null
    : document.querySelector<HTMLElement>(
        `[data-row-key="${CSS.escape(rowKey)}"]`,
      );
}

/** `focused`, or the select whose list it was picked from: the list is gone when a window that this opened closes. */
export function controlOf(focused: Element | null): HTMLElement | null {
  const list = focused?.closest("[role=listbox]") ?? null;
  const control =
    list === null
      ? focused
      : document.querySelector(`[aria-controls="${CSS.escape(list.id)}"]`);
  return control instanceof HTMLElement ? control : null;
}
