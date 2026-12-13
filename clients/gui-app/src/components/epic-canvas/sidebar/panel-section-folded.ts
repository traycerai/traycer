import { createContext } from "react";

/**
 * Whether the section whose header draws this is folded, so its body is not
 * drawn. A control that belongs to the body's list steps aside with it.
 */
export const PanelSectionFoldedContext = createContext(false);
