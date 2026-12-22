import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { useMotionEnabled } from "@/lib/animation/use-motion-enabled";

const TILE_ENTRANCE_MS = 320;
const TILE_ENTRANCE_EASE = "cubic-bezier(0.2, 0.7, 0.2, 1)";

/**
 * Sandbox tiles in rows that are always full: a lone tile takes its whole
 * row, a second halves it, and a third splits it in three where the list has
 * the room, as many again on each row below.
 */
export function SandboxTileList(props: {
  readonly tiles: ReadonlyArray<{
    readonly id: string;
    readonly tile: ReactNode;
  }>;
}): ReactNode {
  const { tiles } = props;
  const list = useRef<HTMLUListElement>(null);
  useTileEntrance(list, tiles.length);
  return (
    <div className="@container/sandbox-tile-list">
      <ul ref={list} className="m-0 flex list-none flex-wrap gap-2 p-0">
        {tiles.map(({ id, tile }) => (
          <li
            key={id}
            // A tile grows from the narrowest share its row allows; the 1px
            // keeps rounding from wrapping a full row. A tile with a notice
            // takes a row of its own to say it in.
            className="min-w-0 grow basis-[calc((100%-0.5rem)/2-1px)] has-[[data-sandbox-tile-notice]]:basis-full @lg/sandbox-tile-list:basis-[calc((100%-1rem)/3-1px)] @lg/sandbox-tile-list:has-[[data-sandbox-tile-notice]]:basis-full"
          >
            {tile}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Brings in each tile added after the list first drew. The last one, where it
 * joins a row, widens from nothing while the others in that row give way; any
 * other fades in at its full width. Only the last may widen: a narrowed tile
 * makes room in its row that a tile after it would wrap up into. Its measured
 * width caps it for the length of the opening only, so the row's own sizing
 * holds before and after.
 */
function useTileEntrance(
  list: RefObject<HTMLUListElement | null>,
  count: number,
): void {
  const motionEnabled = useMotionEnabled();
  const drawn = useRef(count);
  const widening = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    const from = drawn.current;
    drawn.current = count;
    if (!motionEnabled || list.current === null || from >= count) return;
    // A tile still widening is no longer the last one.
    widening.current?.finish();
    widening.current = null;
    const timing = { duration: TILE_ENTRANCE_MS, easing: TILE_ENTRANCE_EASE };
    const tiles = [...list.current.children].filter(
      (tile) => tile instanceof HTMLElement,
    );
    const last = tiles[tiles.length - 1];
    const joinsRow =
      tiles.length > 1 && tiles[tiles.length - 2].offsetTop === last.offsetTop;
    const fading = tiles.slice(from, joinsRow ? -1 : undefined);
    for (const tile of fading) {
      tile.animate([{ opacity: 0 }, { opacity: 1 }], timing);
    }
    if (!joinsRow) return;
    const clip = { overflow: "hidden", whiteSpace: "nowrap" };
    widening.current = last.animate(
      [
        { ...clip, maxWidth: "0px", opacity: 0 },
        { ...clip, maxWidth: `${String(last.offsetWidth)}px`, opacity: 1 },
      ],
      timing,
    );
  }, [count, list, motionEnabled]);
}
