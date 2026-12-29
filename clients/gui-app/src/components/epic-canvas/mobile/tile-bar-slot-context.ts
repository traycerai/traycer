import { createContext } from "react";
import type { MobileTileSlot } from "@/lib/canvas/tile-open/intent";

/**
 * The place in a phone tile's own bar, beside its name, for the few controls
 * of a tile that needs no row of its own. `null` where no bar has one.
 */
export const TileBarSlotContext = createContext<HTMLElement | null>(null);

/**
 * The leading edge of a phone tile's own bar, before its name, for a control
 * such as a single-page artifact's Back button. `null` where no bar has one.
 */
export const TileBarLeadingSlotContext = createContext<HTMLElement | null>(
  null,
);

/** Which phone tile slot this subtree renders in, or `null` outside one. */
export const TileSlotContext = createContext<MobileTileSlot | null>(null);
