import { createContext, use, useLayoutEffect } from "react";

/**
 * Asks the phone's tile to give what it shows the whole screen, over the
 * app's header and the bar that names the tile. The tile does so only where it
 * is alone on a phone's screen. `null` where no phone tile draws the content.
 */
export const TileScreenContext = createContext<
  ((wanted: boolean) => void) | null
>(null);

/** Asks for the whole screen for as long as `wanted`. */
export function useWholeScreen(wanted: boolean): void {
  const ask = use(TileScreenContext);
  // Before paint, so the content is not seen at its smaller size first.
  useLayoutEffect(() => {
    if (!wanted || ask === null) return undefined;
    ask(true);
    return () => ask(false);
  }, [wanted, ask]);
}
