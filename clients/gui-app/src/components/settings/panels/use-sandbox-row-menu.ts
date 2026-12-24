import { useCallback, useRef, useState, type RefObject } from "react";
import { hasPrimaryFocusIntent } from "@/lib/focus/primary-focus-coordinator";

export interface SandboxRowMenuState {
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
  /** The button that folds the row out. */
  readonly rowRef: RefObject<HTMLButtonElement | null>;
  readonly focusRow: () => void;
  /** An action is about to run from the fold-out rather than the menu. */
  readonly startFromRow: () => void;
  /**
   * For a dialog the row opened. A menu item is gone by then, so focus goes to
   * "⋯"; from the fold-out it goes to the row, whose fix may be gone too.
   */
  readonly returnFocus: (event: Event) => void;
}

/**
 * A row's "⋯" menu, held above the drawn row: the row's dialogs return focus
 * to it, and it closes in the commit that shows what was chosen from it.
 */
export function useSandboxRowMenu(): SandboxRowMenuState {
  const [open, setOpenState] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const rowRef = useRef<HTMLButtonElement | null>(null);
  const startedFromRow = useRef(false);
  const setOpen = useCallback((next: boolean): void => {
    if (next) startedFromRow.current = false;
    setOpenState(next);
  }, []);
  const startFromRow = useCallback((): void => {
    startedFromRow.current = true;
  }, []);
  const focusRow = useCallback((): void => {
    rowRef.current?.focus({ preventScroll: true });
  }, []);
  const returnFocus = useCallback((event: Event): void => {
    const active = document.activeElement;
    const target = startedFromRow.current ? rowRef.current : triggerRef.current;
    if (
      target === null ||
      (active !== null && active !== document.body) ||
      hasPrimaryFocusIntent(() => true)
    ) {
      return;
    }
    event.preventDefault();
    target.focus({ preventScroll: true });
  }, []);
  return {
    open,
    setOpen,
    triggerRef,
    rowRef,
    focusRow,
    startFromRow,
    returnFocus,
  };
}
