import { createContext, useContext } from "react";

/**
 * The close of the phone's drawer the panel is drawn in, which the panel's own
 * close uses there; `null` in the desktop's column. In the drawer nothing has
 * a hover, so what a row reveals on hover elsewhere is drawn on it.
 */
export const TaskPanelDrawerContext = createContext<(() => void) | null>(null);

export function useTaskPanelDrawerClose(): (() => void) | null {
  return useContext(TaskPanelDrawerContext);
}
