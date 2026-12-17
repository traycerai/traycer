import { createContext } from "react";

/**
 * Whether the row menu around this content is open. Radix keeps a closing
 * menu's content mounted while it animates out, so mounted content is not
 * an open menu. Each row menu root provides it.
 */
export const RowMenuOpenContext = createContext(false);
