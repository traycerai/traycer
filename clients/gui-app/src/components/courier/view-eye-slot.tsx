import { createContext, useCallback, useState, type ReactNode } from "react";

/**
 * The eye open to its words, in the eye's own em: "Detailed view" in the
 * widest interface font, a monospace one, so the rule holds for every font
 * and scales with the interface font size.
 */
const EYE_WITH_WORDS_EM = 10;
/**
 * Free width beyond that the slot needs before the words open, and the
 * smaller margin it keeps them at: a row resized around the threshold does
 * not flip between words and tooltip.
 */
const ROOM_TO_OPEN_PX = 16;
const ROOM_TO_KEEP_PX = 4;

/** Whether the eye has room to open to its words; outside a slot it has. */
export const ViewEyeRoomContext = createContext(true);

/**
 * The eye's place at the right end of a row: everything the row's left group
 * leaves free, the eye right-aligned in it. Never narrower than the eye at
 * rest, its smallest content, so the left group gives way before the eye
 * does. It tells the eye whether its words fit in it; opening them inside it
 * moves nothing on its left.
 */
export function ViewEyeSlot(props: {
  readonly children: ReactNode;
}): ReactNode {
  // `null` until first measured: the first answer has no open words to keep.
  const [roomy, setRoomy] = useState<boolean | null>(null);
  // A callback ref, so the observer always follows the element on screen.
  const measure = useCallback((slot: HTMLDivElement | null) => {
    if (slot === null) return;
    const observer = new ResizeObserver(() => {
      const em = Number.parseFloat(getComputedStyle(slot).fontSize);
      const free = slot.clientWidth - EYE_WITH_WORDS_EM * em;
      setRoomy((before) =>
        viewEyeRoomy({ free, roomyBefore: before === true }),
      );
    });
    observer.observe(slot);
    return () => {
      observer.disconnect();
    };
  }, []);
  return (
    <div
      ref={measure}
      className="flex flex-1 items-center justify-end text-ui-sm"
    >
      <ViewEyeRoomContext value={roomy === true}>
        {props.children}
      </ViewEyeRoomContext>
    </div>
  );
}

/**
 * Whether the eye's words fit: `free` is the slot's width less the eye open
 * to its words, `roomyBefore` the last answer.
 */
export function viewEyeRoomy(input: {
  readonly free: number;
  readonly roomyBefore: boolean;
}): boolean {
  return input.free >= (input.roomyBefore ? ROOM_TO_KEEP_PX : ROOM_TO_OPEN_PX);
}
