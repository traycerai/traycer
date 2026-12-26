import { createContext } from "react";

/**
 * The place in a phone tile's own bar, beside its name, for the few controls
 * of a tile that needs no row of its own. `null` where no bar has one.
 */
export const TileBarSlotContext = createContext<HTMLElement | null>(null);
