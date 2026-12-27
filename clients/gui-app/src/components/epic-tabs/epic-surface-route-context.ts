import { createContext, use } from "react";
import type { EpicFocusSearch } from "@/routes/epic-route-search";

/**
 * Whether this task surface is the active one: focused, with the page address
 * naming it, or its Send still under way on the draft's page.
 *
 * Handed down by `EpicSurfaceRoute` and read where it is used, never at the
 * top of the surface: every task switch changes it, and a reader draws with
 * everything below it.
 */
export const EpicSurfaceActiveContext = createContext(false);

/** The focused tab is the destination, but its route has not committed yet. */
export const EpicSurfaceArrivingContext = createContext(false);

/**
 * What the page address asks of this task surface, `null` while it names
 * another page. A reader draws at every step the address takes to or from it.
 */
export const EpicSurfaceAddressContext = createContext<EpicFocusSearch | null>(
  null,
);

export function useEpicSurfaceActive(): boolean {
  return use(EpicSurfaceActiveContext);
}

export function useEpicSurfaceAddress(): EpicFocusSearch | null {
  return use(EpicSurfaceAddressContext);
}
