import { use, type ReactNode } from "react";
import { TilePageFindContext } from "@/components/epic-canvas/tile-find/tile-page-find-context";

/**
 * Takes the tile's find bar in below the surface's own controls, whose bottom
 * edge is at `top`, so that they stay in reach while the reader searches. The
 * bar is also part of the surface this way: it stays usable when the surface is
 * raised and everything outside it is inert.
 */
export function TileFindBarPlace(props: {
  readonly top: number | "100%";
}): ReactNode {
  const setBarHost = use(TilePageFindContext)?.setBarHost;
  if (setBarHost === undefined) return null;
  return (
    <div
      ref={setBarHost}
      className="pointer-events-none absolute inset-x-0 flex flex-col"
      style={{ top: props.top }}
    />
  );
}
