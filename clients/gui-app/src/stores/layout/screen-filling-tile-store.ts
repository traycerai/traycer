import { useEffect } from "react";
import { create } from "zustand";

/**
 * The tiles that need a phone's whole screen right now. The app's header makes
 * way for them.
 */
const useScreenFillingTiles = create<{ readonly count: number }>(() => ({
  count: 0,
}));

function addToCount(change: 1 | -1): void {
  useScreenFillingTiles.setState(({ count }) => ({ count: count + change }));
}

/** Takes the whole screen for as long as `active`. */
export function useFillScreen(active: boolean): void {
  useEffect(() => {
    if (!active) return undefined;
    addToCount(1);
    return () => addToCount(-1);
  }, [active]);
}

export function useScreenFilledByTile(): boolean {
  return useScreenFillingTiles((state) => state.count > 0);
}
