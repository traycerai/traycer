import type { ReactNode } from "react";
import type * as DropdownMenu from "@/components/ui/dropdown-menu";

// A sweep reads every row's "⋯" at every step. Opening one costs more than
// drawing the row, so while `flat` is on a menu's items are drawn in the row
// that owns them, and one plain read finds them with the row's buttons.
export const menus = { flat: false };

export function withFlatMenus(actual: typeof DropdownMenu) {
  return {
    ...actual,
    DropdownMenuContent: (
      props: Parameters<typeof DropdownMenu.DropdownMenuContent>[0],
    ): ReactNode =>
      menus.flat ? (
        <>{props.children}</>
      ) : (
        <actual.DropdownMenuContent {...props} />
      ),
    DropdownMenuItem: (
      props: Parameters<typeof DropdownMenu.DropdownMenuItem>[0],
    ): ReactNode =>
      menus.flat ? (
        <button type="button" role="menuitem">
          {props.children}
        </button>
      ) : (
        <actual.DropdownMenuItem {...props} />
      ),
  };
}
