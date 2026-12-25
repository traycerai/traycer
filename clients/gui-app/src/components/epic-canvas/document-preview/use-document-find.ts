import { use, useEffect, useMemo } from "react";
import {
  createPageFindAdapter,
  type SearchablePage,
} from "@/components/epic-canvas/tile-find/page-find-adapter";
import {
  TileFindContext,
  useRegisterTileFindAdapter,
} from "@/components/epic-canvas/tile-find/tile-find-adapter-context";
import { TileDocumentFindContext } from "@/components/epic-canvas/tile-find/tile-document-find-context";
import { useTileFindStore } from "@/stores/tile-find";

/**
 * Puts a viewer's own finder behind the tile's find bar, and gives the viewer's
 * search button that bar to open and close. `searchable` is `null` until the
 * document can be searched: words typed before that wait for it.
 */
export function useDocumentFind(
  searchable: SearchablePage | null,
  searchSupported: boolean,
): {
  readonly searchOpen: boolean;
  readonly toggleSearch: () => void;
} {
  const tileInstanceId = use(TileFindContext)?.tileInstanceId;
  const tileKind = use(TileDocumentFindContext)?.tileKind;
  // One per document, so an open search starts over in the next one.
  const adapter = useMemo(
    () =>
      searchSupported && tileInstanceId !== undefined && tileKind !== undefined
        ? createPageFindAdapter({ tileInstanceId, tileKind })
        : null,
    [searchSupported, tileInstanceId, tileKind],
  );
  useRegisterTileFindAdapter(adapter);
  useEffect(() => {
    if (adapter === null || searchable === null) return undefined;
    return adapter.showPage(searchable, "document", null);
  }, [adapter, searchable]);

  const searchOpen = useTileFindStore(
    (state) =>
      tileInstanceId !== undefined &&
      state.uiByTileInstanceId[tileInstanceId]?.isOpen === true,
  );
  const toggleSearch = (): void => {
    if (tileInstanceId === undefined) return;
    const { close, openForTile } = useTileFindStore.getState();
    if (searchOpen) close(tileInstanceId);
    else openForTile(tileInstanceId);
  };
  return { searchOpen, toggleSearch };
}
