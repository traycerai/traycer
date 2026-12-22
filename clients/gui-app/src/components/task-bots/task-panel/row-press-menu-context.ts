import { createContext, use } from "react";

/**
 * Whether the list's bot and thread rows open their menu on a long press and
 * draw no "…": on a touch device. Read once by the list and by the rows drawn,
 * whose elements outlive a change of it.
 */
export const RowPressMenuContext = createContext(false);

export function useRowPressOpensMenu(): boolean {
  return use(RowPressMenuContext);
}
