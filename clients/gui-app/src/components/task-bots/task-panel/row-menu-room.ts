/**
 * Room at a row's end for its "…", while the "…" shows: always in the phone's
 * drawer with a mouse, never on touch, which draws none.
 */
export function rowMenuRoom(
  pressOpensMenu: boolean,
  inDrawer: boolean,
): string | null {
  if (pressOpensMenu) return null;
  if (inDrawer) return "pe-10";
  return "group-hover/tree-item:pe-8 group-focus-within/tree-item:pe-8 group-has-[[data-row-menu-trigger][aria-expanded=true]]/tree-item:pe-8";
}

/** On a row's time label that gives its slot to the row's "…" while that shows. */
export const YIELDS_TO_ROW_MENU_CLASS =
  "group-hover/tree-item:hidden group-focus-within/tree-item:hidden group-has-[[data-row-menu-trigger][aria-expanded=true]]/tree-item:hidden";

/**
 * {@link YIELDS_TO_ROW_MENU_CLASS} for a time label a row's button is
 * described by: out of sight, and still read with the row.
 */
export const YIELDS_TO_ROW_MENU_READ_CLASS =
  "group-hover/tree-item:sr-only group-focus-within/tree-item:sr-only group-has-[[data-row-menu-trigger][aria-expanded=true]]/tree-item:sr-only";
