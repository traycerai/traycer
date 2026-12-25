import type { SyntheticEvent } from "react";
import { SIDE_FIXED_ROW_ICON_CLASS } from "./side-strip-tokens";

/**
 * What an expanded fixed row (Home, Tracy) lines its icon and label up with:
 * the nav rows above the phone's open tabs, or the task rows of the list below
 * it.
 */
export type SideFixedRowAlign = "nav-rows" | "task-rows";

/**
 * The icon's room on the expanded row, whose own 8px padding comes first.
 * Under the nav rows its label stands where theirs do, after a 16px icon and a
 * 16px space. Over the task list it is a fixed row's (`SIDE_FIXED_ROW_ICON_CLASS`).
 */
export const FIXED_ROW_ICON_CLASS: Readonly<Record<SideFixedRowAlign, string>> =
  {
    "nav-rows": "size-4 me-4",
    "task-rows": SIDE_FIXED_ROW_ICON_CLASS,
  };

/**
 * A touch held until a fixed row's menu opens ends, as it lifts, in a mouse
 * press and a click on the row. Both are the hold's: the press would move focus
 * to the row, which closes the menu, and the click would open it. The menu is the
 * shared region menu, which keeps its own open state, so the row reads it from
 * the trigger around it. A pointer's own press closes the menu before either.
 */
export function swallowWhileMenuOpen(
  event: SyntheticEvent<HTMLDivElement>,
): void {
  const trigger = event.currentTarget.closest(
    '[data-slot="context-menu-trigger"]',
  );
  if (trigger?.getAttribute("data-state") !== "open") return;
  event.preventDefault();
  event.stopPropagation();
}
