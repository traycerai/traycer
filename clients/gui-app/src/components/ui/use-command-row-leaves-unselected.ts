import { useLayoutEffect, type RefObject } from "react";

/**
 * For a cmdk list whose own state says which row is highlighted.
 *
 * When the row cmdk marks selected unmounts, cmdk selects its first row and
 * reports that through `onValueChange`, over the row the list had already
 * moved its highlight to. A leaving row is therefore never marked selected; a
 * remount restores the mark cmdk set.
 *
 * `rowRef` is the element of a cmdk `Command.Item` rendered BELOW the caller:
 * React runs a parent's cleanup before its children's, so this one lands
 * before cmdk reads the mark.
 */
export function useCommandRowLeavesUnselected(
  rowRef: RefObject<HTMLElement | null>,
  enabled: boolean,
): void {
  useLayoutEffect(() => {
    if (!enabled) return;
    const node = rowRef.current;
    if (node?.getAttribute("data-selected") === "true") {
      node.setAttribute("aria-selected", "true");
    }
    return () => node?.setAttribute("aria-selected", "false");
  }, [enabled, rowRef]);
}
