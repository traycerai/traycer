import { useLayoutEffect, useMemo, useState, type RefObject } from "react";
import type { IndexLevelWindow } from "@/stores/epics/artifact-index/artifact-index-session";

const OVERSCAN = 8;
const FIRST_WINDOW: IndexLevelWindow = { start: 0, end: OVERSCAN };

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

/**
 * The rows of `list`, `count` rows of one height, that its scroll area (its
 * closest `areaSelector` ancestor) shows, with {@link OVERSCAN} rows on each
 * side: end exclusive, with `0 ≤ start ≤ end ≤ count`. Measured again as the
 * area scrolls and as the area, the list or the content the area scrolls
 * resizes: content above the list that grows or shrinks moves the list in
 * the area without scrolling it or resizing either.
 */
export function useScrollAreaWindow(
  list: RefObject<HTMLElement | null>,
  count: number,
  {
    selector: areaSelector,
    readErrorRow,
  }: {
    readonly selector: string;
    readonly readErrorRow?: RefObject<HTMLElement | null>;
  },
  onScrollWindow: ((window: IndexLevelWindow | null) => void) | null,
): IndexLevelWindow {
  const [window, setWindow] = useState<IndexLevelWindow>(FIRST_WINDOW);
  useLayoutEffect(() => {
    const element = list.current;
    const area = element?.closest<HTMLElement>(areaSelector);
    if (element === null || area === undefined || area === null) return;
    const update = (scrolling: boolean): void => {
      const measure = element.getBoundingClientRect();
      if (count === 0 || measure.height === 0 || area.clientHeight === 0)
        return;
      // Showing the read error must not change the demand that failed.
      const errorHeight =
        readErrorRow?.current?.getBoundingClientRect().height ?? 0;
      const top = area.getBoundingClientRect().top - measure.top + errorHeight;
      const rowHeight = measure.height / count;
      const start = clamp(Math.floor(top / rowHeight) - OVERSCAN, 0, count);
      const end = clamp(
        Math.ceil((top + area.clientHeight) / rowHeight) + OVERSCAN,
        start,
        count,
      );
      const measured = { start, end };
      if (scrolling) onScrollWindow?.(start === end ? null : measured);
      setWindow((previous) =>
        previous.start === start && previous.end === end ? previous : measured,
      );
    };
    update(false);
    const resize = new ResizeObserver(() => update(false));
    const onScroll = () => update(true);
    resize.observe(area);
    resize.observe(element);
    for (const content of area.children) resize.observe(content);
    area.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      resize.disconnect();
      area.removeEventListener("scroll", onScroll);
    };
  }, [list, count, areaSelector, onScrollWindow, readErrorRow]);
  return useMemo(
    () => ({
      start: Math.min(window.start, count),
      end: Math.min(window.end, count),
    }),
    [window, count],
  );
}
