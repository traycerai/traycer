import { useRef, type MouseEvent } from "react";

/** How far a press may move and still be a click, not a drag. */
export const CLICK_SLOP_PX = 4;

/**
 * A button's press handlers that act on a click as a chat mention does: a
 * press takes no focus, so a tap selects no message for its actions, while a
 * key still reaches it; a drag that starts on it acts on nothing, even one
 * released on it; a key's click has no press; a middle click acts once.
 */
export function useClickNotDrag(
  act: (event: MouseEvent<HTMLButtonElement>) => void,
): {
  readonly onMouseDown: (event: MouseEvent<HTMLButtonElement>) => void;
  readonly onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  readonly onAuxClick: (event: MouseEvent<HTMLButtonElement>) => void;
} {
  const press = useRef<{ readonly x: number; readonly y: number } | null>(null);
  const click = (event: MouseEvent<HTMLButtonElement>): void => {
    // A key's click (no pointer, `detail` 0) skips any press a drag released
    // elsewhere left behind.
    const start = event.detail === 0 ? null : press.current;
    press.current = null;
    if (
      start !== null &&
      (Math.abs(event.clientX - start.x) > CLICK_SLOP_PX ||
        Math.abs(event.clientY - start.y) > CLICK_SLOP_PX)
    ) {
      return;
    }
    act(event);
  };
  return {
    onMouseDown: (event) => {
      press.current = { x: event.clientX, y: event.clientY };
      event.preventDefault();
    },
    onClick: click,
    onAuxClick: (event) => {
      if (event.button === 1) click(event);
    },
  };
}
