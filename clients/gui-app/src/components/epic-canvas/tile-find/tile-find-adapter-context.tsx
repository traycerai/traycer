import { createContext, use, useEffect } from "react";
import { useTileFindStore, type TileFindAdapter } from "@/stores/tile-find";

export interface TileFindContextValue {
  readonly tileInstanceId: string;
  readonly registerAdapter: (adapter: TileFindAdapter) => () => void;
}

export const TileFindContext = createContext<TileFindContextValue | null>(null);

export function useRegisterTileFindAdapter(adapter: TileFindAdapter): void {
  const context = use(TileFindContext);
  useEffect(() => {
    if (context === null) return undefined;
    return context.registerAdapter(adapter);
  }, [adapter, context]);
}

/**
 * Has `open` answer Find on this tile in place of the app's bar. It gets the
 * words typed into the bar if that was up first, else "". An `open` that does
 * nothing keeps Find silent; `null` leaves the tile to the bar.
 */
export function useRegisterTileFindOpener(
  open: ((typedWords: string) => void) | null,
): void {
  const tileInstanceId = use(TileFindContext)?.tileInstanceId;
  const registerFindOpener = useTileFindStore(
    (state) => state.registerFindOpener,
  );
  useEffect(() => {
    if (tileInstanceId === undefined || open === null) return undefined;
    registerFindOpener(tileInstanceId, open);
    return () => registerFindOpener(tileInstanceId, null);
  }, [open, registerFindOpener, tileInstanceId]);
}
