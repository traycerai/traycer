import { useCallback, useEffect, useState } from "react";
import type { CanvasFrameEvents } from "./canvas-frame";

const EMPTY: ReadonlySet<string> = new Set();
const CONCURRENT_MOUNTS = 3;
const HIDDEN_RETENTION_MS = 3 * 60 * 1000;

interface Mounts {
  readonly selection: ReadonlySet<string>;
  readonly shown: ReadonlySet<string> | null;
  /** A preload gets one read. Only a visible board can retry. */
  readonly activeBoards: ReadonlyMap<string, "visible" | "preload">;
  /** Whether each live board is still loading. */
  readonly boards: ReadonlyMap<string, boolean>;
  /** The boards' paths: the same set until a board comes or goes. */
  readonly liveBoards: ReadonlySet<string>;
}

function admitBoards(
  selection: ReadonlySet<string>,
  shown: ReadonlySet<string> | null,
  previous: Pick<Mounts, "boards" | "liveBoards" | "activeBoards">,
): Mounts {
  const boards = new Map(
    [...previous.boards].filter(([path]) => selection.has(path)),
  );
  // The selector orders the board in play before the viewport, then
  // recent and nearby boards. A hidden tab keeps frames but starts no reads.
  const activeBoards = new Map<string, "visible" | "preload">();
  let loading = 0;
  let changed = boards.size < previous.boards.size;
  const candidates = new Set([...selection].filter((path) => shown?.has(path)));
  if (shown !== null) {
    for (const path of selection)
      if (boards.get(path) !== false) candidates.add(path);
  }
  for (const path of candidates) {
    if (boards.get(path) !== false) {
      if (loading >= CONCURRENT_MOUNTS) continue;
      loading++;
      if (!boards.has(path)) {
        boards.set(path, true);
        changed = true;
      }
    }
    activeBoards.set(path, shown?.has(path) ? "visible" : "preload");
  }
  return {
    selection,
    shown,
    // A pan can reorder the same boards without changing any flow node.
    activeBoards:
      activeBoards.size === previous.activeBoards.size &&
      [...activeBoards].every(
        ([path, mode]) => previous.activeBoards.get(path) === mode,
      )
        ? previous.activeBoards
        : activeBoards,
    boards,
    liveBoards: changed ? new Set(boards.keys()) : previous.liveBoards,
  };
}

export function useCanvasBoardMounts(
  desired: ReadonlySet<string>,
  inView: ReadonlySet<string>,
  visible: boolean,
): {
  readonly liveBoards: ReadonlySet<string>;
  readonly activeBoards: ReadonlyMap<string, "visible" | "preload">;
  readonly onBoardStatus: CanvasFrameEvents["onStatus"];
} {
  const [released, setReleased] = useState(false);
  const [mounts, setMounts] = useState<Mounts>(() =>
    admitBoards(visible ? desired : EMPTY, visible ? inView : null, {
      boards: new Map(),
      liveBoards: EMPTY,
      activeBoards: new Map(),
    }),
  );
  useEffect(() => {
    if (visible) return;
    const timer = window.setTimeout(
      () => setReleased(true),
      HIDDEN_RETENTION_MS,
    );
    return () => window.clearTimeout(timer);
  }, [visible]);
  if (visible && released) setReleased(false);
  // Hidden panes report zero geometry. Keep the actual working set until the
  // grace period expires, rather than selecting boards around that false view.
  const hiddenSelection = released ? EMPTY : mounts.selection;
  const selection = visible ? desired : hiddenSelection;
  const shown = visible ? inView : null;
  if (selection !== mounts.selection || shown !== mounts.shown) {
    setMounts(admitBoards(selection, shown, mounts));
  }
  const onBoardStatus = useCallback<CanvasFrameEvents["onStatus"]>(
    (path, status) => {
      if (
        status !== "ready" &&
        status !== "crashed" &&
        status !== "unavailable" &&
        status !== "slow"
      )
        return;
      // Only an admitted, still-loading board owns a slot. A later recovery
      // can report ready long after the next board has taken it.
      setMounts((current) => {
        if (current.boards.get(path) !== true) return current;
        const boards = new Map(current.boards);
        boards.set(path, false);
        return admitBoards(current.selection, current.shown, {
          ...current,
          boards,
        });
      });
    },
    [],
  );
  return {
    liveBoards: mounts.liveBoards,
    activeBoards: mounts.activeBoards,
    onBoardStatus,
  };
}
