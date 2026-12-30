import { scrollParent } from "@/components/courier/scroll-parent";

/** A tall message's actions hold just below the round eye. */
export const SIDE_STICKY =
  "top-[calc(var(--courier-eye-bottom,2rem)_+_0.5rem)]";

/**
 * The column the capsule is sticky in: at the right of the box it is drawn in,
 * which is the bubble's own, and nearly as tall, so the capsule never leaves
 * its own bubble. It stands by the first line of a tall bubble and centred on
 * one too short for that. It takes no pointer and draws nothing of its own.
 */
export const SIDE_RAIL =
  "inset-y-[min(0.4375rem,calc(50%_-_1rem))] left-full ml-1.5";

/** Less than the narrowest thing that can lie over the list, in px. */
const CLEAR_STEP_PX = 16;

/**
 * Whether a click anywhere on `line` lands in `list`, and not on something
 * that lies over it there: the round arrow or eye, the find bar, the message
 * box. Asked of the browser over the whole of the line's box.
 */
function lineIsClear(line: HTMLElement, list: HTMLElement): boolean {
  const box = line.getBoundingClientRect();
  const steps = Math.ceil(box.width / CLEAR_STEP_PX);
  return [box.top + 1, box.top + box.height / 2, box.bottom - 1].every((y) =>
    Array.from(
      { length: steps + 1 },
      (_, step) => box.left + 1 + ((box.width - 2) * step) / steps,
    ).every((x) => list.contains(document.elementFromPoint(x, y))),
  );
}

export function watchSideCapsule(input: {
  readonly line: HTMLElement;
  readonly setPointed: (pointed: boolean) => void;
  readonly setLinePointed: (pointed: boolean) => void;
  readonly isPointed: () => boolean;
}) {
  const { line, setPointed, setLinePointed, isPointed } = input;
  // The list the row scrolls in, found as the pointer enters it.
  let list: HTMLElement | null = null;
  let frame = 0;
  const markLine = (): void => {
    setLinePointed(list === null || lineIsClear(line, list));
  };
  // The list moves under what lies over it while the pointer rests on the row.
  const moved = (): void => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(markLine);
  };
  const sized = new ResizeObserver(moved);
  const enter = (): void => {
    list = scrollParent(line);
    setPointed(true);
    markLine();
    if (list === null) return;
    list.addEventListener("scroll", moved, { passive: true });
    sized.observe(list);
  };
  const leave = (): void => {
    list?.removeEventListener("scroll", moved);
    sized.disconnect();
    cancelAnimationFrame(frame);
    setPointed(false);
  };
  if (isPointed()) enter();
  return { enter, leave, stop: leave, release: null };
}
