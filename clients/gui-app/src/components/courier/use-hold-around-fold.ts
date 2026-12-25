import { useLayoutEffect, useRef, type RefObject } from "react";
import { OUTSIDE_FOLD_END_PX } from "@/components/courier/new-fold-lines";
import { scrollParent } from "@/components/courier/scroll-parent";
import type { OutsideFoldEdges } from "@/stores/chats/transcript-list-rows";

/** What an open fold last added to a row. */
interface DrawnFold {
  readonly rowKey: string;
  /** The height of the line over it, `null` for the line of a closed fold. */
  readonly line: number | null;
  /** Whether a rule closed the fold under it. */
  readonly ended: boolean;
}

interface FoldRefs {
  readonly rowRef: RefObject<HTMLDivElement | null>;
  readonly lineRef: RefObject<HTMLDivElement | null>;
}

/**
 * Keeps a row on the screen where the reader has it as a fold's line is drawn
 * above it and leaves it open. The list holds only what crosses the view's top
 * edge, so a line that comes in below that edge would push the row down: the
 * view moves on by the line's height, less the rule it takes the place of.
 */
export function useHoldAroundFold(
  rowKey: string,
  fold: OutsideFoldEdges | null,
): FoldRefs {
  const rowRef = useRef<HTMLDivElement | null>(null);
  const lineRef = useRef<HTMLDivElement | null>(null);
  const drawnRef = useRef<DrawnFold | null>(null);
  const closed = fold?.head?.open === false;
  const lined = fold?.head?.open === true;
  const ended = fold?.end === true;
  const endsAtLine = fold?.endsAtLine === true;
  useLayoutEffect(() => {
    const before = drawnRef.current;
    const line = closed ? null : heightOf(lineRef.current);
    drawnRef.current = { rowKey, line, ended };
    const row = rowRef.current;
    // The list draws other rows with the same component.
    if (row === null || before?.rowKey !== rowKey) return;
    const arrived = lined && before.line === 0 ? (line ?? 0) : 0;
    const replaced = endsAtLine && before.ended ? OUTSIDE_FOLD_END_PX : 0;
    if (arrived === 0 && replaced === 0) return;
    const scroller = scrollParent(row);
    if (scroller === null) return;
    const viewTop = scroller.getBoundingClientRect().top;
    const box = row.getBoundingClientRect();
    scroller.scrollTop +=
      (box.top >= viewTop ? arrived : 0) -
      (box.bottom >= viewTop ? replaced : 0);
  }, [closed, ended, endsAtLine, lined, rowKey]);
  return { rowRef, lineRef };
}

function heightOf(element: HTMLElement | null): number {
  return element?.getBoundingClientRect().height ?? 0;
}
