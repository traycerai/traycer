import { useCallback, useState, type ReactNode } from "react";
import {
  ViewEyeRoomContext,
  viewEyeRoomy,
} from "@/components/courier/view-eye-room";

/**
 * The eye open to its words, in the eye's own em: "Detailed view" in the
 * widest interface font, a monospace one, so the rule holds for every font
 * and scales with the interface font size.
 */
const EYE_WITH_WORDS_EM = 10;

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
