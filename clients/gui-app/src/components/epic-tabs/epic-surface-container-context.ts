import { createContext } from "react";

/**
 * The positioned root element of an `EpicSurface` (`[data-epic-surface]`),
 * provided so a task-scoped modal drawer (desktop side-by-side view) can
 * portal in front of that task pane alone.
 */
export const EpicSurfaceContainerContext = createContext<HTMLElement | null>(
  null,
);
