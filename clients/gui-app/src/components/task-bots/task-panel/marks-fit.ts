import { useLayoutEffect, useState, type RefObject } from "react";

/**
 * How much of the marks the space they have holds: everything, everything
 * but the resting time, or the labels as their glyphs alone.
 */
export type MarksFit = "full" | "no-time" | "glyphs";

/**
 * Which of the three ways fits the marks' own width, and the least width they
 * hold (the word and the glyphs). Read again whenever the marks or what they
 * say change size. Where nothing is laid out (no ResizeObserver, or a width of
 * zero), everything is drawn.
 */
/**
 * How the marks fit: which way they are drawn, the least width they hold
 * (the word and the glyphs), and the width they take drawn in full; both
 * widths `null` until they are laid out.
 */
export interface MarksRead {
  readonly fit: MarksFit;
  readonly minWidth: number | null;
  readonly fullWidth: number | null;
}

const UNREAD: MarksRead = { fit: "full", minWidth: null, fullWidth: null };

export function useMarksFit(
  boxRef: RefObject<HTMLSpanElement | null>,
  measureRef: RefObject<HTMLSpanElement | null>,
  contentKey: string,
  /**
   * A mark drawn ahead of the measured lines and never cut, whose own width
   * (and the marks' gap after it) each line adds; `null` where the lines
   * hold everything.
   */
  leadRef: RefObject<HTMLSpanElement | null> | null,
): MarksRead {
  const [read, setRead] = useState<MarksRead>(UNREAD);
  useLayoutEffect(() => {
    const box = boxRef.current;
    const measure = measureRef.current;
    if (
      box === null ||
      measure === null ||
      typeof ResizeObserver === "undefined"
    ) {
      return undefined;
    }
    const lead = leadRef?.current ?? null;
    const update = (): void => {
      const leadWidth = lead === null ? 0 : lead.offsetWidth + columnGapOf(box);
      const widths = Array.from(measure.children, (line) =>
        line instanceof HTMLElement ? line.offsetWidth + leadWidth : 0,
      );
      const full = widths.at(0) ?? 0;
      // Nothing measured yet: the lines are not laid out.
      if (full - leadWidth <= 0) return;
      const fit = marksFitFor(box.clientWidth, full, widths.at(1) ?? 0);
      const minWidth = widths.at(2) ?? null;
      setRead((previous) =>
        previous.fit === fit &&
        previous.minWidth === minWidth &&
        previous.fullWidth === full
          ? previous
          : { fit, minWidth, fullWidth: full },
      );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(box);
    observer.observe(measure);
    if (lead !== null) observer.observe(lead);
    return () => {
      observer.disconnect();
    };
  }, [boxRef, measureRef, contentKey, leadRef]);
  return read;
}

/** The marks' own gap between items, in pixels; 0 where it is not set. */
function columnGapOf(element: HTMLElement): number {
  const gap = Number.parseFloat(getComputedStyle(element).columnGap);
  return Number.isNaN(gap) ? 0 : gap;
}

function marksFitFor(width: number, full: number, noTime: number): MarksFit {
  if (width >= full) return "full";
  if (width >= noTime) return "no-time";
  return "glyphs";
}

/** The name's floor beside the marks: 6rem, or the name's own width. */
const NAME_FLOOR_REM = 6;

/**
 * The least of 6rem and the full width of `ref`'s text, read again whenever
 * the element changes size; `null` until it is laid out.
 */
export function useNameFloor(
  ref: RefObject<HTMLSpanElement | null>,
  title: string,
): number | null {
  const [floor, setFloor] = useState<number | null>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null || typeof ResizeObserver === "undefined") {
      return undefined;
    }
    const update = (): void => {
      const natural = element.scrollWidth;
      if (natural === 0) return;
      const rem = Number.parseFloat(
        getComputedStyle(document.documentElement).fontSize,
      );
      const next = Math.min(natural, NAME_FLOOR_REM * rem);
      setFloor((previous) => (previous === next ? previous : next));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [ref, title]);
  return floor;
}
