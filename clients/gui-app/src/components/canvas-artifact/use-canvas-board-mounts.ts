import { useCallback, useEffect, useState } from "react";
import type { CanvasFrameEvents } from "./canvas-frame";

const EMPTY: ReadonlySet<string> = new Set();
const CONCURRENT_MOUNTS = 3;
const HIDDEN_RETENTION_MS = 3 * 60 * 1000;

interface Mounts {
  readonly selection: ReadonlySet<string>;
  readonly shown: ReadonlySet<string>;
  /** Visible boards whose pages may read and count down their notices. */
  readonly activeBoards: ReadonlySet<string>;
  /** Whether each live board is still loading. */
  readonly boards: ReadonlyMap<string, boolean>;
  /** The boards' paths: the same set until a board comes or goes. */
  readonly liveBoards: ReadonlySet<string>;
}

function admitBoards(
  selection: ReadonlySet<string>,
  shown: ReadonlySet<string>,
  previous: Pick<Mounts, "boards" | "liveBoards" | "activeBoards">,
): Mounts {
  const boards = new Map(
    [...previous.boards].filter(([path]) => selection.has(path)),
  );
  // A hidden board keeps its frame. Only visible, unfinished boards
  // compete for the three places, including when several return at once.
  const activeBoards = new Set(
    [...previous.activeBoards].filter(
      (path) => boards.get(path) && shown.has(path),
    ),
  );
  let loading = activeBoards.size;
  let changed = boards.size < previous.boards.size;
  for (const path of selection) {
    if (!shown.has(path) || activeBoards.has(path)) continue;
    if (boards.get(path) !== false) {
      if (loading >= CONCURRENT_MOUNTS) continue;
      loading++;
      if (!boards.has(path)) {
        boards.set(path, true);
        changed = true;
      }
    }
    activeBoards.add(path);
  }
  return {
    selection,
    shown,
    // A pan can reorder the same boards without changing any flow node.
    activeBoards:
      activeBoards.size === previous.activeBoards.size &&
      [...activeBoards].every((path) => previous.activeBoards.has(path))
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
  readonly activeBoards: ReadonlySet<string>;
  readonly onBoardStatus: CanvasFrameEvents["onStatus"];
} {
  const [released, setReleased] = useState(false);
  const [mounts, setMounts] = useState<Mounts>(() =>
    admitBoards(visible ? desired : EMPTY, visible ? inView : EMPTY, {
      boards: new Map(),
      liveBoards: EMPTY,
      activeBoards: EMPTY,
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
  const shown = visible ? inView : EMPTY;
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
