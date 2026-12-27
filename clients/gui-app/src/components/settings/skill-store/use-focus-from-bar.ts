import { useLayoutEffect, useRef, type RefObject } from "react";

/** The box over the table's rows is the first in it. After an action the view stays where it was; after Clear it goes along. */
export function focusBoxOver(
  table: Element | null,
  options: { readonly preventScroll: boolean },
): void {
  table?.querySelector<HTMLElement>("[role=checkbox]")?.focus(options);
}

/** The `data-slot` of a table with the bar of its ticked rows. */
export const TICKABLE_TABLE = "tickable-table";

/**
 * For a window that one of the bar's buttons opens (`onCloseAutoFocus`): back
 * to that button, or to the box over the table where the bar went with the
 * last tick. The Settings window behind would otherwise take the keyboard.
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
      if (opener.current === null)
        focusBoxOver(table.current, { preventScroll: true });
      else opener.current.focus();
    },
  };
}
