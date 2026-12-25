import { createContext } from "react";
import type { TileKindId } from "@/stores/epics/canvas/tile-kinds";
import type { PageFindAdapter } from "./page-find-adapter";

/** What a tile that shows a page or a document gives the surface that is in. */
export interface TilePageFind {
  readonly tileKind: TileKindId;
  /** `undefined` where a document's viewer brings its own once it can search. */
  readonly adapter: PageFindAdapter | undefined;
  /** Where the find bar is drawn; `null` is its usual place over the tile. */
  readonly setBarHost: (host: HTMLElement | null) => void;
}

/**
 * `null` outside a tile of its own: a page shown in a chat belongs to the
 * chat's search.
 */
export const TilePageFindContext = createContext<TilePageFind | null>(null);
