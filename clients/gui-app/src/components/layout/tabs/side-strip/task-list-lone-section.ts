import { create } from "zustand";
import type { TaskListNewTarget } from "./task-list-section-new";

/**
 * The task list's only section while it draws exactly one, `null` while it
 * draws none or several. The list publishes it; with one section it draws no
 * heading, and the row of the environment switcher draws that section's "+"
 * instead.
 */
export const useTaskListLoneSectionStore = create<{
  readonly section: TaskListNewTarget | null;
}>(() => ({ section: null }));
