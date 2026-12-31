import { createContext } from "react";
import type { PageFindAdapter } from "./page-find-adapter";

/** What a tile that shows a page gives the surface the page is in. */
export interface TilePageFind {
  readonly adapter: PageFindAdapter;
  /** Where the find bar is drawn; `null` is its usual place over the tile. */
  readonly setBarHost: (host: HTMLElement | null) => void;
}

/**
 * `null` outside a tile of its own: a page shown in a chat belongs to the
 * chat's search.
 */
export const TilePageFindContext = createContext<TilePageFind | null>(null);
