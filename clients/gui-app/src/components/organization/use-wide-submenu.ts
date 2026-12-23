import { useRef, type RefObject } from "react";

/**
 * A task menu's submenu as wide as its rows, up to the screen. Where the room
 * beside its menu is narrower (a phone, its menu opened mid-screen), it moves
 * back over its menu by what does not fit, rather than squeezing its rows to
 * a few letters a line.
 */
export function useWideSubmenu(): {
  readonly ref: RefObject<HTMLDivElement | null>;
  readonly className: string;
  readonly onFocusOutside: (event: Event) => void;
} {
  const ref = useRef<HTMLDivElement>(null);
  return {
    ref,
    className: WIDE_SUBMENU_CLASS,
    onFocusOutside: (event) => {
      // Moved over its menu, it can open under a resting mouse pointer, which
      // then leaves the row that opened it and hands focus to the menu
      // itself: a pointer on the submenu is not leaving it. Focus moved to
      // one of the menu's rows (the keyboard) still closes it.
      if (
        event.target instanceof HTMLElement &&
        event.target.getAttribute("role") === "menu" &&
        ref.current?.matches(":hover") === true
      ) {
        event.preventDefault();
      }
    },
  };
}

const WIDE_SUBMENU_CLASS =
  "w-max max-w-safe-dvw wrap-anywhere data-[side=left]:translate-x-[max(0px,calc(100%_-_var(--radix-popper-available-width)))] data-[side=right]:translate-x-[min(0px,calc(var(--radix-popper-available-width)_-_100%))]";
