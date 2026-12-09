import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { SandboxStatus } from "@/lib/sandbox/bridge-host";

const EMPTY: ReadonlySet<string> = new Set();
const CONCURRENT_MOUNTS = 3;
const HIDDEN_RETENTION_MS = 3 * 60 * 1000;

interface Mounts {
  readonly selection: ReadonlySet<string>;
  readonly boards: ReadonlyMap<string, boolean>;
}

/**
 * No board starts while another is still releasing, so the frames leaving and
 * the frames arriving are never live together; and a released board comes
 * back only as a new frame, since its canvases are emptied.
 */
function admitBoards(
  selection: ReadonlySet<string>,
  previous: ReadonlyMap<string, boolean>,
  releasing: ReadonlySet<string>,
): Mounts {
  const boards = new Map([...previous].filter(([path]) => selection.has(path)));
  if (releasing.size > 0) return { selection, boards };
  let loading = [...boards.values()].filter(Boolean).length;
  for (const path of selection) {
    if (loading >= CONCURRENT_MOUNTS) break;
    if (boards.has(path)) continue;
    boards.set(path, true);
    loading++;
  }
  return { selection, boards };
}

/**
 * The boards to keep mounted. With `release`, a board leaving the selection
 * stays mounted until it has emptied itself, and no other starts meanwhile;
 * without, it goes at once. `keepWhileHidden` false lets a hidden canvas's
 * boards go at once rather than after the grace period.
 */
export function useCanvasBoardMounts(
  desired: ReadonlySet<string>,
  visible: boolean,
  release: ((path: string) => Promise<void>) | null,
  keepWhileHidden: boolean,
): {
  readonly liveBoards: ReadonlySet<string>;
  readonly onBoardStatus: (path: string, status: SandboxStatus) => void;
} {
  const [released, setReleased] = useState(false);
  const [releasing, setReleasing] = useState<ReadonlySet<string>>(EMPTY);
  const releasingNow = useRef(releasing);
  const [mounts, setMounts] = useState<Mounts>(() =>
    admitBoards(visible ? desired : EMPTY, new Map(), EMPTY),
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
  const hiddenSelection =
    released || !keepWhileHidden ? EMPTY : mounts.selection;
  const selection = visible ? desired : hiddenSelection;
  if (selection !== mounts.selection) {
    const leaving =
      release === null
        ? []
        : [...mounts.boards.keys()].filter((path) => !selection.has(path));
    const nowReleasing =
      leaving.length > 0 ? new Set([...releasing, ...leaving]) : releasing;
    if (nowReleasing !== releasing) setReleasing(nowReleasing);
    setMounts(admitBoards(selection, mounts.boards, nowReleasing));
  }
  const started = useRef(new Set<string>());
  useEffect(() => {
    releasingNow.current = releasing;
    if (release === null) return;
    for (const path of releasing) {
      if (started.current.has(path)) continue;
      started.current.add(path);
      void release(path).then(() => {
        started.current.delete(path);
        // The frame's removal is committed before the selection may take the
        // board back, so it returns as a new frame, not an emptied one.
        flushSync(() =>
          setReleasing((current) => {
            const next = new Set(current);
            next.delete(path);
            releasingNow.current = next;
            return next;
          }),
        );
        setMounts((current) =>
          admitBoards(current.selection, current.boards, releasingNow.current),
        );
      });
    }
  }, [releasing, release]);
  const onBoardStatus = useCallback((path: string, status: SandboxStatus) => {
    if (status !== "ready" && status !== "crashed") return;
    setMounts((current) => {
      if (current.boards.get(path) !== true) return current;
      const boards = new Map(current.boards);
      boards.set(path, false);
      return admitBoards(current.selection, boards, releasingNow.current);
    });
  }, []);
  const liveBoards = useMemo(
    () => new Set([...mounts.boards.keys(), ...releasing]),
    [mounts.boards, releasing],
  );
  return { liveBoards, onBoardStatus };
}
