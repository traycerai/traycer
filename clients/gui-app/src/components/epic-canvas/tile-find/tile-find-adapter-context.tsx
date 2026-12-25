import { createContext, use, useEffect } from "react";
import { useTileFindStore, type TileFindAdapter } from "@/stores/tile-find";

export interface TileFindContextValue {
  readonly tileInstanceId: string;
  readonly registerAdapter: (adapter: TileFindAdapter) => () => void;
}

export const TileFindContext = createContext<TileFindContextValue | null>(null);

/** `null` leaves the tile without a search of its own. */
export function useRegisterTileFindAdapter(
  adapter: TileFindAdapter | null,
): void {
  const context = use(TileFindContext);
  useEffect(() => {
    if (context === null || adapter === null) return undefined;
    return context.registerAdapter(adapter);
  }, [adapter, context]);
}

/** While `silent`, Find does nothing on this tile and an open bar is closed. */
export function useSilenceTileFind(silent: boolean): void {
  const tileInstanceId = use(TileFindContext)?.tileInstanceId;
  const setFindSilent = useTileFindStore((state) => state.setFindSilent);
  useEffect(() => {
    if (tileInstanceId === undefined || !silent) return undefined;
    setFindSilent(tileInstanceId, true);
    return () => setFindSilent(tileInstanceId, false);
  }, [setFindSilent, silent, tileInstanceId]);
}
