import { createContext } from "react";
import type { TileKindId } from "@/stores/epics/canvas/tile-kinds";

/** What a tile gives a document viewer in it, for the tile's find bar. */
export interface TileDocumentFind {
  readonly tileKind: TileKindId;
  /** The viewer's toolbar, which the bar is drawn below. */
  readonly setToolbar: (toolbar: HTMLElement | null) => void;
}

export const TileDocumentFindContext = createContext<TileDocumentFind | null>(
  null,
);
