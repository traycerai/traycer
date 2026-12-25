import { useEffect, type RefObject } from "react";

/**
 * Leaves Escape to the key handler of the list at `root`. Radix dismisses on
 * document capture, before that handler runs, so an enclosing popover, sheet
 * or dialog would close instead. An overlay portalled out of the list keeps
 * its own Escape.
 */
export function useOwnEscapeKey(root: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const node = root.current;
    const view = node?.ownerDocument.defaultView;
    if (!node || !view) return;
    const protectEscape = (event: KeyboardEvent): void => {
      if (
        event.key !== "Escape" ||
        !(event.target instanceof Node) ||
        !node.contains(event.target)
      )
        return;
      if (event.isComposing) event.stopPropagation();
      else event.preventDefault();
    };
    view.addEventListener("keydown", protectEscape, true);
    return () => view.removeEventListener("keydown", protectEscape, true);
  }, [root]);
}
