import { useLayoutEffect, useRef, type RefObject } from "react";

/**
 * Puts the keyboard on the first control of the table: the box over its rows,
 * or the first head where nothing is left to tick. The view goes along after
 * Clear, and after an action where the person works with keys and has to see
 * where they are. A press with the mouse leaves it where it was.
 */
export function focusTable(
  table: Element | null,
  after: "clear" | "action",
): void {
  const first = table?.querySelector<HTMLElement>("button:enabled") ?? null;
  if (first === null) return;
  first.focus({ preventScroll: true });
  if (after === "clear" || first.matches(":focus-visible"))
    first.scrollIntoView({ block: "nearest" });
}

/** The `data-slot` of a table with the bar of its ticked rows. */
export const TICKABLE_TABLE = "tickable-table";

/**
 * For a window or menu that one of the bar's buttons opens (`onCloseAutoFocus`): back
 * to that button, or to the table where the bar went with the last tick. The
 * Settings window behind would otherwise take the keyboard.
 */
export function useFocusFromBar(): {
  /** On the button. */
  readonly opener: RefObject<HTMLButtonElement | null>;
  readonly onCloseAutoFocus: (event: Event) => void;
} {
  const opener = useRef<HTMLButtonElement>(null);
  const table = useRef<Element>(null);
  useLayoutEffect(() => {
    table.current =
      opener.current?.closest(`[data-slot=${TICKABLE_TABLE}]`) ?? null;
  }, []);
  return {
    opener,
    onCloseAutoFocus: (event) => {
      event.preventDefault();
      if (opener.current === null) focusTable(table.current, "action");
      else opener.current.focus();
    },
  };
}
