import { useCallback, useRef, useState, type RefObject } from "react";
import { hasPrimaryFocusIntent } from "@/lib/focus/primary-focus-coordinator";

interface SandboxRowMenuState {
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
  /** For a dialog the menu opened: its item is gone, so focus goes to "⋯". */
  readonly returnFocus: (event: Event) => void;
}

/**
 * A row's "⋯" menu, held above the drawn row: the row's dialogs return focus
 * to it, and it closes in the commit that shows what was chosen from it.
 */
export function useSandboxRowMenu(): SandboxRowMenuState {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const returnFocus = useCallback((event: Event): void => {
    const active = document.activeElement;
    if (
      triggerRef.current === null ||
      (active !== null && active !== document.body) ||
      hasPrimaryFocusIntent(() => true)
    ) {
      return;
    }
    event.preventDefault();
    triggerRef.current.focus({ preventScroll: true });
  }, []);
  return { open, setOpen, triggerRef, returnFocus };
}
