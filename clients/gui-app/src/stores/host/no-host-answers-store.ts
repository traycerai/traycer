import { useLayoutEffect } from "react";
import { create } from "zustand";

// Written only by the window's own card, in place of drawing itself, so the
// page in front says it exactly when the card does not.
const useNoHostAnswersStore = create<{ readonly leftToPage: boolean }>(() => ({
  leftToPage: false,
}));

/** Whether no host answers and the page in front is the one to say so. */
export function useNoHostAnswersLeftToPage(): boolean {
  return useNoHostAnswersStore((state) => state.leftToPage);
}

export function useLeaveNoHostAnswersToPage(leftToPage: boolean): void {
  useLayoutEffect(() => {
    if (!leftToPage) return undefined;
    useNoHostAnswersStore.setState({ leftToPage: true });
    return () => {
      useNoHostAnswersStore.setState({ leftToPage: false });
    };
  }, [leftToPage]);
}
