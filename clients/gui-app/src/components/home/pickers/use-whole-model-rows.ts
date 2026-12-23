import {
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
  type RefCallback,
} from "react";
import type { VirtuosoHandle } from "react-virtuoso";
import {
  wholeRowsAround,
  type WholeRows,
} from "@/components/home/pickers/whole-model-rows";

/** Where the view's height was last fitted: its opening, or an end reached since. */
type FittedAt = "opening" | "start" | "end";

interface WholeModelRowsView {
  /** For the element that holds the list and has all the room there is. */
  readonly boxRef: RefCallback<HTMLDivElement>;
  readonly scrollerRef: (scroller: HTMLElement | Window | null) => void;
  /** `false` until the room is known, which is when the list may mount. */
  readonly measured: boolean;
  /** The rows it shows, `null` where they take all the room there is. */
  readonly whole: WholeRows | null;
  readonly onStartReached: (reached: boolean) => void;
  readonly onEndReached: (reached: boolean) => void;
}

const MOVES = ["wheel", "touchmove", "pointerdown"] as const;

/**
 * Fits the model list's view to whole rows where it rests: as it opens, and at
 * either end. The list stays mounted through all of it, with the row the person
 * is on in view.
 */
export function useWholeModelRows(input: {
  readonly heights: ReadonlyArray<number>;
  /** The row it opens on. */
  readonly opensAt: number;
  /** The row the keyboard is on. */
  readonly active: number;
  readonly listRef: RefObject<VirtuosoHandle | null>;
}): WholeModelRowsView {
  const { active, heights, listRef } = input;
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [room, setRoom] = useState<number | null>(null);
  const [opening] = useState({ row: input.opensAt, active });
  const [fittedAt, setFittedAt] = useState<FittedAt>("opening");
  const scroller = useRef<HTMLElement | null>(null);
  const atEnd = useRef(false);
  /** The person moved in the list, with either; it holds for the list's life. */
  const moved = useRef(false);
  useLayoutEffect(() => {
    if (box === null) return undefined;
    const measure = (): void => setRoom(box.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    const onMove = (): void => {
      moved.current = true;
    };
    for (const move of MOVES) {
      box.addEventListener(move, onMove, { passive: true });
    }
    return () => {
      observer.disconnect();
      for (const move of MOVES) box.removeEventListener(move, onMove);
    };
  }, [box]);

  const lastRow = heights.length - 1;
  const fittedRow = {
    opening: Math.min(opening.row, lastRow),
    start: 0,
    end: lastRow,
  }[fittedAt];
  const whole =
    room === null || heights.length === 0
      ? null
      : wholeRowsAround(heights, fittedRow, room);
  const height = whole?.height ?? room;
  const first = whole?.first ?? null;

  useLayoutEffect(() => {
    if (active !== opening.active) moved.current = true;
  }, [active, opening]);

  const shownHeight = useRef<number | null>(null);
  useLayoutEffect(() => {
    const before = shownHeight.current;
    shownHeight.current = height;
    const view = scroller.current;
    if (view === null || height === null || before === null) return;
    if (before === height) return;
    if (!moved.current) {
      // Still as it opened: a popover being placed grows into its room.
      if (first !== null)
        listRef.current?.scrollToIndex({ index: first, align: "start" });
      return;
    }
    const start = heights.slice(0, active).reduce((sum, row) => sum + row, 0);
    const end = start + (heights[active] ?? 0);
    const wasShown =
      start >= view.scrollTop - 1 && end <= view.scrollTop + before + 1;
    if (atEnd.current) view.scrollTop = view.scrollHeight;
    if (!wasShown) return;
    if (start < view.scrollTop) view.scrollTop = start;
    else if (end > view.scrollTop + height + 1) view.scrollTop = end - height;
  }, [active, first, height, heights, listRef]);

  return {
    boxRef: setBox,
    scrollerRef: (next) => {
      scroller.current = next instanceof HTMLElement ? next : null;
    },
    measured: room !== null,
    whole,
    onStartReached: (reached) => {
      if (!reached) return;
      atEnd.current = false;
      if (moved.current) setFittedAt("start");
    },
    onEndReached: (reached) => {
      atEnd.current = reached;
      if (reached && moved.current) setFittedAt("end");
    },
  };
}
