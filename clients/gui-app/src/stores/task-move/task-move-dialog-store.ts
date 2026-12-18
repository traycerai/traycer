import { create } from "zustand";

/** The task and the team the overview dialog moves it to. */
export interface TaskMoveDialogTarget {
  readonly taskId: string;
  /** `null`: the dialog reads the open task's title itself. */
  readonly taskTitle: string | null;
  readonly environmentId: string;
  readonly teamName: string;
}

/** A move the overview started; the moving dialog shows it. */
export interface StartedTaskMove {
  readonly taskId: string;
  readonly moveId: string;
  readonly teamName: string;
}

interface TaskMoveDialogState {
  /** The overview dialog's subject; `null` is closed. */
  readonly target: TaskMoveDialogTarget | null;
  /**
   * The move the overview started: what the moving dialog, mounted beside
   * the overview in `TaskMoveDialogHost`, shows.
   */
  readonly started: StartedTaskMove | null;
  readonly openOverview: (target: TaskMoveDialogTarget) => void;
  readonly closeOverview: () => void;
  readonly showStarted: (started: StartedTaskMove) => void;
}

/**
 * The overview opens from the Sharing panel ("Move here"), the task menu
 * ("Move to…") and the line on a lent task, and is mounted once, app-wide.
 */
export const useTaskMoveDialogStore = create<TaskMoveDialogState>((set) => ({
  target: null,
  started: null,
  openOverview: (target) => set({ target }),
  closeOverview: () => set({ target: null }),
  showStarted: (started) => set({ target: null, started }),
}));
