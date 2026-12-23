import { useEffect, useState, type RefObject } from "react";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

/** The tabs whose own boxes are not fully visible in this pane's scroller. */
export function useHiddenTileTabs(
  tabs: readonly EpicCanvasTileRef[],
  scrollerRef: RefObject<HTMLDivElement | null>,
  rowRef: RefObject<HTMLDivElement | null>,
  getTabElement: (id: string) => HTMLElement | undefined,
): readonly string[] {
  const [hidden, setHidden] = useState<readonly string[]>([]);
  useEffect(() => {
    const scroller = scrollerRef.current;
    const row = rowRef.current;
    if (scroller === null || row === null) return;
    const update = () => {
      const viewport = scroller.getBoundingClientRect();
      const next = tabs.flatMap((tab) => {
        const element = getTabElement(tab.instanceId);
        if (element === undefined) return [];
        const bounds = element.getBoundingClientRect();
        return bounds.left < viewport.left - 1 ||
          bounds.right > viewport.right + 1
          ? [tab.instanceId]
          : [];
      });
      setHidden((previous) =>
        previous.length === next.length &&
        previous.every((id, index) => id === next[index])
          ? previous
          : next,
      );
    };
    const observer = new ResizeObserver(update);
    observer.observe(scroller);
    observer.observe(row);
    for (const tab of tabs) {
      const element = getTabElement(tab.instanceId);
      if (element !== undefined) observer.observe(element);
    }
    scroller.addEventListener("scroll", update, { passive: true });
    update();
    return () => {
      observer.disconnect();
      scroller.removeEventListener("scroll", update);
    };
  }, [tabs, scrollerRef, rowRef, getTabElement]);
  return hidden;
}
