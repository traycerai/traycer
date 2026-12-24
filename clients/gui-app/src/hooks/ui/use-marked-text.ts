import { useEffect, useRef, type RefObject } from "react";
import { findTextMatches } from "@traycer/protocol/common/find-text";
import { RangeHighlighter } from "@/lib/find-engine/range-highlighter";

/** Marks `query` wherever the text under `rootRef` says it, whatever its case. */
export function useMarkedText(
  rootRef: RefObject<HTMLElement | null>,
  query: string,
): void {
  const highlighterRef = useRef<RangeHighlighter | null>(null);
  // Every commit: the rows it marks change without the query doing so.
  useEffect(() => {
    const root = rootRef.current;
    if (root === null || query === "") {
      highlighterRef.current?.clear();
      return;
    }
    highlighterRef.current ??= new RangeHighlighter();
    highlighterRef.current.paintRanges(root, rangesOf(root, query), null);
  });
  useEffect(
    () => () => {
      highlighterRef.current?.dispose();
      highlighterRef.current = null;
    },
    [],
  );
}

function rangesOf(root: HTMLElement, query: string): Range[] {
  const texts = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const ranges: Range[] = [];
  for (let node = texts.nextNode(); node !== null; node = texts.nextNode()) {
    for (const match of findTextMatches(node.nodeValue ?? "", query, false)) {
      const range = root.ownerDocument.createRange();
      range.setStart(node, match.offset);
      range.setEnd(node, match.offset + match.length);
      ranges.push(range);
    }
  }
  return ranges;
}
