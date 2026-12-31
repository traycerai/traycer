import { useRef, type RefObject } from "react";

/**
 * Opens what a menu's entry opens once the menu has closed and its trigger has
 * the focus again. Closing what was opened then gives the focus back to the
 * trigger too: opened from within the menu, it would go to an entry that is
 * gone, and from there to the whole chat.
 */
export function useOpenAfterMenu(): {
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
  readonly openAfterMenu: (open: () => void) => void;
  readonly onCloseAutoFocus: (event: Event) => void;
} {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const chosen = useRef<(() => void) | null>(null);
  return {
    triggerRef,
    openAfterMenu: (open) => {
      chosen.current = open;
    },
    onCloseAutoFocus: (event) => {
      const open = chosen.current;
      if (open === null) return;
      chosen.current = null;
      event.preventDefault();
      triggerRef.current?.focus();
      open();
    },
  };
}
