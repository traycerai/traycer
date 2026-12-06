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

/**
 * The size of an icon button in the list's top row: in the drawer 34px, the
 * row's whole line, so a finger can take it; elsewhere the button's own.
 */
export function useTaskListTopButtonClass(): string | undefined {
  return useContext(TaskListInDrawerContext) ? "size-8.5" : undefined;
}
