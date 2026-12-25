import { createContext, useContext, type ReactNode } from "react";

/**
 * The close of the phone's drawer the panel is drawn in, which the panel's own
 * close uses there; `null` in the desktop's column. In the drawer nothing has
 * a hover, so what a row reveals on hover elsewhere is drawn on it.
 */
export const TaskPanelDrawerContext = createContext<(() => void) | null>(null);

export function useTaskPanelDrawerClose(): (() => void) | null {
  return useContext(TaskPanelDrawerContext);
}

/**
 * Closes the phone's drawer and runs `then` once it is gone, for what the
 * drawer would cover or whose focus it would take on its way out; `null` in
 * the desktop's column. `then` does not run if the drawer opens again first.
 */
export const TaskPanelDrawerCloseThenContext = createContext<
  ((then: () => void) => void) | null
>(null);

export function useTaskPanelDrawerCloseThen():
  | ((then: () => void) => void)
  | null {
  return useContext(TaskPanelDrawerCloseThenContext);
}

/**
 * What the task's menu offers for the chat it stands with: the tile behind the
 * phone's drawer, whose header has no menu of its own, or the assistant's one
 * chat. `null` in the desktop's column, where the eye floating over a chat's
 * conversation switches its view.
 */
export const TaskPanelDrawerFrontItemsContext = createContext<ReactNode>(null);

export function useTaskPanelDrawerFrontItems(): ReactNode {
  return useContext(TaskPanelDrawerFrontItemsContext);
}
