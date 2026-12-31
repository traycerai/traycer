import { useCallback, useState, type CSSProperties } from "react";

/** A tile (`size-14`) and the gap after it (`gap-2`). */
const TILE_STEP_REM = 4;
const GAP_REM = 0.5;

/**
 * How many of `count` image tiles one row shows: all of them, or as many as
 * leave a place for the "+N" tile. `ruler` goes on an empty element above the
 * row. It asks for the width of every tile, so a sent message, which is as
 * wide as what it holds, makes room for them before any is left out.
 */
export function useImageTilesInRow(count: number): {
  readonly shown: number;
  readonly ruler: {
    readonly ref: (node: HTMLElement | null) => (() => void) | undefined;
    readonly style: CSSProperties;
    readonly className: string;
  };
} {
  const [room, setRoom] = useState(Number.POSITIVE_INFINITY);
  const ref = useCallback(
    (node: HTMLElement | null) => {
      if (node === null || count === 0) return undefined;
      const read = (): void => {
        const width = node.getBoundingClientRect().width;
        if (width === 0) return;
        const rem = Number.parseFloat(
          getComputedStyle(document.documentElement).fontSize,
        );
        // Half a pixel, as a laid out width can round below the one asked for.
        setRoom(
          Math.floor((width + 0.5 + GAP_REM * rem) / (TILE_STEP_REM * rem)),
        );
      };
      read();
      const observer = new ResizeObserver(read);
      observer.observe(node);
      return () => observer.disconnect();
    },
    [count],
  );
  return {
    shown: count <= room ? count : Math.max(1, room - 1),
    ruler: {
      ref,
      style: { width: `${count * TILE_STEP_REM - GAP_REM}rem` },
      className: "h-0 max-w-full",
    },
  };
}
