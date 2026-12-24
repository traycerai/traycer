import { createContext, useContext } from "react";
import { useMobileHeaderActive } from "@/components/layout/header/use-mobile-header-active";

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
 * The size of an icon button in the list's top row: in the phone shell the
 * sidebar button's (`icon-touch`), whose row and the header's draw the same
 * buttons in the same places; in the drawer 34px, the row's whole line, so a
 * finger can take it; elsewhere the button's own.
 */
export function useTaskListTopButtonClass(): string | undefined {
  const phoneShell = useMobileHeaderActive();
  const inDrawer = useContext(TaskListInDrawerContext);
  if (phoneShell) return "size-10";
  return inDrawer ? "size-8.5" : undefined;
}
