import {
  createContext,
  use,
  useLayoutEffect,
  useState,
  type ReactNode,
  type RefObject,
} from "react";

/**
 * Free width, beyond the words' own, that the eye needs before it opens to
 * them, and the smaller margin it keeps them at once open: a row resized
 * around the threshold does not flip between words and tooltip.
 */
const ROOM_TO_OPEN_PX = 16;
const ROOM_TO_KEEP_PX = 4;

const ViewEyeSlotContext = createContext<HTMLElement | null>(null);

/**
 * The eye's place at the right end of a row: everything the row's left group
 * leaves free, the eye right-aligned in it. Its width is the row's less the
 * left group's, never the eye's open words: it is never narrower than the eye
 * at rest, its smallest content, so the left group gives way before the eye
 * does, and opening the eye's words inside it moves nothing on its left.
 */
export function ViewEyeSlot(props: {
  readonly children: ReactNode;
}): ReactNode {
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  return (
    <div ref={setSlot} className="flex flex-1 items-center justify-end">
      <ViewEyeSlotContext value={slot}>{props.children}</ViewEyeSlotContext>
    </div>
  );
}

/**
 * Whether the eye's words fit beside it: `free` is the slot's width less the
 * eye at rest, `words` the words' full width, `fitBefore` the last answer.
 */
export function viewEyeWordsFit(input: {
  readonly free: number;
  readonly words: number;
  readonly fitBefore: boolean;
}): boolean {
  const margin = input.fitBefore ? ROOM_TO_KEEP_PX : ROOM_TO_OPEN_PX;
  return input.free - input.words >= margin;
}

/**
 * Whether the eye drawn in a `ViewEyeSlot` has room to open to its words,
 * measured when the slot or the words change size (a narrower pane, another
 * font), never on the pointer's moves. `eye` is the button, `opening` the part
 * of it that opens and clips the words, and `words` the words at full width.
 * Outside a slot nothing beside the eye can move, and its words always open.
 */
export function useViewEyeWordsFit(
  eye: RefObject<HTMLElement | null>,
  opening: RefObject<HTMLElement | null>,
  words: RefObject<HTMLElement | null>,
): boolean {
  const slot = use(ViewEyeSlotContext);
  // `null` until the slot is first measured: the first answer has no open
  // words to keep.
  const [fit, setFit] = useState<boolean | null>(null);
  useLayoutEffect(() => {
    const label = words.current;
    if (slot === null || label === null) return;
    const measure = (): void => {
      const button = eye.current;
      const open = opening.current;
      if (button === null || open === null) return;
      // The eye at rest: its width less whatever of the words is open now.
      const rest = button.offsetWidth - open.offsetWidth;
      const free = slot.clientWidth - rest;
      const full = label.offsetWidth;
      setFit((before) =>
        viewEyeWordsFit({ free, words: full, fitBefore: before === true }),
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(slot);
    observer.observe(label);
    return () => {
      observer.disconnect();
    };
  }, [slot, eye, opening, words]);
  return fit ?? true;
}
