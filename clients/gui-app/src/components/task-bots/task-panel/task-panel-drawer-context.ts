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
 * What the drawer's menu offers for the tile behind the drawer, the phone's
 * header having no menu of its own; `null` in the desktop's column, where the
 * eye floating over a chat's conversation switches its view.
 */
export const TaskPanelDrawerFrontItemsContext = createContext<ReactNode>(null);

export function useTaskPanelDrawerFrontItems(): ReactNode {
  return useContext(TaskPanelDrawerFrontItemsContext);
}
