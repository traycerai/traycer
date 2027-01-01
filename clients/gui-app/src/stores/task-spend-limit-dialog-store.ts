import { create } from "zustand";

/** The task the limit dialog is open for, and the computer that serves it. */
export interface TaskSpendLimitDialogTarget {
  readonly hostId: string;
  readonly taskId: string;
}

interface TaskSpendLimitDialogState {
  readonly target: TaskSpendLimitDialogTarget | null;
  readonly open: (target: TaskSpendLimitDialogTarget) => void;
  readonly close: () => void;
}

/**
 * A task menu's "Spending limit" item writes its target here and
 * `<TaskSpendLimitDialog>`, mounted once, reads it: the menu closes on the
 * press, so the dialog cannot live inside it.
 */
export const useTaskSpendLimitDialogStore = create<TaskSpendLimitDialogState>(
  (set) => ({
    target: null,
    open: (target) => set({ target }),
    close: () => set({ target: null }),
  }),
);
