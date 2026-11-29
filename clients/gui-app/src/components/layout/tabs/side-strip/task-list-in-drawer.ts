import { createContext, useContext } from "react";

/**
 * Whether the task list is drawn in the phone's drawer, where nothing has a
 * hover: a row's mark opens its card, and the card carries what the row shows
 * on hover elsewhere (its close, each bot's new thread).
 */
export const TaskListInDrawerContext = createContext(false);

export function useTaskListInDrawer(): boolean {
  return useContext(TaskListInDrawerContext);
}
