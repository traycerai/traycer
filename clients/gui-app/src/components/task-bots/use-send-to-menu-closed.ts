import { useRef } from "react";

/**
 * How long a caller waits for the list to leave the screen before going on
 * anyway. The list's exit animation is a tenth of that; the bound only exists
 * for a list whose content was never presented (a pane that lost focus
 * mid-pick), which has no exit to report.
 */
const MENU_CLOSE_WAIT_MS = 500;

export interface SendToMenuClosed {
  /** Wire to `SendToButton.onMenuOpenChange`, wrapping the caller's setter. */
  readonly onOpenChange: (open: boolean) => void;
  /** Wire to `SendToButton.onMenuClosed`. */
  readonly onClosed: () => void;
  /** Resolves once the list is off screen, at once if it never opened. */
  readonly awaitClosed: () => Promise<void>;
}

/**
 * Lets a caller wait for the Send to list to be GONE, not merely closed.
 * `open` flips false the moment a recipient is picked, but the list keeps
 * painting through its exit animation; a window screenshot taken then has the
 * fading list in it. `onClosed` fires from the list's unmount, after that
 * animation.
 */
export function useSendToMenuClosed(
  setOpen: (open: boolean) => void,
): SendToMenuClosed {
  const present = useRef(false);
  const waiter = useRef<(() => void) | null>(null);
  return {
    onOpenChange: (open) => {
      if (open) present.current = true;
      setOpen(open);
    },
    onClosed: () => {
      present.current = false;
      waiter.current?.();
      waiter.current = null;
    },
    awaitClosed: () => {
      if (!present.current) return Promise.resolve();
      return new Promise((resolve) => {
        const timer = window.setTimeout(resolve, MENU_CLOSE_WAIT_MS);
        waiter.current = () => {
          window.clearTimeout(timer);
          resolve();
        };
      });
    },
  };
}
