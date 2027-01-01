import { useArtifactEscape } from "@/components/artifacts/artifact-expanded-context";
import { countTurn } from "@/lib/comments/comment-editor-registry";
import { COMMENT_OPENER } from "@/lib/comments/comment-opener";
import { ArtifactExpandButton } from "@/components/artifacts/artifact-expand-button";
import { ArtifactExpansion } from "@/components/artifacts/artifact-expansion";
import type { CanvasPageError } from "@/lib/sandbox/canvas-bridge";
import { resolveCanvasBoardLink } from "./canvas-links";
import {
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  getViewportForBounds,
  ReactFlow,
  useViewportStore,
  type Edge,
  type NodeChange,
  type NodeMouseHandler,
  type ReactFlowInstance,
  type Viewport,
} from "@xyflow/react";
import { shallow } from "zustand/shallow";
import type {
  CanvasBoardMoveWire,
  CanvasDragItemWire,
  CanvasNoteMoveWire,
} from "@traycer/protocol/host/epic/canvas-subscribe";
import type {
  CanvasBoard,
  CanvasBoardFrame,
  CanvasNote,
  CanvasLayoutSnapshot,
} from "@traycer/protocol/persistence/epic/canvas-layout";
import { canvasNoteQuote } from "@traycer/protocol/comments/canvas-comment-places";
import {
  UNSUPPORTED_BROWSER_NOTICE,
  type SandboxSource,
} from "@/components/sandbox/sandbox-frame";
import type { CollabUser } from "@/editor-core/awareness/derive-collab-user";
import { getResolvedTheme, subscribeResolvedTheme } from "@/lib/theme-applier";
import type {
  CanvasLayoutStorePort,
  CanvasRemoteDrag,
} from "./canvas-layout-store";
import { useCanvasLayoutState } from "./use-canvas-layout";
import {
  boardFrame,
  canvasDrawnItems,
  canvasItemPage,
  canvasPageItems,
  canvasToolForKey,
  createCursorThrottle,
  isCanvasTextInput,
  isInkNote,
  noteDimensions,
  notePosition,
  shownNoteColor,
  type CanvasPageItems,
  type CanvasPoint,
  type CanvasTool,
  type CommentedNote,
  type PlacedBoard,
  type PlacedCanvasItems,
  type PlacedNote,
} from "./canvas-model";
import {
  CanvasNodeContext,
  type CanvasFlowNode,
  type CanvasNodeActions,
} from "./canvas-node-context";
import { CanvasBoardNode, CanvasNoteNode } from "./canvas-nodes";
import { CanvasPageMenu } from "./canvas-pages";
import {
  CanvasToolbar,
  CanvasViewControls,
  type CanvasZoomModel,
} from "./canvas-toolbar";
import { CanvasDotGrid } from "./canvas-dot-grid";
import { createCanvasSeenViewport } from "./canvas-seen-viewport";
import { CanvasPageViews } from "./canvas-page-views";
import { CanvasFullscreen } from "./canvas-fullscreen";
import { useCanvasPresentation } from "./use-canvas-presentation";
import { usePublishVisibleCanvasCounts } from "./use-publish-visible-canvas-counts";
import { useCanvasWheelCamera } from "./use-canvas-wheel-camera";
import { wheelUnit, type CanvasWheelStep } from "./canvas-wheel";
import {
  FrameFullscreenContext,
  FrameCommentPortalContext,
} from "@/components/comments/frame-comment-surface-context";
import {
  pinStackDrop,
  type StackedPin,
} from "@/lib/comments/stack-comment-pins";
import { cn } from "@/lib/utils";
import { useWholeScreen } from "@/components/epic-canvas/mobile/tile-screen-context";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { CanvasCursors } from "./canvas-presence";
import { useCanvasPointer } from "./use-canvas-pointer";
import { resizedNote } from "./canvas-geometry";
import { CanvasDrawingLayer } from "./canvas-drawing-layer";
import { CanvasMovingLayer } from "./canvas-moving-layer";
import {
  focusCanvasAround,
  focusForPress,
  isElement,
  wheelOrigin,
} from "@/lib/canvas-page";
import { isRelayedGuestFramePress } from "@/lib/guest-frame-press-relay";
import type { CanvasFrameEvents } from "./canvas-frame";
import type { CommentedSurface } from "@/components/comments/commented-surface";
import { useCanvasCommentedSurface } from "./canvas-commented-surface";
import { NO_COMMENTED_PAGES } from "./commented-in-page";
import { useKeepCommentedSpotInView } from "./use-keep-commented-spot-in-view";
import { CanvasPhoneControls } from "./canvas-phone-controls";
import { CanvasShareButtonContext } from "./canvas-surface-context";
import { finishCanvasTyping } from "./finish-canvas-typing";
import "@xyflow/react/dist/style.css";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";

function resolveCanvasPage(
  snapshot: CanvasLayoutSnapshot,
  chosenPage: string | null,
): string {
  return (
    snapshot.pages.find((item) => item.id === chosenPage)?.id ??
    snapshot.pages.at(0)?.id ??
    ""
  );
}
/** Whether fingers on the screen made this React Flow move, not a mouse or a sync. */
function fingersMoved(event: MouseEvent | TouchEvent | null): boolean {
  return event !== null && "touches" in event;
}
/** Whether React Flow's own controlled-viewport sync made this move. */
function isSyncMove(event: MouseEvent | TouchEvent | null): boolean {
  return event !== null && "sync" in event;
}
function canvasPanButtons({
  place,
  readOnly,
  commenting,
  tool,
}: {
  readonly place: CanvasControlsPlace;
  readonly readOnly: boolean;
  readonly commenting: boolean;
  readonly tool: CanvasTool;
}): boolean | number[] {
  if (place === "full-view") return false;
  // A finger has no other way to move the canvas, so it does while commenting
  // too: a tap comments and a drag moves.
  if (place === "row") return true;
  return !commenting && (readOnly || tool === "hand") ? true : [1, 2];
}
const NODE_TYPES = {
  board: CanvasBoardNode,
  sticky: CanvasNoteNode,
  title: CanvasNoteNode,
  rect: CanvasNoteNode,
  oval: CanvasNoteNode,
  line: CanvasNoteNode,
  arrow: CanvasNoteNode,
  pen: CanvasNoteNode,
  image: CanvasNoteNode,
};
/** Shapes and placed text come back selected; the pen keeps drawing until Esc. */
const SELECT_AFTER_CREATE: ReadonlySet<string> = new Set([
  "sticky",
  "title",
  "rect",
  "oval",
  "line",
  "arrow",
]);
const TYPE_AFTER_CREATE: ReadonlySet<string> = new Set(["sticky", "title"]);
const PRO_OPTIONS = { hideAttribution: true };
const NO_EDGES: Edge[] = [];
interface NodeInteraction {
  readonly position?: CanvasPoint;
  readonly dimensions?: { width: number; height: number };
  readonly measured?: { width: number; height: number };
  readonly selected?: boolean;
}
export interface CanvasArtifactEditorProps {
  readonly viewOnly?: boolean;
  readonly onAddError?: (path: string, error: CanvasPageError) => void;
  readonly artifactId: string;
  readonly store: CanvasLayoutStorePort;
  readonly user: CollabUser;
  readonly sourceForBoard: (path: string) => SandboxSource | null;
  /** The committed manifest's paths; see {@link canvasPageItems}. */
  readonly boardFiles: ReadonlySet<string> | null;
  readonly frameEvents: CanvasFrameEvents | null;
  readonly liveSlotBudget: number;
  readonly boardByteLengths: Readonly<Record<string, number>> | null;
}
function canvasToolAllowed(
  tool: CanvasTool | null,
  events: CanvasFrameEvents | null,
): tool is CanvasTool {
  return (
    tool !== null && (tool !== "comment" || events?.commentsEnabled === true)
  );
}
// A fullscreen board keeps the armed tool for later but is a play surface
// now: the drawing layer must not mount over it.
function canvasDrawingEnabled(
  readOnly: boolean,
  tool: CanvasTool,
  fullscreenPath: string | null,
): tool is Exclude<CanvasTool, "select" | "hand" | "comment"> {
  return (
    !readOnly &&
    fullscreenPath === null &&
    tool !== "select" &&
    tool !== "hand" &&
    tool !== "comment"
  );
}
function canvasSelectionEnabled(readOnly: boolean, tool: CanvasTool): boolean {
  return !readOnly && tool === "select";
}
function canvasCommentMode(
  tool: CanvasTool,
  events: CanvasFrameEvents | null,
): boolean {
  return tool === "comment" && events?.commentsEnabled === true;
}
function handleCanvasUndo(
  event: KeyboardEvent,
  store: CanvasLayoutStorePort,
): boolean {
  if (!(event.metaKey || event.ctrlKey) || event.code !== "KeyZ") return false;
  event.preventDefault();
  event.stopPropagation();
  if (event.shiftKey) store.redo();
  else store.undo();
  // That can take away the note that has the keyboard.
  const noteId = isElement(event.target)
    ? event.target
        .closest<HTMLElement>('[data-id^="note:"]')
        ?.dataset.id?.slice("note:".length)
    : undefined;
  if (
    noteId !== undefined &&
    !Object.hasOwn(store.getLatestLayout().notes, noteId)
  )
    focusCanvasAround(event.target);
  return true;
}

function buildLiveDragItems(
  draggedNodes: readonly CanvasFlowNode[],
  snapshot: CanvasLayoutSnapshot,
): CanvasDragItemWire[] {
  const items: CanvasDragItemWire[] = [];
  for (const moved of draggedNodes) {
    if (
      moved.data.board !== null &&
      Object.hasOwn(snapshot.boards, moved.data.path)
    ) {
      const frame = boardFrame(snapshot.boards[moved.data.path]);
      items.push({
        kind: "board",
        id: moved.data.path,
        x: moved.position.x,
        y: moved.position.y,
        w: frame.w,
        h: frame.h,
      });
    } else if (
      moved.data.note !== null &&
      Object.hasOwn(snapshot.notes, moved.data.path)
    ) {
      const note = snapshot.notes[moved.data.path];
      const old = notePosition(note);
      const dx = moved.position.x - old.x;
      const dy = moved.position.y - old.y;
      items.push({
        kind: "note",
        id: moved.data.path,
        x: (note.x ?? 0) + dx,
        y: (note.y ?? 0) + dy,
        ...(note.x2 === undefined ? {} : { x2: note.x2 + dx }),
        ...(note.y2 === undefined ? {} : { y2: note.y2 + dy }),
      });
    }
  }
  return items;
}
function canvasInteractionMode({
  readOnly,
  commenting,
  spaceHeld,
  tool,
}: {
  readonly readOnly: boolean;
  readonly commenting: boolean;
  readonly spaceHeld: boolean;
  readonly tool: CanvasTool;
}) {
  let activeTool = tool;
  if (spaceHeld) activeTool = "hand";
  if (commenting) activeTool = "comment";
  return {
    activeTool,
    editingDisabled: readOnly || commenting,
    toolsHidden: commenting,
    cursorClassName: commenting ? "cursor-crosshair" : undefined,
    movingLayerClassName: cn(
      "relative w-full",
      // Holding a finger on a canvas that is only viewed would select a whole
      // board and offer to copy it.
      readOnly && "pointer-coarse:touch-chrome",
    ),
  };
}

/**
 * Where a canvas's own controls are: a row above it on a phone, where it is
 * only viewed, or over the canvas. A board in full view has its own.
 */
type CanvasControlsPlace = "row" | "over-canvas" | "full-view";

function useCanvasControlsPlace(
  readOnly: boolean,
  fullscreenPath: string | null,
): CanvasControlsPlace {
  const phone = useIsMobileViewport();
  if (fullscreenPath !== null) return "full-view";
  return phone && readOnly ? "row" : "over-canvas";
}

function CanvasFloatingControls(props: {
  readonly readOnly: boolean;
  readonly commenting: boolean;
  readonly toolsHidden: boolean;
  readonly tool: CanvasTool;
  readonly onTool: (tool: CanvasTool) => void;
  readonly pages: ReactNode;
  readonly events: CanvasFrameEvents | null;
  readonly store: CanvasLayoutStorePort;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly zoom: CanvasZoomModel;
}) {
  const shareButton = useContext(CanvasShareButtonContext);
  return (
    <div
      data-controls-over-page=""
      className="mb-auto flex min-w-0 items-start justify-between gap-2"
    >
      <div className="min-w-0 [&]:pointer-events-auto">
        {props.toolsHidden ? null : (
          <CanvasToolbar
            viewOnly={props.readOnly}
            tool={props.tool}
            onTool={props.onTool}
            pages={props.pages}
          />
        )}
      </div>
      <div className="shrink-0 [&]:pointer-events-auto">
        <CanvasViewControls
          viewOnly={props.readOnly}
          commenting={props.commenting}
          trailing={
            <>
              {props.events?.renderToolbarControls?.(null)}
              {shareButton}
              <ArtifactExpandButton />
            </>
          }
          undo={props.store.undo}
          redo={props.store.redo}
          canUndo={props.canUndo}
          canRedo={props.canRedo}
          zoom={props.zoom}
        />
      </div>
    </div>
  );
}

function canvasCommentSurfaces({
  events,
  fullscreen,
  page,
  viewport,
  placedNotes,
  placedBoards,
  surface,
}: {
  readonly events: CanvasFrameEvents | null;
  readonly fullscreen: boolean;
  readonly page: string;
  readonly viewport: Viewport;
  readonly placedNotes: ReadonlyMap<string, PlacedNote>;
  readonly placedBoards: ReadonlyMap<string, PlacedBoard>;
  readonly surface: CommentedSurface;
}) {
  return {
    draft: events?.renderCommentDraft?.(surface),
    // Point pins are laid over the canvas, so a fullscreen board shows none.
    pointPins: fullscreen
      ? null
      : events?.renderCanvasPins?.(page, viewport, placedNotes, placedBoards),
  };
}

/**
 * Reports each viewport React Flow draws, from a layout effect of the commit
 * that draws it. The zoom layer lets go of a gesture there, so the frame
 * that loses the layer's scale is the frame that has the real one.
 */
function CanvasShownViewport({
  onShown,
}: {
  readonly onShown: (viewport: Viewport) => void;
}) {
  const [x, y, zoom] = useViewportStore((state) => state.transform);
  useLayoutEffect(() => {
    onShown({ x, y, zoom });
  }, [x, y, zoom, onShown]);
  return null;
}

interface CanvasPaneSize {
  readonly width: number;
  readonly height: number;
}

/**
 * Reports when React Flow's own store measures a new pane size, so a reveal
 * fits against the same box React Flow draws in.
 */
function CanvasFlowSize({
  onSize,
}: {
  readonly onSize: (next: CanvasPaneSize) => void;
}): null {
  const width = useViewportStore((state) => state.width);
  const height = useViewportStore((state) => state.height);
  const report = useEffectEvent(onSize);
  useLayoutEffect(() => {
    if (!(width > 0 && height > 0)) return;
    report({ width, height });
  }, [width, height]);
  return null;
}

/** How long after a reveal a pane resize still refits it. */
const REVEAL_REFIT_WINDOW_MS = 1000;
const REVEAL_GLIDE_MS = 200;
const REVEAL_AREA_PADDING = "6.52%";

type RevealTarget =
  | {
      readonly kind: "area";
      readonly bounds: {
        readonly x: number;
        readonly y: number;
        readonly width: number;
        readonly height: number;
      };
    }
  | {
      readonly kind: "point";
      readonly board?: string;
      readonly x: number;
      readonly y: number;
      readonly zoom: number;
    };

function revealTargetViewport(
  reveal: RevealTarget,
  pane: CanvasPaneSize,
  minZoom: number,
  maxZoom: number,
): Viewport {
  if (reveal.kind === "area") {
    return getViewportForBounds(
      reveal.bounds,
      pane.width,
      pane.height,
      minZoom,
      maxZoom,
      REVEAL_AREA_PADDING,
    );
  }
  return {
    x: pane.width / 2 - reveal.x * reveal.zoom,
    y: pane.height / 2 - reveal.y * reveal.zoom,
    zoom: reveal.zoom,
  };
}

function revealEase(progress: number): number {
  return progress < 0.5
    ? 4 * progress * progress * progress
    : 1 - (-2 * progress + 2) ** 3 / 2;
}

function interpolateRevealViewport(
  from: Viewport,
  to: Viewport,
  pane: CanvasPaneSize,
  eased: number,
): Viewport {
  if (eased >= 1) return to;
  if (from.zoom === to.zoom) {
    return {
      x: from.x + (to.x - from.x) * eased,
      y: from.y + (to.y - from.y) * eased,
      zoom: to.zoom,
    };
  }
  const halfWidth = pane.width / 2;
  const halfHeight = pane.height / 2;
  const fromCenterX = (halfWidth - from.x) / from.zoom;
  const fromCenterY = (halfHeight - from.y) / from.zoom;
  const toCenterX = (halfWidth - to.x) / to.zoom;
  const toCenterY = (halfHeight - to.y) / to.zoom;
  const zoom = from.zoom * (to.zoom / from.zoom) ** eased;
  return {
    x: halfWidth - (fromCenterX + (toCenterX - fromCenterX) * eased) * zoom,
    y: halfHeight - (fromCenterY + (toCenterY - fromCenterY) * eased) * zoom,
    zoom,
  };
}

interface CanvasRevealController {
  readonly start: (reveal: RevealTarget) => void;
  readonly stop: () => void;
  readonly gliding: () => boolean;
  readonly onFlowSize: (next: CanvasPaneSize) => void;
}

/**
 * Glides the camera to a target and refits it if something, such as the
 * comments list opening, resizes the pane within {@link REVEAL_REFIT_WINDOW_MS}.
 * Every glide of this canvas goes through here.
 *
 * Driven frame by frame through `flow.setViewport` rather than a d3 transition
 * on React Flow's selection: `<ReactFlow viewport={shownViewport}>` syncs its
 * controlled viewport in a passive effect, and whenever the next animation
 * frame ticks ahead of that effect `syncViewport` calls `selection.interrupt()`,
 * cancelling any d3 transition in flight.
 */
function useCanvasReveal({
  flow,
  fallbackSize,
  setRevealingBoard,
  viewportRef,
  minZoom,
  maxZoom,
  suspended,
}: {
  readonly flow: ReactFlowInstance<CanvasFlowNode> | null;
  readonly fallbackSize: CanvasPaneSize;
  readonly setRevealingBoard: (path: string | null) => void;
  readonly viewportRef: { current: Viewport };
  readonly minZoom: number;
  readonly maxZoom: number;
  readonly suspended: boolean;
}): CanvasRevealController {
  const flowSizeRef = useRef<CanvasPaneSize>({ width: 0, height: 0 });
  // Read when a glide starts. A `start` that changed with the size would draw
  // every board and note again on each step of a resize.
  const fallbackSizeRef = useRef(fallbackSize);
  useLayoutEffect(() => {
    fallbackSizeRef.current = fallbackSize;
  }, [fallbackSize]);
  const activeRevealRef = useRef<RevealTarget | null>(null);
  const windowTimerRef = useRef<number | null>(null);
  const glideFrameRef = useRef<number | null>(null);

  const cancelGlide = useCallback((): void => {
    if (glideFrameRef.current !== null) {
      window.cancelAnimationFrame(glideFrameRef.current);
      glideFrameRef.current = null;
      setRevealingBoard(null);
    }
  }, [setRevealingBoard]);
  const clearWindow = useCallback((): void => {
    if (windowTimerRef.current !== null) {
      window.clearTimeout(windowTimerRef.current);
      windowTimerRef.current = null;
    }
  }, []);
  const stop = useCallback((): void => {
    activeRevealRef.current = null;
    clearWindow();
    cancelGlide();
  }, [clearWindow, cancelGlide]);
  const gliding = useCallback(
    (): boolean => glideFrameRef.current !== null,
    [],
  );

  useEffect(() => () => stop(), [stop]);
  useLayoutEffect(() => {
    if (suspended) cancelGlide();
  }, [suspended, cancelGlide]);

  const move = useCallback(
    (reveal: RevealTarget): void => {
      if (flow === null) return;
      const measured = flowSizeRef.current;
      const pane =
        measured.width > 0 && measured.height > 0
          ? measured
          : fallbackSizeRef.current;
      if (!(pane.width > 0 && pane.height > 0)) return;
      cancelGlide();
      if (reveal.kind === "point" && reveal.board !== undefined)
        setRevealingBoard(reveal.board);
      const from = viewportRef.current;
      const to = revealTargetViewport(reveal, pane, minZoom, maxZoom);
      const startedAt = performance.now();
      const step = (): void => {
        const elapsed = performance.now() - startedAt;
        if (elapsed >= REVEAL_GLIDE_MS) {
          glideFrameRef.current = null;
          setRevealingBoard(null);
          viewportRef.current = to;
          void flow.setViewport(to);
          return;
        }
        const next = interpolateRevealViewport(
          from,
          to,
          pane,
          revealEase(elapsed / REVEAL_GLIDE_MS),
        );
        viewportRef.current = next;
        glideFrameRef.current = window.requestAnimationFrame(step);
        void flow.setViewport(next);
      };
      glideFrameRef.current = window.requestAnimationFrame(step);
    },
    [flow, viewportRef, minZoom, maxZoom, cancelGlide, setRevealingBoard],
  );

  const start = useCallback(
    (reveal: RevealTarget): void => {
      clearWindow();
      activeRevealRef.current = reveal;
      move(reveal);
      windowTimerRef.current = window.setTimeout(() => {
        windowTimerRef.current = null;
        if (activeRevealRef.current === reveal) activeRevealRef.current = null;
      }, REVEAL_REFIT_WINDOW_MS);
    },
    [clearWindow, move],
  );

  const onFlowSize = useCallback(
    (next: CanvasPaneSize): void => {
      const previous = flowSizeRef.current;
      flowSizeRef.current = next;
      if (previous.width === next.width && previous.height === next.height)
        return;
      const active = activeRevealRef.current;
      if (active !== null && !suspended) move(active);
    },
    [suspended, move],
  );

  return { start, stop, gliding, onFlowSize };
}

/**
 * The expansion wraps the editor instead of living inside it, because the
 * editor READS it - `useArtifactEscape` registers the canvas's own Escape
 * modes with it - and a component cannot consume a context it renders the
 * provider for.
 */
export function CanvasArtifactEditor(props: CanvasArtifactEditorProps) {
  // A fact about the browser, so any one board's report speaks for them all.
  const [unsupported, setUnsupported] = useState(false);
  // One sentence for the whole tile: no board will draw, so no control works.
  if (unsupported)
    return (
      <div className="p-4 text-muted-foreground">
        {UNSUPPORTED_BROWSER_NOTICE}
      </div>
    );
  return (
    <ArtifactExpansion title="Canvas" commentsInline>
      <CanvasEditorSurface {...props} onUnsupported={setUnsupported} />
    </ArtifactExpansion>
  );
}

interface RemoteDrags {
  readonly remoteBoardDrags: ReadonlyMap<string, CanvasDragItemWire>;
  readonly remoteNoteDrags: ReadonlyMap<string, CanvasDragItemWire>;
}

function remoteDragsOn(
  page: string,
  drags: readonly CanvasRemoteDrag[],
): RemoteDrags {
  const boards = new Map<string, CanvasDragItemWire>();
  const notes = new Map<string, CanvasDragItemWire>();
  const onPage = drags
    .filter((drag) => drag.page === page)
    .sort((a, b) => a.updatedAtMs - b.updatedAtMs);
  for (const drag of onPage) {
    for (const item of drag.items) {
      if (item.kind === "board") boards.set(item.id, item);
      else notes.set(item.id, item);
    }
  }
  return { remoteBoardDrags: boards, remoteNoteDrags: notes };
}

function useRemoteCanvasPresence(
  presence: CanvasLayoutStorePort["presence"],
  page: string,
): RemoteDrags {
  const remotePresence = useSyncExternalStore(
    presence.subscribe,
    presence.getSnapshot,
    presence.getSnapshot,
  );
  return useMemo(
    () => remoteDragsOn(page, remotePresence.drags),
    [remotePresence.drags, page],
  );
}

function resolveBoardNodePosition(
  local: NodeInteraction | undefined,
  remoteDrag: CanvasDragItemWire | undefined,
  frame: { readonly x: number; readonly y: number },
): CanvasPoint {
  if (local?.position !== undefined) return local.position;
  if (remoteDrag !== undefined) return { x: remoteDrag.x, y: remoteDrag.y };
  return { x: frame.x, y: frame.y };
}

function resolveNoteNodePosition(
  local: NodeInteraction | undefined,
  remoteDrag: CanvasDragItemWire | undefined,
  note: CanvasNote,
): CanvasPoint {
  if (local?.position !== undefined) return local.position;
  if (remoteDrag !== undefined) {
    return {
      x: Math.min(remoteDrag.x, remoteDrag.x2 ?? remoteDrag.x),
      y: Math.min(remoteDrag.y, remoteDrag.y2 ?? remoteDrag.y),
    };
  }
  return notePosition(note);
}

function shownNoteFrame(
  note: CanvasNote,
  local: NodeInteraction | undefined,
  remoteDrag: CanvasDragItemWire | undefined,
): CanvasBoardFrame {
  const { x, y } = resolveNoteNodePosition(local, remoteDrag, note);
  const { width, height } = local?.dimensions ?? noteDimensions(note);
  return { x, y, w: width, h: height };
}

function placeNotes(
  notes: CanvasPageItems["notes"],
  interactions: Readonly<Record<string, NodeInteraction | undefined>>,
  remoteDrags: RemoteDrags["remoteNoteDrags"],
): ReadonlyMap<string, PlacedNote> {
  return new Map(
    notes.map(([id, note]) => {
      const local = interactions[`note:${id}`];
      const frame = shownNoteFrame(note, local, remoteDrags.get(id));
      return [id, { note, frame }];
    }),
  );
}

function placeBoards(
  page: string,
  boards: CanvasPageItems["boards"],
  interactions: Readonly<Record<string, NodeInteraction | undefined>>,
  remoteDrags: RemoteDrags["remoteBoardDrags"],
): ReadonlyMap<string, PlacedBoard> {
  return new Map(
    boards.map(([path, board]) => {
      const local = interactions[`board:${path}`];
      const resting = boardFrame(board);
      const { x, y } = resolveBoardNodePosition(
        local,
        remoteDrags.get(path),
        resting,
      );
      const w = local?.dimensions?.width ?? resting.w;
      const h = local?.dimensions?.height ?? resting.h;
      return [path, { page, frame: { x, y, w, h } }];
    }),
  );
}

function isBoardNodeHidden(
  path: string,
  activeFullscreen: string | null,
  pageBoards: readonly (readonly [string, CanvasBoard])[],
): boolean {
  if (activeFullscreen !== null) return path !== activeFullscreen;
  return !pageBoards.some(([item]) => item === path);
}

/**
 * Moves the keyboard into a playing board's frame on the app's own page.
 * Focusing its window is enough, and the element is only the fallback: once a
 * script has focused the element, Chromium goes on naming it as
 * `document.activeElement` after another frame has taken the keyboard. On iPad,
 * boards live in a second canvas page (`canvas-page.ts`) where moving the
 * keyboard needs a separate cross-view mechanism, so skip them here.
 */
function focusBoardFrame(iframe: HTMLIFrameElement): void {
  if (iframe.ownerDocument !== document) return;
  iframe.contentWindow?.focus();
  if (document.activeElement !== iframe) iframe.focus({ preventScroll: true });
}

/**
 * Whether the keyboard is on no control of its own: on the page's body, on the
 * canvas surface itself, or in one of its board frames. Play moves the
 * keyboard only then, so it never takes it from a field, a board being
 * renamed or another pane.
 */
function keyboardIsFree(surface: HTMLElement | null): boolean {
  const focused = document.activeElement;
  return (
    focused === document.body ||
    (surface !== null &&
      (focused === surface ||
        (focused instanceof HTMLIFrameElement && surface.contains(focused))))
  );
}

function buildBoardFlowNode(input: {
  readonly path: string;
  readonly board: CanvasBoard;
  readonly zIndex: number;
  readonly local: NodeInteraction | undefined;
  readonly remoteDrag: CanvasDragItemWire | undefined;
  readonly editingDisabled: boolean;
  readonly hidden: boolean;
  readonly live: boolean;
  readonly readMode: "visible" | "preload" | "paused";
  readonly play: boolean;
}): CanvasFlowNode {
  const frame = boardFrame(input.board);
  return {
    id: `board:${input.path}`,
    type: "board",
    position: resolveBoardNodePosition(input.local, input.remoteDrag, frame),
    width: input.local?.dimensions?.width ?? frame.w,
    height: input.local?.dimensions?.height ?? frame.h,
    measured: input.local?.measured,
    selected: !input.editingDisabled && (input.local?.selected ?? false),
    dragHandle: "[data-canvas-board-handle]",
    // Board removal belongs to the host file-write path; removing only
    // its map entry would be immediately undone by layout repair.
    deletable: false,
    zIndex: input.zIndex,
    style: { visibility: input.hidden ? "hidden" : "visible" },
    data: {
      path: input.path,
      board: input.board,
      note: null,
      live: input.live,
      readMode: input.readMode,
      play: input.play,
    },
  };
}

function buildNoteFlowNode(input: {
  readonly path: string;
  readonly note: CanvasNote;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly zIndex: number;
  readonly local: NodeInteraction | undefined;
  readonly editingDisabled: boolean;
  readonly activeFullscreen: string | null;
}): CanvasFlowNode {
  const { note } = input;
  return {
    id: `note:${input.path}`,
    type: note.type ?? "sticky",
    position: { x: input.x, y: input.y },
    width: input.w,
    height: input.h,
    measured: input.local?.measured,
    selected: !input.editingDisabled && (input.local?.selected ?? false),
    zIndex: input.zIndex,
    style: {
      visibility: input.activeFullscreen === null ? "visible" : "hidden",
      // React Flow gives a node's whole box the pointer. A mark's box covers
      // what it was drawn around, so only its ink takes it back. A Text's box
      // is where it can be picked and moved; with nothing to edit, as while
      // commenting, it is no wider than its words.
      ...(isInkNote(note) || (input.editingDisabled && note.type === "title")
        ? { pointerEvents: "none" as const }
        : {}),
    },
    data: {
      path: input.path,
      board: null,
      note,
      live: false,
      play: false,
    },
  };
}

/** Each board's or note's node as last built, with what it was built from. */
type BuiltNodes = WeakMap<
  CanvasBoard | CanvasNote,
  { readonly input: object; readonly node: CanvasFlowNode }
>;

/**
 * The node as last built, while nothing it is built from has changed. React
 * Flow draws a node again for every new object, so a change to one board must
 * leave the others theirs.
 */
function reuseNode<Input extends object>(
  built: BuiltNodes,
  item: CanvasBoard | CanvasNote,
  input: Input,
  build: (input: Input) => CanvasFlowNode,
): CanvasFlowNode {
  const last = built.get(item);
  if (last !== undefined && shallow(last.input, input)) return last.node;
  const node = build(input);
  built.set(item, { input, node });
  return node;
}

function CanvasWriteStatusBanner({
  tooLarge,
  hasRefusal,
  onDismiss,
}: {
  readonly tooLarge: boolean;
  readonly hasRefusal: boolean;
  readonly onDismiss: () => void;
}) {
  if (!tooLarge && !hasRefusal) return null;
  return (
    <div className="flex justify-center">
      <div
        role="status"
        className="pointer-events-auto flex max-w-lg items-center gap-2 rounded-md border border-destructive/40 bg-card px-3 py-1.5 text-ui-xs text-card-foreground shadow-sm"
      >
        <span>
          {hasRefusal
            ? "This canvas is too large to save new changes. Remove items to free space."
            : "This canvas is over its size limit. Remove items before adding more."}
        </span>
        {hasRefusal ? (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Dismiss size limit notice"
            onClick={onDismiss}
          >
            <X />
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function CanvasEditorSurface({
  artifactId,
  store,
  user,
  sourceForBoard,
  boardFiles,
  frameEvents,
  liveSlotBudget,
  boardByteLengths,
  viewOnly,
  onAddError,
  onUnsupported,
}: CanvasArtifactEditorProps & {
  readonly onUnsupported: (unsupported: boolean) => void;
}) {
  const state = useCanvasLayoutState(store);
  const readOnly = viewOnly === true || state.readOnly;
  const activeStore = useRef<CanvasLayoutStorePort | null>(null);
  useLayoutEffect(() => {
    activeStore.current = store;
    return () => {
      activeStore.current = null;
    };
  }, [store]);
  const snapshot = state.layout;
  const [chosenPage, setChosenPage] = useState<string | null>(null);
  const page = resolveCanvasPage(snapshot, chosenPage);
  // One instance serves the tile and the expanded view alike, so the canvas
  // lands once, when it opens, whichever of them shows it.
  const [pageViews] = useState(
    () =>
      new CanvasPageViews(
        page,
        canvasPageItems(snapshot, page, boardFiles).boards,
      ),
  );
  const [tool, setTool] = useState<CanvasTool>("select");
  // The colour last picked for a drawing. The next one starts in it, so
  // marking up a dark board does not mean recolouring every arrow.
  const [inkColor, setInkColor] = useState<string | null>(null);
  // One board plays in place at a time. The state is ephemeral by design:
  // never persisted or synced, and a page switch or reload stops it.
  const [playingBoard, setPlayingBoard] = useState<string | null>(null);
  const [commenting, setCommenting] = useState(false);
  const [pageErrors, setPageErrors] = useState<
    Readonly<Record<string, CanvasPageError | null | undefined>>
  >({});
  // Holding Space pans from any tool, as in design tools, without changing it.
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [editingNote, setEditingNote] = useState<string | null>(null);
  const [navigation, setNavigation] = useState<CanvasNodeActions["navigation"]>(
    {},
  );
  const [flow, setFlow] = useState<ReactFlowInstance<CanvasFlowNode> | null>(
    null,
  );
  const [viewport, setViewportState] = useState(pageViews.opening);
  // For callbacks that need the camera when they are called. One that depends
  // on `viewport` is new on every camera step, and through the node context or
  // the canvas view that draws every board and note again.
  const viewportRef = useRef(pageViews.opening);
  const setViewport = useCallback((next: Viewport): void => {
    viewportRef.current = next;
    setViewportState(next);
  }, []);
  const [settledViewport, setSettledViewport] = useState(pageViews.opening);
  const [interactions, setInteractions] = useState<
    Readonly<Record<string, NodeInteraction | undefined>>
  >({});
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  // Finish the focused inline edit before the read-only render removes it.
  useLayoutEffect(
    () =>
      store.subscribe(() => {
        if (!store.getSnapshot().readOnly) return;
        if (surfaceRef.current !== null) finishCanvasTyping(surfaceRef.current);
      }),
    [store],
  );
  const stageRef = useRef<HTMLDivElement>(null);
  const overlayLayerRef = useRef<HTMLDivElement>(null);
  const boardFramesRef = useRef(new Map<string, HTMLIFrameElement>());
  const readyBoardsRef = useRef(new Set<string>());
  const awaitingPlayFocusRef = useRef<string | null>(null);
  // A gesture scales the boards through React Flow's pane, not through a
  // wrapper around React Flow: React Flow measures fingers against its own
  // box, so that box has to stay where it is. The pane is found beside the
  // overlay layer, in whichever page the moving layer is drawn.
  const zoomLayers = useCallback(
    (): HTMLElement[] =>
      [
        overlayLayerRef.current?.parentElement?.querySelector<HTMLElement>(
          ".react-flow__pane",
        ),
        overlayLayerRef.current,
      ].filter((layer) => layer !== null && layer !== undefined),
    [],
  );
  const [seenViewport] = useState(() =>
    createCanvasSeenViewport(pageViews.opening),
  );
  const [size, setSize] = useState({ width: 0, height: 0 });
  const theme = useSyncExternalStore(
    subscribeResolvedTheme,
    getResolvedTheme,
    getResolvedTheme,
  );
  const pointer = useCanvasPointer({
    presence: store.presence,
    page,
    user,
  });
  const { remoteBoardDrags, remoteNoteDrags } = useRemoteCanvasPresence(
    store.presence,
    page,
  );
  const dragPublisher = useMemo(
    () =>
      createCursorThrottle<readonly CanvasDragItemWire[]>((dragItems) => {
        store.presence.publishDrag(page, user, dragItems);
      }),
    [store.presence, page, user],
  );
  const endLiveDrag = useCallback((): void => {
    dragPublisher.cancel();
    store.presence.endDrag(page);
  }, [dragPublisher, store.presence, page]);
  useEffect(() => endLiveDrag, [endLiveDrag]);
  useEffect(() => {
    const stage = stageRef.current;
    if (stage === null) return;
    const measure = (): void => {
      const width = stage.clientWidth;
      const height = stage.clientHeight;
      // A hidden pane measures zero. Preserve its view so revealing it does
      // not evict boards before ResizeObserver delivers its visible size.
      if (width > 0 && height > 0) setSize({ width, height });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    measure();
    return () => observer.disconnect();
  }, []);
  const items = useMemo(
    () => canvasPageItems(snapshot, page, boardFiles),
    [snapshot, page, boardFiles],
  );
  const drawn = useMemo(
    () => canvasDrawnItems(snapshot, boardFiles),
    [snapshot, boardFiles],
  );
  const presentationSnapshot = useMemo(() => {
    if (boardFiles === null) return snapshot;
    const boards = Object.fromEntries(
      Object.entries(snapshot.boards).filter(([path]) => boardFiles.has(path)),
    );
    return { ...snapshot, boards };
  }, [snapshot, boardFiles]);
  const {
    presentation,
    activeFullscreen,
    setFullscreen,
    closeFullscreen,
    setSurface,
    sizing,
    setSizing,
    rememberBoard,
    setRevealingBoard,
    liveBoards,
    activeBoards,
    onBoardStatus,
    renderedBoards,
    shownViewport,
  } = useCanvasPresentation({
    snapshot: presentationSnapshot,
    items,
    boardByteLengths,
    liveSlotBudget,
    size,
    viewport,
    settledViewport,
    playingBoard,
  });
  useWholeScreen(presentation.fullscreen);
  const controlsPlace = useCanvasControlsPlace(readOnly, activeFullscreen);
  const setSurfaceRef = useCallback(
    (node: HTMLDivElement | null): void => {
      surfaceRef.current = node;
      setSurface(node);
    },
    [setSurface],
  );
  // A passive effect, not a layout one: focusing the frame makes the focus
  // relay replay a press on it, and React Flow takes this render's
  // `onNodesChange` (which knows the board now plays) in its own passive
  // effect, which runs first as a child's. Focused earlier, that press would
  // reach the previous `changeNodes` and select the board.
  useEffect(() => {
    if (playingBoard === null || activeFullscreen !== null) return;
    const iframe = boardFramesRef.current.get(playingBoard);
    if (iframe !== undefined && readyBoardsRef.current.has(playingBoard)) {
      awaitingPlayFocusRef.current = null;
      if (keyboardIsFree(surfaceRef.current)) focusBoardFrame(iframe);
    } else {
      awaitingPlayFocusRef.current = playingBoard;
      // The Play button just unmounted; keep Escape working while the board loads.
      if (document.activeElement === document.body)
        surfaceRef.current?.focus({ preventScroll: true });
    }
    return () => {
      awaitingPlayFocusRef.current = null;
      // Only the keyboard Play gave a board comes back to the canvas: full
      // view opened over a playing board has already focused its exit button.
      if (keyboardIsFree(surfaceRef.current))
        surfaceRef.current?.focus({ preventScroll: true });
    };
  }, [playingBoard, activeFullscreen]);
  const [drawnInCanvasPage, setDrawnInCanvasPage] = useState(false);
  usePublishVisibleCanvasCounts(
    artifactId,
    snapshot.order.length,
    liveBoards.size,
    drawnInCanvasPage,
  );
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (stage === null) return;
    stage.scrollTop = 0;
    stage.scrollLeft = 0;
  }, [activeFullscreen, sizing]);
  const {
    activeTool,
    editingDisabled,
    toolsHidden,
    cursorClassName,
    movingLayerClassName,
  } = useMemo(
    () => canvasInteractionMode({ readOnly, commenting, spaceHeld, tool }),
    [readOnly, commenting, spaceHeld, tool],
  );
  const placedNotes = useMemo<ReadonlyMap<string, PlacedNote>>(
    () => placeNotes(items.notes, interactions, remoteNoteDrags),
    [items.notes, interactions, remoteNoteDrags],
  );
  const placedBoards = useMemo(
    () => placeBoards(page, items.boards, interactions, remoteBoardDrags),
    [page, items.boards, interactions, remoteBoardDrags],
  );
  const selectEnabled = canvasSelectionEnabled(readOnly, activeTool);
  const commentMode = canvasCommentMode(activeTool, frameEvents);
  // A canvas that is only viewed still takes comments.
  const ignoresPresses = readOnly && !commentMode;
  const [builtNodes] = useState<BuiltNodes>(() => new WeakMap());
  const nodes = useMemo<CanvasFlowNode[]>(
    () => [
      ...renderedBoards.map(([path, board]): CanvasFlowNode =>
        reuseNode(
          builtNodes,
          board,
          {
            path,
            board,
            // Where boards overlap, the later one in reading order is on top.
            zIndex: snapshot.order.indexOf(path),
            local: interactions[`board:${path}`],
            remoteDrag: remoteBoardDrags.get(path),
            editingDisabled,
            hidden: isBoardNodeHidden(path, activeFullscreen, items.boards),
            live: liveBoards.has(path),
            readMode: activeBoards.get(path) ?? "paused",
            play: playingBoard === path,
          },
          buildBoardFlowNode,
        ),
      ),
      ...Array.from(placedNotes, ([path, { note, frame }]): CanvasFlowNode =>
        reuseNode(
          builtNodes,
          note,
          {
            path,
            note,
            // By value: every note is placed anew when one of them changes.
            ...frame,
            zIndex: snapshot.order.length,
            local: interactions[`note:${path}`],
            editingDisabled,
            activeFullscreen,
          },
          buildNoteFlowNode,
        ),
      ),
    ],
    [
      builtNodes,
      items,
      snapshot.order,
      renderedBoards,
      interactions,
      remoteBoardDrags,
      placedNotes,
      liveBoards,
      activeBoards,
      editingDisabled,
      playingBoard,
      activeFullscreen,
    ],
  );
  const changeNodes = useCallback(
    (changes: Iterable<NodeChange<CanvasFlowNode>>): void => {
      // A playing board is being tried out, not edited: the press the focus
      // relay replays on its frame when Play gives it the keyboard, or a click
      // inside it, must not select it, or the first Escape would only clear
      // that selection instead of stopping Play.
      const playingNode =
        playingBoard === null ? null : `board:${playingBoard}`;
      setInteractions((previous) => {
        const next = { ...previous };
        for (const change of changes) {
          // React Flow has already marked its own copy of the board selected,
          // and reads ours again only from a new node. So a refused selection
          // is stored too: skipped, dragging the others would move the board.
          if (change.type === "select")
            next[change.id] = {
              ...next[change.id],
              selected: change.id !== playingNode && change.selected,
            };
          // Resize positions have no dragging flag. Keep them until the resize
          // commits; measurement-only dimensions must not clear that origin.
          if (change.type === "position" && change.position !== undefined)
            next[change.id] = {
              ...next[change.id],
              position: change.dragging === false ? undefined : change.position,
            };
          // XYResizer reads measured, not width/height. Controlled nodes must
          // retain observations even when the change is not an active resize.
          if (change.type === "dimensions" && change.dimensions !== undefined)
            next[change.id] = {
              ...next[change.id],
              measured: change.dimensions,
            };
          if (change.type === "dimensions" && change.resizing === true)
            next[change.id] = {
              ...next[change.id],
              dimensions: change.dimensions,
            };
          if (change.type === "dimensions" && change.resizing === false)
            next[change.id] = {
              ...next[change.id],
              position: undefined,
              dimensions: undefined,
            };
        }
        return next;
      });
    },
    [playingBoard],
  );
  const {
    start: startReveal,
    stop: stopReveal,
    gliding: revealGliding,
    onFlowSize,
  } = useCanvasReveal({
    flow,
    fallbackSize: size,
    setRevealingBoard,
    viewportRef,
    minZoom: presentation.minZoom,
    maxZoom: presentation.maxZoom,
    suspended: activeFullscreen !== null,
  });
  const {
    push: pushWheel,
    follow: followPinch,
    cancel: cancelWheel,
    settling: wheelSettling,
    onShown: onShownViewport,
    seenPoint,
  } = useCanvasWheelCamera({
    flow,
    stageRef,
    zoomLayers,
    // A fullscreen board owns the viewport; a move queued before it took
    // over must not land under it.
    suspended: activeFullscreen !== null,
    viewport,
    onMove: setViewport,
    onSettle: setSettledViewport,
    onSeen: seenViewport.show,
  });
  const toCanvas = useCallback(
    (point: CanvasPoint): CanvasPoint =>
      flow === null ? point : seenPoint(flow.screenToFlowPosition(point)),
    [flow, seenPoint],
  );
  // Every camera move that takes over the view calls this, so it also ends a
  // reveal still waiting to refit to a pane that is changing size. It hands a
  // zoom still on the layer to `viewportRef`, so read the camera after it.
  const cancelWheelSettlement = useCallback((): void => {
    stopReveal();
    cancelWheel();
  }, [stopReveal, cancelWheel]);
  useKeepCommentedSpotInView({
    boards: snapshot.boards,
    notes: snapshot.notes,
    page,
    pages: snapshot.pages,
    size,
    fullscreen: presentation.fullscreen,
    shownViewport,
    stageRef,
    viewportRef,
    flow,
    takeCamera: cancelWheelSettlement,
  });
  // A wheel step is the person moving the camera themselves, so it ends a
  // reveal too: our own wheel handling never reaches React Flow's input
  // move start, which calls the cancel above.
  const pushWheelStep = useCallback(
    (step: CanvasWheelStep): void => {
      stopReveal();
      pushWheel(step);
    },
    [stopReveal, pushWheel],
  );
  // A canvas often opens before its boards do. A layout effect, so a page
  // that lands on its first board is never drawn anywhere else first. React
  // Flow is handed the view and reports it back, as it does any other move.
  useLayoutEffect(() => {
    pageViews.follow(page, chosenPage);
    if (flow === null) return;
    const landed = pageViews.boardArrived(page, items.boards, viewport);
    if (landed === null) return;
    cancelWheelSettlement();
    void flow.setViewport(landed);
  }, [
    pageViews,
    page,
    chosenPage,
    flow,
    items.boards,
    viewport,
    cancelWheelSettlement,
  ]);
  const centerBoard = useCallback(
    (path: string): void => {
      const board = snapshot.boards[path];
      if (!Object.hasOwn(snapshot.boards, path)) return;
      const boardPage = canvasItemPage(snapshot.pages, board);
      cancelWheelSettlement();
      const current = viewportRef.current;
      pageViews.moveTo(boardPage, current);
      setChosenPage(boardPage);
      const frame = boardFrame(board);
      const x = frame.x + frame.w / 2;
      const y = frame.y + frame.h / 2;
      const zoom = Math.min(1, current.zoom);
      // A move on the current page glides so the eye can follow it. Between
      // pages it jumps: another page's boards are shown, so a glide would have
      // nothing to follow.
      if (boardPage === page)
        startReveal({ kind: "point", board: path, x, y, zoom });
      else void flow?.setCenter(x, y, { zoom });
    },
    [
      snapshot.boards,
      snapshot.pages,
      flow,
      page,
      pageViews,
      cancelWheelSettlement,
      startReveal,
    ],
  );
  const stopPlay = useCallback((): void => {
    if (playingBoard === null) return;
    setPlayingBoard(null);
    // Clearing the entry resets a board the played document navigated away
    // from; its frame remounts its own source.
    setNavigation((previous) => {
      if (previous[playingBoard] === undefined) return previous;
      const next = { ...previous };
      delete next[playingBoard];
      return next;
    });
  }, [playingBoard]);
  /** Turns the canvas to a page, at the view the person left there. */
  const turnToPage = useCallback(
    (id: string): void => {
      setChosenPage(id);
      if (id === page) return;
      // Ends a running gesture first, so the page left keeps the view on screen.
      cancelWheelSettlement();
      const shown = pageViews.switchTo(
        id,
        canvasPageItems(snapshot, id, boardFiles).boards,
        viewportRef.current,
      );
      // A copy, as this can be an object React Flow was given or has reported
      // before. It takes no move from the first, and can take the second for an
      // old report of its own.
      setViewport({ ...shown });
      setSettledViewport(shown);
    },
    [snapshot, boardFiles, page, pageViews, cancelWheelSettlement, setViewport],
  );
  const revealCanvasPin = useCallback(
    (pageId: string, pin: StackedPin, board: string | null): boolean => {
      // A vanished page keeps the sidebar thread where it is: no silent
      // relocation to another page. A canvas without pages is drawn as "".
      const isDrawn =
        snapshot.pages.length === 0
          ? pageId === ""
          : snapshot.pages.some((item) => item.id === pageId);
      if (flow === null || !isDrawn) return false;
      cancelWheelSettlement();
      const current = viewportRef.current;
      pageViews.moveTo(pageId, current);
      if (pageId !== page) stopPlay();
      // The pins of a board being tried out wait for comment mode, and someone
      // who asked to see a comment on it is no longer trying it out.
      if (board !== null && board === playingBoard) setCommenting(true);
      // A fullscreen board shows no point pin: leave fullscreen before
      // revealing the spot.
      setChosenPage(pageId);
      const zoom = Math.min(1, current.zoom);
      const { x } = pin.box;
      const y = pin.box.y + pinStackDrop(pin) / zoom;
      if (activeFullscreen !== null) {
        closeFullscreen();
        // While fullscreen, onMove ignores the flow's viewport events, so
        // setCenter would be snapped back by the controlled viewport on the
        // next render. Write the centered viewport through the controlled
        // state instead, batched with the close.
        const centered = {
          x: size.width / 2 - x * zoom,
          y: size.height / 2 - y * zoom,
          zoom,
        };
        setViewport(centered);
        setSettledViewport(centered);
        return true;
      }
      startReveal({ kind: "point", x, y, zoom });
      return true;
    },
    [
      flow,
      snapshot.pages,
      page,
      pageViews,
      stopPlay,
      playingBoard,
      cancelWheelSettlement,
      startReveal,
      size,
      activeFullscreen,
      closeFullscreen,
      setViewport,
    ],
  );
  const notePages = useMemo(() => {
    return new Map(
      Object.entries(snapshot.notes).map(([id, note]) => [
        id,
        canvasItemPage(snapshot.pages, note),
      ]),
    );
  }, [snapshot]);
  const placedOn = useCallback(
    (pageId: string): PlacedCanvasItems => {
      const { drags } = store.presence.getSnapshot();
      const { notes, boards } = canvasPageItems(snapshot, pageId, null);
      const remote = remoteDragsOn(pageId, drags);
      return {
        notes: placeNotes(notes, {}, remote.remoteNoteDrags),
        boards: placeBoards(pageId, boards, {}, remote.remoteBoardDrags),
      };
    },
    [snapshot, store.presence],
  );
  const restingBoards = useMemo<ReadonlyMap<string, PlacedBoard>>(
    () =>
      new Map(
        drawn.boards.map((path) => {
          const board = snapshot.boards[path];
          return [
            path,
            {
              page: canvasItemPage(snapshot.pages, board),
              frame: boardFrame(board),
            },
          ];
        }),
      ),
    [snapshot, drawn],
  );
  const revealCommentBoard = useCallback(
    (path: string): boolean => {
      if (flow === null || !Object.hasOwn(snapshot.boards, path)) return false;
      const board = snapshot.boards[path];
      rememberBoard(path);
      const boardPage = canvasItemPage(snapshot.pages, board);
      if (boardPage !== page) stopPlay();
      if (activeFullscreen !== null) {
        // For when full view closes: the board is on the canvas then too.
        turnToPage(boardPage);
        setFullscreen(path);
        return true;
      }
      cancelWheelSettlement();
      pageViews.moveTo(boardPage, viewportRef.current);
      setChosenPage(boardPage);
      // Where it is now, someone else's drag included.
      const frame =
        placedOn(boardPage).boards.get(path)?.frame ?? boardFrame(board);
      startReveal({
        kind: "area",
        bounds: { x: frame.x, y: frame.y, width: frame.w, height: frame.h },
      });
      return true;
    },
    [
      snapshot.boards,
      snapshot.pages,
      page,
      pageViews,
      stopPlay,
      cancelWheelSettlement,
      startReveal,
      placedOn,
      flow,
      rememberBoard,
      turnToPage,
      activeFullscreen,
      setFullscreen,
    ],
  );
  /** For an Escape, which lets go of what is selected first. */
  const stopPlayUnlessSelected = (): boolean => {
    const selectionHeld =
      frameEvents?.holdsElement?.() === true ||
      nodes.some((node) => node.selected);
    if (selectionHeld || playingBoard === null) return false;
    stopPlay();
    return true;
  };
  const commentedSurface = useCanvasCommentedSurface({
    snapshot,
    drawnItems: drawn,
    nodes,
    page,
    stageRef,
    seen: seenViewport,
    fullscreenBoard: activeFullscreen,
    revealBoard: revealCommentBoard,
    // A draft's box shows on a board being tried out too: no comment mode.
    revealPoint: (pageId, pin) => void revealCanvasPin(pageId, pin, null),
    takeEscape: stopPlayUnlessSelected,
    inPage: frameEvents?.commentedInPage ?? NO_COMMENTED_PAGES,
  });
  const commentSurfaces = canvasCommentSurfaces({
    events: frameEvents,
    fullscreen: presentation.fullscreen,
    page,
    viewport,
    placedNotes,
    placedBoards,
    surface: commentedSurface,
  });
  const clearNodeSelection = useCallback((): void => {
    setEditingNote(null);
    setInteractions((previous) => {
      const next: Record<string, NodeInteraction | undefined> = {};
      for (const [key, value] of Object.entries(previous))
        next[key] = value === undefined ? value : { ...value, selected: false };
      return next;
    });
  }, []);
  // Deliberately no camera move: Play applies to the board where it lies,
  // and the person keeps the viewport they had. Playing another board stops
  // the first — one board plays at a time.
  const startPlay = useCallback(
    (path: string): void => {
      clearNodeSelection();
      frameEvents?.onBoardSelect?.(null);
      // Switching play stops the outgoing board like its stop button would:
      // clearing its navigation entry remounts its own source.
      const outgoing = playingBoard;
      if (outgoing !== null && outgoing !== path)
        setNavigation((entries) => {
          if (entries[outgoing] === undefined) return entries;
          const next = { ...entries };
          delete next[outgoing];
          return next;
        });
      setPlayingBoard(path);
      setCommenting(false);
      setSpaceHeld(false);
      rememberBoard(path);
    },
    [clearNodeSelection, frameEvents, playingBoard, rememberBoard],
  );
  // Fullscreen is orthogonal to in-place play: it is its own play surface and
  // leaving it changes nothing on the canvas.
  const openFullscreen = useCallback(
    (path: string): void => {
      clearNodeSelection();
      frameEvents?.onBoardSelect?.(null);
      setSpaceHeld(false);
      rememberBoard(path);
      // Otherwise the canvas's size changing as full view closes would refit
      // a reveal from before it opened.
      stopReveal();
      setFullscreen(path);
    },
    [clearNodeSelection, frameEvents, rememberBoard, setFullscreen, stopReveal],
  );
  const onShow = useRef({ page, activeFullscreen, playingBoard });
  useLayoutEffect(() => {
    const before = onShow.current;
    onShow.current = { page, activeFullscreen, playingBoard };
    if (!shallow(before, onShow.current)) countTurn();
  }, [page, activeFullscreen, playingBoard]);
  useEffect(() => {
    frameEvents?.onCanvasView?.({
      tool: commenting ? "comment" : tool,
      // Only fullscreen covers the canvas; an in-place playing board leaves
      // the rest of the page editable, pasting included.
      play: activeFullscreen !== null,
      playedBoard: activeFullscreen ?? playingBoard,
      page,
      commenting,
      setCommenting,
      outlinesSelection: canvasSelectionEnabled(readOnly, tool),
      order: snapshot.order,
      drawn,
      sourceForBoard,
      revealBoard: revealCommentBoard,
      notePages,
      placedOn,
      placedBoards: restingBoards,
      revealCanvasPin,
      clearNodeSelection,
    });
    return () => frameEvents?.onCanvasView?.(null);
  }, [
    frameEvents,
    tool,
    page,
    activeFullscreen,
    playingBoard,
    commenting,
    readOnly,
    snapshot.order,
    drawn,
    sourceForBoard,
    revealCommentBoard,
    notePages,
    placedOn,
    restingBoards,
    revealCanvasPin,
    clearNodeSelection,
  ]);
  const zoomAt = useCallback(
    (delta: number, point: CanvasPoint): void => {
      if (activeFullscreen === null)
        pushWheelStep({ kind: "zoom", delta, point });
    },
    [activeFullscreen, pushWheelStep],
  );
  // Wheel panning is our own handler, not xyflow's panOnScroll, so its feel
  // is the same everywhere: the same path takes the playing board's
  // forwarded fall-through gestures.
  const panBy = useCallback(
    (dx: number, dy: number): void => {
      // A fullscreen board's fall-through gesture scrolls the stage that
      // holds it (Fill width overflows there), uncapped like native scroll.
      if (activeFullscreen !== null) {
        stageRef.current?.scrollBy({ left: dx, top: dy, behavior: "instant" });
        return;
      }
      pushWheelStep({ kind: "pan", dx, dy });
    },
    [activeFullscreen, pushWheelStep],
  );
  useEffect(() => {
    const stage = stageRef.current;
    if (stage === null) return;
    const wheel = (event: WheelEvent): void => {
      const unit = wheelUnit(event.deltaMode, stage.clientHeight);
      if (event.ctrlKey) {
        event.preventDefault();
        event.stopPropagation();
        zoomAt(event.deltaY * unit, { x: event.clientX, y: event.clientY });
        return;
      }
      if (activeFullscreen !== null) return;
      // The playing board's document takes its own wheel; what it cannot
      // scroll by comes back through the bridge as a pan.
      const origin = wheelOrigin(event);
      if (origin !== null && origin.closest(".canvas-nowheel") !== null) return;
      event.preventDefault();
      event.stopPropagation();
      const dx = event.deltaX * unit;
      const dy = event.deltaY * unit;
      // Shift turns a mouse's vertical wheel into a horizontal pan.
      if (event.shiftKey && dx === 0) panBy(dy, 0);
      else panBy(dx, dy);
    };
    stage.addEventListener("wheel", wheel, { passive: false, capture: true });
    return () => stage.removeEventListener("wheel", wheel, true);
  }, [zoomAt, panBy, activeFullscreen]);
  const boardEvents = useMemo<CanvasFrameEvents>(
    () => ({
      ...frameEvents,
      onZoom: zoomAt,
      onPan: (gesture) => panBy(gesture.dx, gesture.dy),
      onHitShown: (clientY) => {
        const stage = stageRef.current?.getBoundingClientRect();
        if (stage !== undefined)
          panBy(0, clientY - stage.top - stage.height / 2);
      },
      onPageError: (path, error) => {
        setPageErrors((previous) => ({ ...previous, [path]: error }));
        frameEvents?.onPageError?.(path, error);
      },
      onBridge: (path, bridge) => {
        setPageErrors((previous) =>
          previous[path] === null || previous[path] === undefined
            ? previous
            : { ...previous, [path]: null },
        );
        if (bridge !== null && Object.hasOwn(snapshot.boards, path))
          frameEvents?.onBoardPage?.(
            path,
            canvasItemPage(snapshot.pages, snapshot.boards[path]) || null,
          );
        frameEvents?.onBridge(path, bridge);
      },
      onFrame: (path, iframe) => {
        if (iframe === null) {
          // A reload takes the playing board's frame away with the keyboard in
          // it: the page replacing it gets the keyboard once it is ready.
          if (
            playingBoard === path &&
            boardFramesRef.current.get(path) === document.activeElement
          )
            awaitingPlayFocusRef.current = path;
          boardFramesRef.current.delete(path);
        } else {
          // The same frame, handed back because these events were rebuilt.
          if (
            awaitingPlayFocusRef.current === path &&
            iframe === document.activeElement
          )
            awaitingPlayFocusRef.current = null;
          boardFramesRef.current.set(path, iframe);
        }
        frameEvents?.onFrame?.(path, iframe);
      },
      onStatus: (path, status) => {
        if (status === "ready") readyBoardsRef.current.add(path);
        else readyBoardsRef.current.delete(path);
        if (
          status === "ready" &&
          awaitingPlayFocusRef.current === path &&
          activeFullscreen === null
        ) {
          awaitingPlayFocusRef.current = null;
          const iframe = boardFramesRef.current.get(path);
          if (iframe !== undefined && keyboardIsFree(surfaceRef.current))
            focusBoardFrame(iframe);
        }
        if (status === "unsupported") onUnsupported(true);
        onBoardStatus(path, status);
        frameEvents?.onStatus(path, status);
      },
      onEditPointer: (path, point) => {
        if (!ignoresPresses) frameEvents?.onEditPointer(path, point);
      },
      onAddError: (path, error) => {
        if (readOnly) return;
        onAddError?.(path, error);
        frameEvents?.onAddError?.(path, error);
      },
      onRelativeLink: (path, href) => {
        const target = resolveCanvasBoardLink(
          path,
          href,
          Object.keys(snapshot.boards),
        );
        if (target !== null) {
          rememberBoard(target.path);
          const hop = playingBoard === path && target.path !== path;
          setNavigation((previous) => {
            const next = {
              ...previous,
              [target.path]: {
                search: target.search,
                hash: target.hash,
                visit: (previous[target.path]?.visit ?? 0) + 1,
              },
            };
            // Play leaving the source board resets it, like a stop would.
            if (hop) delete next[path];
            return next;
          });
          if (activeFullscreen !== null) setFullscreen(target.path);
          else if (hop) {
            // A link hop moves play to the target and reveals it once; a
            // same-board link navigates inside the frame with no camera move.
            setPlayingBoard(target.path);
            centerBoard(target.path);
          }
        }
        frameEvents?.onRelativeLink?.(path, href);
      },
    }),
    [
      frameEvents,
      onBoardStatus,
      onUnsupported,
      readOnly,
      ignoresPresses,
      onAddError,
      snapshot.boards,
      snapshot.pages,
      activeFullscreen,
      playingBoard,
      centerBoard,
      rememberBoard,
      zoomAt,
      panBy,
      setFullscreen,
    ],
  );
  // A comment-mode click outside the boards: on an item drawn there, which the
  // comment is then tied to, or on blank canvas.
  const pinComment = useCallback(
    (
      event: { readonly clientX: number; readonly clientY: number },
      on: CommentedNote | null,
    ): void => {
      frameEvents?.onPaneComment?.({
        canvas: toCanvas({ x: event.clientX, y: event.clientY }),
        page,
        on,
      });
    },
    [frameEvents, toCanvas, page],
  );
  // The one handler React Flow gives every node: a new one draws them all.
  const clickNode = useCallback<NodeMouseHandler<CanvasFlowNode>>(
    (event, node) => {
      const { board, note, path } = node.data;
      if (controlsPlace === "row" && !commentMode && board !== null) {
        // Nothing here is edited, so a tap opens the board. The buttons over
        // it act for themselves, and a press replayed from a playing board
        // was for its page.
        if (
          !isRelayedGuestFramePress(event.nativeEvent) &&
          !(isElement(event.target) && event.target.closest("button") !== null)
        )
          openFullscreen(path);
        return;
      }
      if (ignoresPresses) return;
      if (board !== null) frameEvents?.onBoardSelect?.(path);
      else if (commentMode && note !== null)
        pinComment(event, { noteId: path, quote: canvasNoteQuote(note) });
    },
    [
      controlsPlace,
      openFullscreen,
      ignoresPresses,
      frameEvents,
      commentMode,
      pinComment,
    ],
  );
  const actions = useMemo<CanvasNodeActions>(
    () => ({
      sourceForBoard,
      viewOnly: readOnly || commenting,
      selectionEnabled: selectEnabled || (commentMode && !ignoresPresses),
      commentMode,
      panMode: activeTool === "hand" && !readOnly,
      onAddError: (path, error) => {
        if (readOnly) return;
        onAddError?.(path, error);
        frameEvents?.onAddError?.(path, error);
      },
      frameEvents: boardEvents,
      textHistory: store,
      fullscreen: openFullscreen,
      fullscreenPath: activeFullscreen,
      startPlay,
      stopPlay,
      playingBoard,
      navigation,
      renameBoard: (path, title) => {
        if (!viewOnly && activeStore.current === store)
          store.renameBoard(path, title);
      },
      setNoteText: (id, text) => {
        if (viewOnly || activeStore.current !== store) return;
        if (Object.hasOwn(store.getLatestLayout().notes, id))
          store.setNoteText(id, text);
      },
      removeNote: (id) => {
        if (viewOnly || activeStore.current !== store) return;
        if (Object.hasOwn(store.getLatestLayout().notes, id))
          store.removeNotes([id]);
      },
      updateNote: (id, patch) => {
        // The item as the store has it now: the bar pressed may be of a
        // render that is behind it.
        const { notes } = store.getLatestLayout();
        if (!Object.hasOwn(notes, id)) return;
        const note = notes[id];
        // The bar sends a colour by itself. One the item already shows
        // changes nothing to see, so it must not leave a step for Undo either.
        if (patch.color === shownNoteColor(note)) return;
        store.updateNote(id, patch, false);
        if (patch.color !== undefined && isInkNote(note))
          setInkColor(patch.color);
      },
      growNoteHeight: (id, height) => {
        if (Object.hasOwn(store.getLatestLayout().notes, id))
          store.updateNote(id, { h: height }, true);
      },
      editingNote: commenting ? null : editingNote,
      setEditingNote,
      fitBoardHeight: (path, height) => {
        // Only a board the agent left without a height is fitted, once: the
        // write gives it one, so later content changes never resize it.
        // Read the live store layout, not this render's snapshot: a resize or a
        // peer's edit may already have given the board a height.
        if (readOnly || activeStore.current !== store || !store.isActive())
          return;
        const current = store.getLatestLayout();
        if (
          !Object.hasOwn(current.boards, path) ||
          current.boards[path].h !== undefined
        )
          return;
        const frame = boardFrame(current.boards[path]);
        store.resizeBoard(path, { ...frame, h: Math.round(height) }, true);
      },
      resize: (id, frame) => {
        // XYResizer may deliver the gesture-start callback after a replacement
        // store or remote edit. Commit only to this view's active store.
        if (activeStore.current !== store || !store.isActive()) return;
        const current = store.getLatestLayout();
        if (id.startsWith("board:")) {
          const path = id.slice(6);
          if (Object.hasOwn(current.boards, path))
            store.resizeBoard(
              path,
              {
                x: frame.x,
                y: frame.y,
                w: frame.width,
                h: frame.height,
              },
              false,
            );
        } else {
          const path = id.slice(5);
          if (Object.hasOwn(current.notes, path))
            store.updateNote(
              path,
              resizedNote(current.notes[path], frame),
              false,
            );
        }
        setInteractions((previous) => ({
          ...previous,
          [id]: { ...previous[id], position: undefined, dimensions: undefined },
        }));
      },
    }),
    [
      sourceForBoard,
      selectEnabled,
      activeTool,
      commentMode,
      frameEvents,
      boardEvents,
      readOnly,
      ignoresPresses,
      onAddError,
      store,
      viewOnly,
      editingNote,
      commenting,
      openFullscreen,
      activeFullscreen,
      startPlay,
      stopPlay,
      playingBoard,
      navigation,
    ],
  );
  const setPage = (id: string): void => {
    pointer.clear();
    endLiveDrag();
    stopPlay();
    setInteractions({});
    turnToPage(id);
  };
  // Arming a tool never stops play; only the stop icon, Escape with nothing
  // more local to do, a play elsewhere, a link hop or a page switch does.
  const chooseTool = (next: CanvasTool): void => {
    if (
      commenting &&
      next !== "comment" &&
      frameEvents?.onLeaveCommentMode?.() === false
    )
      return;
    setCommenting(next === "comment");
    if (next !== "comment") setTool(next);
  };
  const createNote = (note: CanvasNote): void => {
    const id = crypto.randomUUID();
    const ink = inkColor !== null && isInkNote(note) ? { color: inkColor } : {};
    store.addNote(id, { ...note, ...ink, page });
    if (!SELECT_AFTER_CREATE.has(note.type ?? "sticky")) return;
    // The new item replaces whatever was selected, so the note bar
    // describes it rather than the board picked before.
    frameEvents?.onBoardSelect?.(null);
    clearNodeSelection();
    setInteractions((previous) => ({
      ...previous,
      [`note:${id}`]: { selected: true },
    }));
    if (TYPE_AFTER_CREATE.has(note.type ?? "sticky")) setEditingNote(id);
    setTool("select");
  };
  const selectedNotes = nodes.filter(
    (node) => node.selected && node.data.note !== null,
  );
  const selectedBoards = nodes.filter(
    (node) => node.selected && node.data.board !== null,
  );
  const deleteSelectedNotes = (event: KeyboardEvent): void => {
    if (selectedNotes.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    focusCanvasAround(event.target);
    store.removeNotes(selectedNotes.map((node) => node.data.path));
  };
  // Most-local first: an armed tool disarms, then the selection steps out
  // (element, then board — the selection provider handles that further
  // along, so the event is let through), and only an Escape with nothing
  // closer to undo stops the playing board.
  const escapeCanvas = (event: KeyboardEvent): void => {
    if (!readOnly && tool !== "select") {
      chooseTool("select");
      return;
    }
    if (stopPlayUnlessSelected()) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  useArtifactEscape((event) => {
    // Text fields own Escape: note text commits on blur, while names cancel.
    // Keep the dialog open and let the target handle the original event.
    if (
      event.target instanceof Element &&
      event.target.closest("input, textarea, [contenteditable=true]")
    )
      return true;
    if (activeFullscreen !== null) {
      closeFullscreen();
      return true;
    }
    if (!readOnly && tool !== "select") {
      chooseTool("select");
      return true;
    }
    if (selectedNotes.length > 0 || selectedBoards.length > 0) {
      setInteractions((previous) =>
        Object.fromEntries(
          Object.entries(previous).map(([key, value]) => [
            key,
            { ...value, selected: false },
          ]),
        ),
      );
      return true;
    }
    if (playingBoard !== null) {
      stopPlay();
      return true;
    }
    return false;
  });
  const chooseToolForKey = (event: KeyboardEvent): void => {
    const next = canvasToolForKey(
      event.code.startsWith("Key") ? event.code.slice(3) : event.code,
    );
    if (!canvasToolAllowed(next, frameEvents)) return;
    event.preventDefault();
    event.stopPropagation();
    // C toggles comment mode, so a held key's repeats would flip it back and forth.
    if (next === "comment" && event.repeat) return;
    chooseTool(next === "comment" && commenting ? "select" : next);
  };
  const pageMenu = (
    <CanvasPageMenu
      viewOnly={readOnly}
      pages={snapshot.pages}
      page={page}
      boards={items.boards}
      onSelect={setPage}
      onRename={(id, name) => store.renamePage(id, name)}
      onAdd={() => {
        const id = crypto.randomUUID();
        store.addPage(id, `Page ${snapshot.pages.length + 1}`);
        setPage(id);
      }}
      onRemove={(id) => store.removePage(id)}
      onCenterBoard={centerBoard}
    />
  );
  const zoomModel: CanvasZoomModel = {
    ready: flow !== null,
    seen: seenViewport,
    canZoomIn: viewport.zoom < 4,
    canZoomOut: viewport.zoom > 0.05,
    onZoomIn: () => {
      cancelWheelSettlement();
      void flow?.zoomIn();
    },
    onZoomOut: () => {
      cancelWheelSettlement();
      void flow?.zoomOut();
    },
    onFit: () => {
      cancelWheelSettlement();
      const shown = [
        ...items.boards.map(([path]) => `board:${path}`),
        ...items.notes.map(([path]) => `note:${path}`),
      ];
      if (flow === null || shown.length === 0) return;
      startReveal({
        kind: "area",
        bounds: flow.getNodesBounds(shown),
      });
    },
    onZoom: (zoom) => {
      cancelWheelSettlement();
      void flow?.zoomTo(zoom);
    },
  };
  return (
    <CanvasNodeContext.Provider value={actions}>
      <FrameFullscreenContext.Provider value={presentation.container}>
        <FrameCommentPortalContext.Provider
          value={presentation.commentContainer}
        >
          <div
            ref={setSurfaceRef}
            data-canvas-surface=""
            data-canvas-fullscreen={presentation.fullscreen || undefined}
            role="application"
            tabIndex={-1}
            aria-label="Canvas"
            // The whole canvas, fullscreen header included, keeps horizontal
            // swipes: the gesture must not change meaning between the board
            // and the chrome beside it.
            data-history-gesture-owner=""
            className="relative flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden bg-canvas text-foreground outline-none"
            onPointerDownCapture={(event) => {
              // A relayed board press dismisses overlays without taking the
              // iframe's focus away from its keyboard navigation.
              if (isRelayedGuestFramePress(event.nativeEvent)) return;
              if (!isCanvasTextInput(event.target, event.currentTarget))
                focusForPress(event.currentTarget, event.target);
            }}
            onKeyUpCapture={(event) => {
              if (event.code === "Space") setSpaceHeld(false);
            }}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget))
                setSpaceHeld(false);
            }}
            onKeyDownCapture={(event) => {
              if (
                activeFullscreen !== null ||
                (commenting && event.code !== "KeyC")
              )
                return;
              if (isCanvasTextInput(event.target, event.currentTarget)) return;
              if (event.code === "Escape") {
                escapeCanvas(event);
                return;
              }
              if (readOnly) return;
              if (event.code === "Space") {
                event.preventDefault();
                setSpaceHeld(true);
                return;
              }
              if (handleCanvasUndo(event, store)) return;
              if (event.metaKey || event.ctrlKey || event.altKey) return;
              if (event.code === "Delete" || event.code === "Backspace") {
                deleteSelectedNotes(event);
                return;
              }
              chooseToolForKey(event);
            }}
          >
            {frameEvents?.renderTextUndo?.(store)}
            <CanvasFullscreen
              path={activeFullscreen}
              snapshot={presentationSnapshot}
              errors={pageErrors}
              events={boardEvents}
              viewOnly={readOnly}
              sizing={sizing}
              onSizing={setSizing}
              onSelect={openFullscreen}
              onClose={closeFullscreen}
              container={presentation.container}
            />
            {/* After full view, so that an open comment answers the phone's
                Back before full view does. */}
            {commentSurfaces.draft}
            {controlsPlace === "row" ? (
              <CanvasPhoneControls
                pages={pageMenu}
                events={frameEvents}
                zoom={zoomModel}
              />
            ) : null}
            <div className="flex min-h-0 flex-1">
              <div
                ref={stageRef}
                className={cn(
                  "relative min-h-0 min-w-0 flex-1",
                  cursorClassName,
                  // The stage clips the overlay layer as a gesture scales it.
                  // Clip, not hidden: a hidden box still scrolls when a
                  // board scrolls something of its own into view, and
                  // nothing would scroll the canvas back.
                  // On touch, the scroll bar has its place from the start: the
                  // width it took as a comment box opened read as a turned
                  // phone, and the board shrank to what the box left.
                  activeFullscreen === null
                    ? "overflow-clip"
                    : "overflow-auto pointer-coarse:[scrollbar-gutter:stable]",
                )}
                onPointerMove={(event) =>
                  pointer.publish(
                    toCanvas({ x: event.clientX, y: event.clientY }),
                  )
                }
                onPointerLeave={pointer.clear}
              >
                <CanvasMovingLayer
                  className={movingLayerClassName}
                  style={{
                    height: presentation.height,
                  }}
                  zoom={shownViewport.zoom}
                  onDrawnInCanvasPage={setDrawnInCanvasPage}
                >
                  <ReactFlow<CanvasFlowNode>
                    // A press on the pane pins a comment while comments are
                    // on: the pin asks an open draft's question itself.
                    {...(commentMode ? COMMENT_OPENER : {})}
                    nodes={nodes}
                    edges={NO_EDGES}
                    nodeTypes={NODE_TYPES}
                    onNodesChange={changeNodes}
                    onNodeClick={clickNode}
                    onPaneClick={(event) => {
                      if (ignoresPresses) return;
                      if (commentMode) {
                        // In full view the canvas itself is not on screen.
                        if (activeFullscreen === null) pinComment(event, null);
                      } else if (activeTool === "select") {
                        frameEvents?.onBoardSelect?.(null);
                        clearNodeSelection();
                      }
                    }}
                    onInit={setFlow}
                    viewport={shownViewport}
                    minZoom={presentation.minZoom}
                    maxZoom={presentation.maxZoom}
                    forceColorMode={theme}
                    proOptions={PRO_OPTIONS}
                    noDragClassName="touch-auto"
                    noPanClassName="canvas-nopan"
                    noWheelClassName="canvas-nowheel"
                    nodesConnectable={false}
                    // React Flow lifts a selected item above every other, and
                    // a board picked through a drawing would cover it.
                    elevateNodesOnSelect={false}
                    nodesDraggable={selectEnabled}
                    elementsSelectable={selectEnabled}
                    selectionOnDrag={selectEnabled}
                    panOnDrag={canvasPanButtons({
                      place: controlsPlace,
                      readOnly,
                      commenting,
                      tool: activeTool,
                    })}
                    panOnScroll={false}
                    preventScrolling={!presentation.fullscreen}
                    zoomOnPinch={!presentation.fullscreen}
                    zoomActivationKeyCode={null}
                    zoomOnScroll={false}
                    zoomOnDoubleClick={false}
                    deleteKeyCode={null}
                    onMoveStart={(event) => {
                      // xyflow also starts moves with a synthetic {sync:true}
                      // when controlled state catches up. Only input owns this,
                      // from whichever page the canvas is drawn in.
                      if (event !== null && !isSyncMove(event))
                        cancelWheelSettlement();
                    }}
                    onMove={(event, value) => {
                      if (activeFullscreen !== null || isSyncMove(event))
                        return;
                      if (fingersMoved(event) && followPinch(value)) return;
                      setViewport(value);
                    }}
                    onMoveEnd={(event, value) => {
                      if (activeFullscreen !== null) return;
                      if (isSyncMove(event)) {
                        // A sync end replaces xyflow's pending end timer for
                        // the move before it, so settle at the newest view
                        // while ignoring the sync's stale value.
                        if (!wheelSettling() && !revealGliding())
                          setSettledViewport(viewportRef.current);
                        return;
                      }
                      // Lifting the fingers is the pinch's last move: the
                      // zoom is drawn once it has been quiet, not here.
                      if (fingersMoved(event) && followPinch(value)) return;
                      setViewport(value);
                      // Programmatic wheel and reveal moves fire end on every
                      // frame; each settles once its move finishes.
                      if (!wheelSettling() && !revealGliding())
                        setSettledViewport(value);
                    }}
                    onNodeDrag={(_event, node, dragged) => {
                      if (readOnly) return;
                      const dragItems = buildLiveDragItems(
                        dragged.length === 0 ? [node] : dragged,
                        snapshot,
                      );
                      if (dragItems.length > 0) dragPublisher.push(dragItems);
                    }}
                    onNodeDragStop={(_event, node, dragged) => {
                      endLiveDrag();
                      if (readOnly) return;
                      const movedBoards: CanvasBoardMoveWire[] = [];
                      const movedNotes: CanvasNoteMoveWire[] = [];
                      for (const moved of dragged.length === 0
                        ? [node]
                        : dragged) {
                        if (
                          moved.data.board !== null &&
                          Object.hasOwn(snapshot.boards, moved.data.path)
                        ) {
                          movedBoards.push({
                            boardPath: moved.data.path,
                            x: moved.position.x,
                            y: moved.position.y,
                          });
                        } else if (
                          moved.data.note !== null &&
                          Object.hasOwn(snapshot.notes, moved.data.path)
                        ) {
                          const note = snapshot.notes[moved.data.path];
                          const old = notePosition(note);
                          const dx = moved.position.x - old.x;
                          const dy = moved.position.y - old.y;
                          movedNotes.push({
                            noteId: moved.data.path,
                            x: (note.x ?? 0) + dx,
                            y: (note.y ?? 0) + dy,
                            ...(note.x2 === undefined
                              ? {}
                              : { x2: note.x2 + dx }),
                            ...(note.y2 === undefined
                              ? {}
                              : { y2: note.y2 + dy }),
                          });
                        }
                      }
                      store.moveItems(movedBoards, movedNotes);
                    }}
                    aria-label="Canvas workspace"
                  >
                    <CanvasDotGrid
                      seen={seenViewport}
                      className={presentation.backgroundClassName}
                    />
                    <CanvasShownViewport onShown={onShownViewport} />
                    <CanvasFlowSize onSize={onFlowSize} />
                  </ReactFlow>
                  {/* Everything else placed in canvas coordinates sits in
                      the overlay layer, so it scales with the boards
                      mid-gesture. */}
                  <div
                    ref={overlayLayerRef}
                    className="pointer-events-none absolute inset-0"
                  >
                    {canvasDrawingEnabled(
                      readOnly,
                      activeTool,
                      activeFullscreen,
                    ) ? (
                      <CanvasDrawingLayer
                        key={activeTool}
                        tool={activeTool}
                        inkColor={inkColor ?? "var(--foreground)"}
                        viewport={viewport}
                        toCanvas={toCanvas}
                        onCreate={createNote}
                      />
                    ) : null}
                    {presentation.fullscreen ? null : (
                      <>
                        <CanvasCursors
                          presence={store.presence}
                          page={page}
                          viewer={user}
                          viewport={viewport}
                        />
                        {commentSurfaces.pointPins}
                      </>
                    )}
                  </div>
                </CanvasMovingLayer>
                {activeFullscreen === null ? (
                  <div className="pointer-events-none absolute inset-0 flex">
                    <div className="flex min-w-0 flex-1 flex-col justify-end p-2">
                      {controlsPlace === "over-canvas" ? (
                        <CanvasFloatingControls
                          readOnly={readOnly}
                          commenting={commenting}
                          toolsHidden={toolsHidden}
                          tool={tool}
                          onTool={chooseTool}
                          pages={pageMenu}
                          events={frameEvents}
                          store={store}
                          canUndo={state.canUndo}
                          canRedo={state.canRedo}
                          zoom={zoomModel}
                        />
                      ) : null}
                      <CanvasWriteStatusBanner
                        tooLarge={state.tooLarge}
                        hasRefusal={state.writeRefusal !== null}
                        onDismiss={store.dismissWriteRefusal}
                      />
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        </FrameCommentPortalContext.Provider>
      </FrameFullscreenContext.Provider>
    </CanvasNodeContext.Provider>
  );
}
