import { useCallback, useMemo, useRef, useState } from "react";
import type { Viewport } from "@xyflow/react";
import type { CanvasLayoutSnapshot } from "@traycer/protocol/persistence/epic/canvas-layout";
import {
  usePaneFocused,
  usePaneVisible,
} from "@/components/epic-tabs/pane-visibility-context";
import {
  adjacentFullscreenBoard,
  boardFrame,
  boardsOnScreen,
  selectLiveBoards,
  type CanvasPageItems,
} from "./canvas-model";
import { useTabBodySelected } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import { useCanvasBoardMounts } from "./use-canvas-board-mounts";
import type { CanvasFullscreenSizing } from "./canvas-fullscreen";
import { useCanvasFullscreenSurface } from "./use-canvas-fullscreen-surface";
import {
  useCanvasMemorySteps,
  useRememberShownCanvas,
  withoutSteppedBack,
} from "./use-canvas-memory-steps";
import { canvasPageAvailable } from "@/lib/canvas-page";
import {
  type MemoryPressureLevel,
  useMemoryPressureStore,
} from "@/stores/memory-pressure-store";

/**
 * How long a board may take to empty its canvases before its frame goes
 * anyway: a busy board answers within a frame or two.
 */
const RELEASE_TIMEOUT_MS = 250;

function currentFullscreen(
  boards: Readonly<Record<string, unknown>>,
  path: string | null,
): string | null {
  return path !== null && Object.hasOwn(boards, path) ? path : null;
}

export function useCanvasPresentation({
  artifactId,
  snapshot,
  items,
  boardByteLengths,
  liveSlotBudget,
  size,
  viewport,
  settledViewport,
  playingBoard,
}: {
  readonly artifactId: string;
  readonly snapshot: CanvasLayoutSnapshot;
  readonly items: CanvasPageItems;
  readonly boardByteLengths: Readonly<Record<string, number>> | null;
  readonly liveSlotBudget: number;
  readonly size: { readonly width: number; readonly height: number };
  readonly viewport: Viewport;
  readonly settledViewport: Viewport;
  readonly playingBoard: string | null;
}) {
  const [fullscreen, setFullscreen] = useState<string | null>(null);
  const [sizing, setSizing] = useState<CanvasFullscreenSizing>("fit");
  const [recentBoards, setRecentBoards] = useState<readonly string[]>([]);
  const [surface, setSurface] = useState<HTMLDivElement | null>(null);
  const paneFocused = usePaneFocused();
  const paneVisible = usePaneVisible();
  const tabSelected = useTabBodySelected();
  const activeFullscreen =
    paneFocused && tabSelected
      ? currentFullscreen(snapshot.boards, fullscreen)
      : null;
  const closeFullscreen = useCallback(() => setFullscreen(null), []);
  const rememberBoard = useCallback(
    (path: string): void => {
      setRecentBoards((previous) =>
        [path, ...previous.filter((item) => item !== path)].slice(
          0,
          Math.max(1, liveSlotBudget),
        ),
      );
    },
    [liveSlotBudget],
  );
  const stepFullscreen = useCallback(
    (direction: -1 | 1): void => {
      if (activeFullscreen === null) return;
      const target = adjacentFullscreenBoard(
        snapshot,
        activeFullscreen,
        direction,
      );
      if (target === null) return;
      rememberBoard(target);
      setFullscreen(target);
    },
    [activeFullscreen, snapshot, rememberBoard],
  );
  useCanvasFullscreenSurface(
    surface,
    activeFullscreen !== null,
    closeFullscreen,
    stepFullscreen,
  );
  const visible = paneVisible && tabSelected;
  const view = useMemo(
    () => ({
      x: -settledViewport.x / settledViewport.zoom,
      y: -settledViewport.y / settledViewport.zoom,
      w: size.width / settledViewport.zoom,
      h: size.height / settledViewport.zoom,
    }),
    [settledViewport, size],
  );
  const pageBoards = useMemo(
    () => items.boards.map(([path]) => path),
    [items.boards],
  );
  // What the person sees, nearest the centre first: nothing while the canvas
  // is hidden, and only the board in full screen while one is.
  const onScreen = useMemo(() => {
    if (!visible) return [];
    if (activeFullscreen !== null) return [activeFullscreen];
    return boardsOnScreen(snapshot.boards, pageBoards, view);
  }, [visible, activeFullscreen, snapshot.boards, pageBoards, view]);
  const level = useMemoryPressureStore((state) => state.level);
  const memory = useCanvasMemorySteps(artifactId);
  const [shownBoards, setShownBoards] = useState<readonly string[]>([]);
  const desiredBoards = useMemo(
    () =>
      withoutSteppedBack(
        selectLiveBoards({
          boards: snapshot.boards,
          pageBoards,
          byteLengths: boardByteLengths,
          viewport: view,
          fullscreenBoard: activeFullscreen,
          playingBoard,
          shownBoards: shownBoards.filter(
            (path) => onScreen.includes(path) && !memory.steps.paused.has(path),
          ),
          recentBoards,
          slotBudget: liveSlotBudget,
        }),
        {
          steps: memory.steps,
          level,
          onScreen,
          shown: [activeFullscreen, playingBoard, ...shownBoards],
        },
      ),
    [
      pageBoards,
      snapshot.boards,
      boardByteLengths,
      view,
      activeFullscreen,
      playingBoard,
      shownBoards,
      recentBoards,
      liveSlotBudget,
      memory.steps,
      level,
      onScreen,
    ],
  );
  const bridges = useRef(new Map<string, SandboxBridgeHost>());
  const onBridge = useCallback(
    (path: string, bridge: SandboxBridgeHost | null): void => {
      if (bridge === null) bridges.current.delete(path);
      else bridges.current.set(path, bridge);
    },
    [],
  );
  // Only where boards are drawn in the iOS canvas page; elsewhere a board's
  // frame goes at once, as it always has.
  const release = useMemo(
    () =>
      canvasPageAvailable()
        ? (path: string): Promise<void> =>
            bridges.current.get(path)?.release(RELEASE_TIMEOUT_MS) ??
            Promise.resolve()
        : null,
    [],
  );
  const { liveBoards, onBoardStatus } = useCanvasBoardMounts(
    desiredBoards,
    visible,
    release,
    level === "normal",
  );
  // A step judges what is on screen at that moment, mid-gesture included, so
  // it keeps the boards the person is looking at, not the ones the settled
  // view still names: nothing while hidden, only the board in full screen
  // while one is.
  const onScreenAt = useCallback(
    (camera: Viewport): readonly string[] => {
      if (!visible) return [];
      if (activeFullscreen !== null) return [activeFullscreen];
      return boardsOnScreen(snapshot.boards, pageBoards, {
        x: -camera.x / camera.zoom,
        y: -camera.y / camera.zoom,
        w: size.width / camera.zoom,
        h: size.height / camera.zoom,
      });
    },
    [visible, activeFullscreen, snapshot.boards, pageBoards, size],
  );
  const { step } = memory;
  // The board in full screen is the one kept, even while its frame waits for
  // another to finish releasing.
  const stepMemory = useCallback(
    (level: MemoryPressureLevel, camera: Viewport): void =>
      step(
        level,
        activeFullscreen === null
          ? liveBoards
          : new Set([...liveBoards, activeFullscreen]),
        onScreenAt(camera),
      ),
    [step, activeFullscreen, liveBoards, onScreenAt],
  );
  useRememberShownCanvas(artifactId, liveBoards, visible);
  const { resume } = memory;
  // Play and full screen show a paused board as they open it; they rank by
  // their own place in the selection, as always.
  const resumeBoard = useCallback(
    (path: string): void => {
      resume(path);
      rememberBoard(path);
    },
    [resume, rememberBoard],
  );
  // A tap on a paused card: the person's explicit choice, so the board ranks
  // ahead of the boards merely in view.
  const showPausedBoard = useCallback(
    (path: string): void => {
      resume(path);
      setShownBoards((previous) =>
        [path, ...previous.filter((item) => item !== path)].slice(
          0,
          Math.max(1, liveSlotBudget),
        ),
      );
      rememberBoard(path);
    },
    [resume, rememberBoard, liveSlotBudget],
  );
  const renderedBoards = useMemo(
    () => [
      ...items.boards,
      ...[...liveBoards]
        .filter(
          (path) =>
            Object.hasOwn(snapshot.boards, path) &&
            !items.boards.some(([item]) => item === path),
        )
        .map((path) => [path, snapshot.boards[path]] as const),
    ],
    [items.boards, liveBoards, snapshot.boards],
  );
  const fullscreenFrame =
    activeFullscreen === null
      ? null
      : boardFrame(snapshot.boards[activeFullscreen]);
  const fullscreenZoom =
    fullscreenFrame === null
      ? 1
      : Math.max(
          0.01,
          sizing === "fill"
            ? size.width / fullscreenFrame.w
            : Math.min(
                size.width / fullscreenFrame.w,
                size.height / fullscreenFrame.h,
              ),
        );
  const fullscreenHeight =
    fullscreenFrame === null
      ? size.height
      : Math.max(size.height, fullscreenFrame.h * fullscreenZoom);
  const shownViewport =
    fullscreenFrame === null
      ? viewport
      : {
          x:
            (size.width - fullscreenFrame.w * fullscreenZoom) / 2 -
            fullscreenFrame.x * fullscreenZoom,
          y:
            (fullscreenHeight - fullscreenFrame.h * fullscreenZoom) / 2 -
            fullscreenFrame.y * fullscreenZoom,
          zoom: fullscreenZoom,
        };
  const fullscreenView = activeFullscreen !== null;
  const presentation = {
    fullscreen: fullscreenView,
    backgroundClassName: fullscreenView ? "invisible" : undefined,
    height: fullscreenView ? fullscreenHeight : "100%",
    minZoom: fullscreenView ? 0.001 : 0.05,
    maxZoom: fullscreenView ? 100 : 4,
    container: fullscreenView ? surface : null,
    commentContainer: surface,
  };
  return {
    presentation,
    activeFullscreen,
    setFullscreen,
    closeFullscreen,
    sizing,
    setSizing,
    setSurface,
    rememberBoard,
    liveBoards,
    pausedBoards: memory.steps.paused,
    resumeBoard,
    showPausedBoard,
    stepMemory,
    onBridge,
    onBoardStatus,
    renderedBoards,
    shownViewport,
  };
}
