import { create } from "zustand";

/** A dialog a task's hover card opens, which must outlive the card closing. */
export type TaskCardDialog =
  | "dashboard"
  | "usage"
  | "sweep"
  | "pending-changes";

export interface TaskCardDialogTarget {
  readonly epicId: string;
  /** The open tab whose session the dialog reads. */
  readonly tabId: string;
  readonly dialog: TaskCardDialog;
}

interface TaskCardDialogState {
  readonly target: TaskCardDialogTarget | null;
  readonly open: (target: TaskCardDialogTarget) => void;
  readonly close: () => void;
}

export const useTaskCardDialogStore = create<TaskCardDialogState>()((set) => ({
  target: null,
  open: (target) => set({ target }),
  close: () => set({ target: null }),
}));
