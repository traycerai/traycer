import { use, useCallback, useMemo, useState } from "react";
import type { Viewport } from "@xyflow/react";
import type { CanvasLayoutSnapshot } from "@traycer/protocol/persistence/epic/canvas-layout";
import {
  usePaneFocused,
  usePaneVisible,
} from "@/components/epic-tabs/pane-visibility-context";
import {
  adjacentFullscreenBoard,
  boardFrame,
  selectLiveBoards,
  type CanvasPageItems,
} from "./canvas-model";
import { useTabBodySelected } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { useRegisterTileFindOpener } from "@/components/epic-canvas/tile-find/tile-find-adapter-context";
import { useNativeKeyboardOpen } from "@/hooks/ui/use-native-keyboard-open";
import { CanvasCommentedSpotContext } from "./canvas-commented-spot-context";
import { useCanvasBoardMounts } from "./use-canvas-board-mounts";
import type { CanvasFullscreenSizing } from "./canvas-fullscreen";
import { useCanvasFullscreenSurface } from "./use-canvas-fullscreen-surface";

/** The canvas overview has no search, and Find says nothing there. */
const staySilent = (): void => undefined;

function currentFullscreen(
  boards: Readonly<Record<string, unknown>>,
  path: string | null,
): string | null {
  return path !== null && Object.hasOwn(boards, path) ? path : null;
}

interface StageSize {
  readonly width: number;
  readonly height: number;
}

/**
 * The size a board in full view is fitted to. While a phone's keyboard or a
 * comment box takes height from the stage it is the size from before, so the
 * board stays as large as it was and scrolls, instead of shrinking under what
 * is being typed.
 */
function useFullViewFitSize(size: StageSize): StageSize {
  const keyboardOpen = useNativeKeyboardOpen();
  const commenting = use(CanvasCommentedSpotContext) !== null;
  const [fitted, setFitted] = useState(size);
  const held =
    (keyboardOpen || commenting) &&
    size.width === fitted.width &&
    size.height < fitted.height;
  if (!held && fitted !== size) setFitted(size);
  return held ? fitted : size;
}

export function useCanvasPresentation({
  snapshot,
  items,
  boardByteLengths,
  liveSlotBudget,
  size,
  viewport,
  settledViewport,
  playingBoard,
}: {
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
  const keptFullscreen = currentFullscreen(snapshot.boards, fullscreen);
  const activeFullscreen = paneFocused && tabSelected ? keptFullscreen : null;
  // Only a board in full view is searched. A tab the reader left in full view
  // keeps its search for their return.
  useRegisterTileFindOpener(keptFullscreen === null ? staySilent : null);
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
    activeFullscreen,
    closeFullscreen,
    stepFullscreen,
  );
  const desiredBoards = useMemo(
    () =>
      selectLiveBoards({
        boards: snapshot.boards,
        pageBoards: items.boards.map(([path]) => path),
        byteLengths: boardByteLengths,
        viewport: {
          x: -settledViewport.x / settledViewport.zoom,
          y: -settledViewport.y / settledViewport.zoom,
          w: size.width / settledViewport.zoom,
          h: size.height / settledViewport.zoom,
        },
        fullscreenBoard: activeFullscreen,
        playingBoard,
        recentBoards,
        slotBudget: liveSlotBudget,
      }),
    [
      items.boards,
      snapshot.boards,
      boardByteLengths,
      size,
      settledViewport,
      activeFullscreen,
      playingBoard,
      recentBoards,
      liveSlotBudget,
    ],
  );
  const { liveBoards, onBoardStatus } = useCanvasBoardMounts(
    desiredBoards,
    paneVisible && tabSelected,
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
  const fitSize = useFullViewFitSize(size);
  const fullscreenZoom =
    fullscreenFrame === null
      ? 1
      : Math.max(
          0.01,
          sizing === "fill"
            ? fitSize.width / fullscreenFrame.w
            : Math.min(
                fitSize.width / fullscreenFrame.w,
                fitSize.height / fullscreenFrame.h,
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
    onBoardStatus,
    renderedBoards,
    shownViewport,
  };
}
