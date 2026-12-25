import { createContext, useContext } from "react";
import type { Collector } from "../collect";

/**
 * Set around a dialog's footer and a page's header action, whose buttons
 * belong in the navigation bar. A button that can be named declares itself
 * there and draws nothing.
 */
export const BarContext = createContext<Collector | null>(null);

export const useBar = (): Collector | null => useContext(BarContext);
