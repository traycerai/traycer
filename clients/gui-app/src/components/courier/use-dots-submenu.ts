import { useCallback, useRef, useState, type RefObject } from "react";
import { useCourierActionLine } from "@/components/courier/use-courier-touch-line";

/**
 * Keeps a submenu of the menu behind a message's three dots in the message's
 * own pane, where it fits there beside that menu; else it opens where the
 * window has the room. `rowRef` is for the row that opens it.
 */
export function useDotsSubmenu(): {
  readonly rowRef: RefObject<HTMLDivElement | null>;
  readonly submenuRef: (submenu: HTMLDivElement | null) => void;
  readonly boundary: Element | undefined;
} {
  const pane = useCourierActionLine().tooltipBoundary;
  const rowRef = useRef<HTMLDivElement>(null);
  const [fits, setFits] = useState(false);
  const submenuRef = useCallback(
    (submenu: HTMLDivElement | null): void => {
      const menu = rowRef.current?.closest("[role=menu]") ?? null;
      if (submenu === null || menu === null || pane === null) return;
      const beside = menu.getBoundingClientRect();
      const around = pane.getBoundingClientRect();
      const room = Math.max(
        beside.left - around.left,
        around.right - beside.right,
      );
      setFits(room >= submenu.offsetWidth);
    },
    [pane],
  );
  return {
    rowRef,
    submenuRef,
    boundary: fits && pane !== null ? pane : undefined,
  };
}
