import { useLayoutEffect, useRef, useState, type RefObject } from "react";

/**
 * How much of the marks the space they have holds: everything, everything
 * but the resting time, or the labels as their glyphs alone.
 */
export type MarksFit = "full" | "no-time" | "glyphs";

/**
 * How the marks fit: which way they are drawn, and the least width they hold
 * (the word and the glyphs), `null` until they are laid out.
 */
export interface MarksRead {
  readonly fit: MarksFit;
  readonly minWidth: number | null;
}

/**
 * Room beside the marks that a neighbour gives up for them: a name's width
 * above its floor. `target` finds, from the marks' box, the element whose
 * size changes it, and `read` says how many pixels it would give.
 */
export interface MarksSlack {
  readonly target: (box: HTMLElement) => HTMLElement | null;
  readonly read: (target: HTMLElement) => number;
}

const UNREAD: MarksRead = { fit: "full", minWidth: null };

/**
 * Which of the three ways fits the room the marks have (their own width, and
 * any `slack` a neighbour would give up), and the least width they hold (the
 * word and the glyphs). Read again whenever the marks, what they say or the
 * neighbour change size. Where nothing is laid out (no ResizeObserver, or a
 * width of zero), everything is drawn.
 */
export function useMarksFit(
  parts: {
    readonly boxRef: RefObject<HTMLSpanElement | null>;
    readonly measureRef: RefObject<HTMLSpanElement | null>;
    /**
     * A mark drawn ahead of the measured lines and never cut, whose own
     * width (and the marks' gap after it) each line adds; `null` where the
     * lines hold everything.
     */
    readonly leadRef: RefObject<HTMLSpanElement | null> | null;
    /**
     * Room a neighbour gives up for the marks drawn in full; `null` where
     * the marks' own width is all their room.
     */
    readonly slack: MarksSlack | null;
  },
  contentKey: string,
): MarksRead {
  const [read, setRead] = useState<MarksRead>(UNREAD);
  const { boxRef, measureRef, leadRef, slack } = parts;
  // The fit last drawn, so a neighbour's slack unfolds the marks only with a
  // pixel to spare: their width and its slack are read on either side of a
  // rounding, and must not flip between the two at one width.
  const drawn = useRef<MarksFit>("full");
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
    const neighbour = slack?.target(box) ?? null;
    const update = (): void => {
      const leadWidth = lead === null ? 0 : lead.offsetWidth + columnGapOf(box);
      const widths = Array.from(measure.children, (line) =>
        line instanceof HTMLElement ? line.offsetWidth + leadWidth : 0,
      );
      const full = widths.at(0) ?? 0;
      // Nothing measured yet: the lines are not laid out.
      if (full - leadWidth <= 0) return;
      const given =
        slack === null || neighbour === null
          ? 0
          : Math.max(0, slack.read(neighbour));
      const margin = slack !== null && drawn.current !== "full" ? 1 : 0;
      const fit = marksFitFor(
        box.clientWidth + given - margin,
        full,
        widths.at(1) ?? 0,
      );
      drawn.current = fit;
      const minWidth = widths.at(2) ?? null;
      setRead((previous) =>
        previous.fit === fit && previous.minWidth === minWidth
          ? previous
          : { fit, minWidth },
      );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(box);
    observer.observe(measure);
    if (lead !== null) observer.observe(lead);
    if (neighbour !== null) observer.observe(neighbour);
    return () => {
      observer.disconnect();
    };
  }, [boxRef, measureRef, contentKey, leadRef, slack]);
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

/** The floor of a name whose full text is `natural` pixels wide. */
export function nameFloorFor(natural: number): number {
  const rem = Number.parseFloat(
    getComputedStyle(document.documentElement).fontSize,
  );
  return Math.min(natural, NAME_FLOOR_REM * rem);
}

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
      const next = nameFloorFor(natural);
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
