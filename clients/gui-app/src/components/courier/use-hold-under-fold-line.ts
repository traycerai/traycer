import { useLayoutEffect, useRef, type RefObject } from "react";
import { scrollParent } from "@/components/courier/scroll-parent";
import type { OutsideFoldHead } from "@/stores/chats/transcript-list-rows";

/**
 * Keeps a row on the screen where the reader has it as a fold's line, the
 * element `lineRef` holds, is drawn above it and leaves it open. The list holds
 * only what crosses the view's top edge, so a line that comes in below that
 * edge would push the row down: the view moves on by the line's height.
 */
export function useHoldUnderFoldLine(
  rowKey: string,
  head: OutsideFoldHead | null,
): RefObject<HTMLDivElement | null> {
  const lineRef = useRef<HTMLDivElement | null>(null);
  // The list draws other rows with the same component.
  const unlinedRowRef = useRef<string | null>(null);
  const lined = head !== null;
  const open = head?.open === true;
  useLayoutEffect(() => {
    const arrived = open && unlinedRowRef.current === rowKey;
    unlinedRowRef.current = lined ? null : rowKey;
    const line = lineRef.current;
    if (!arrived || line === null) return;
    const scroller = scrollParent(line);
    if (scroller === null) return;
    const box = line.getBoundingClientRect();
    if (box.top < scroller.getBoundingClientRect().top) return;
    scroller.scrollTop += box.height;
  }, [lined, open, rowKey]);
  return lineRef;
}
