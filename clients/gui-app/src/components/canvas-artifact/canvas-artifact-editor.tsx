import { useArtifactEscape } from "@/components/artifacts/artifact-expanded-context";
import { COMMENT_OPENER } from "@/lib/comments/comment-opener";
import { ArtifactExpandButton } from "@/components/artifacts/artifact-expand-button";
import { ArtifactExpansion } from "@/components/artifacts/artifact-expansion";
import type { CanvasPageError } from "@/lib/sandbox/canvas-bridge";
import { resolveCanvasBoardLink } from "./canvas-links";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from "react";
import {
  ReactFlow,
  useStore,
  type NodeChange,
  type ReactFlowInstance,
  type Viewport,
} from "@xyflow/react";
import type {
  CanvasBoardMoveWire,
  CanvasDragItemWire,
  CanvasNoteMoveWire,
} from "@traycer/protocol/host/epic/canvas-subscribe";
import type {
  CanvasBoard,
  CanvasNote,
  CanvasLayoutSnapshot,
} from "@traycer/protocol/persistence/epic/canvas-layout";
import type { Awareness } from "y-protocols/awareness";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import type { CollabUser } from "@/editor-core/awareness/derive-collab-user";
import { getResolvedTheme, subscribeResolvedTheme } from "@/lib/theme-applier";
import type {
  CanvasLayoutStorePort,
  CanvasPresenceSnapshot,
} from "./canvas-layout-store";
import { useCanvasLayoutState } from "./use-canvas-layout";
import {
  boardFrame,
  canvasPageItems,
  canvasToolForKey,
  CANVAS_INSPECTOR_ENABLED,
  createCursorThrottle,
  isCanvasTextInput,
  noteDimensions,
  type CanvasPoint,
  type CanvasTool,
} from "./canvas-model";
import {
  CanvasNodeContext,
  type CanvasFlowNode,
  type CanvasNodeActions,
} from "./canvas-node-context";
import { CanvasBoardNode, CanvasNoteNode } from "./canvas-nodes";
import { CanvasPageMenu } from "./canvas-pages";
import { CanvasToolbar, CanvasViewControls } from "./canvas-toolbar";
import { CanvasDotGrid } from "./canvas-dot-grid";
import { createCanvasSeenViewport } from "./canvas-seen-viewport";
import { CanvasPageViews } from "./canvas-page-views";
import {
  useCanvasSelectionStore,
  type CanvasSelection,
} from "./canvas-selection-store";
import { CanvasFullscreen } from "./canvas-fullscreen";
import { useCanvasPresentation } from "./use-canvas-presentation";
import { usePublishVisibleCanvasCounts } from "./use-publish-visible-canvas-counts";
import { useCanvasWheelCamera } from "./use-canvas-wheel-camera";
import type { CanvasWheelStep } from "./canvas-wheel";
import {
  FrameFullscreenContext,
  FrameCommentPortalContext,
} from "@/components/comments/frame-comment-surface-context";
import { cn } from "@/lib/utils";
import { CanvasCursors } from "./canvas-presence";
import { useCanvasPointer } from "./use-canvas-pointer";
import { resizedNote } from "./canvas-geometry";
import { CanvasDrawingLayer } from "./canvas-drawing-layer";
import { CanvasMovingLayer } from "./canvas-moving-layer";
import { focusForPress, wheelOrigin } from "@/lib/canvas-page";
import { isRelayedGuestFramePress } from "@/lib/guest-frame-press-relay";
import { CanvasNoteProperties } from "./canvas-note-toolbar";
import type { CanvasFrameEvents } from "./canvas-frame";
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
function wheelUnit(mode: number, height: number): number {
  if (mode === 1) return 16;
  if (mode === 2) return height;
  return 1;
}
/** Whether fingers on the screen made this React Flow move, not a mouse or a sync. */
function fingersMoved(event: MouseEvent | TouchEvent | null): boolean {
  return event !== null && "touches" in event;
}
function canvasPanButtons(
  fullscreen: boolean,
  pan: boolean,
): boolean | number[] {
  if (fullscreen) return false;
  return pan ? true : [1, 2];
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
  readonly awareness: Awareness | null;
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
  return true;
}
function notePosition(note: CanvasNote): CanvasPoint {
  return {
    x: Math.min(note.x ?? 0, note.x2 ?? note.x ?? 0),
    y: Math.min(note.y ?? 0, note.y2 ?? note.y ?? 0),
  };
}
const EMPTY_REMOTE_PRESENCE: CanvasPresenceSnapshot = {
  cursors: [],
  drags: [],
};
const getEmptyRemotePresence = (): CanvasPresenceSnapshot =>
  EMPTY_REMOTE_PRESENCE;
const noopSubscribe = (): (() => void) => () => undefined;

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
function noteKind(note: CanvasNote): string {
  if (note.type === "sticky" || note.type === undefined) return "Note";
  if (note.type === "title") return "Text";
  return "Shape";
}
/** The inspector for a free note or shape; boards and elements use renderPanel. */
function CanvasNoteInspector({
  id,
  note,
  onClose,
}: {
  readonly id: string;
  readonly note: CanvasNote;
  readonly onClose: () => void;
}) {
  const kind = noteKind(note);
  return (
    <aside
      aria-label={`${kind} inspector`}
      className="flex h-full w-full min-w-0 flex-col overflow-y-auto border-l bg-card shadow-sm"
    >
      <div className="flex items-center justify-between border-b px-3 py-1.5">
        <h2 className="text-ui-sm font-medium">{kind}</h2>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Close inspector"
          onClick={onClose}
        >
          <X />
        </Button>
      </div>
      <div className="p-3">
        <CanvasNoteProperties id={id} note={note} />
      </div>
    </aside>
  );
}
/** The inspector beside the canvas: note properties for one note, else renderPanel. */
function CanvasInspectorOverlay({
  store,
  frameEvents,
  selectedNotes,
  onClose,
}: {
  readonly store: CanvasLayoutStorePort;
  readonly frameEvents: CanvasFrameEvents | null;
  readonly selectedNotes: readonly CanvasFlowNode[];
  readonly onClose: () => void;
}) {
  const note = selectedNotes.length === 1 ? selectedNotes[0].data : null;
  return (
    <div className="flex h-full w-80 max-w-[45%] shrink-0 [&]:pointer-events-auto">
      {note !== null && note.note !== null ? (
        <CanvasNoteInspector
          id={note.path}
          note={note.note}
          onClose={onClose}
        />
      ) : (
        frameEvents?.renderPanel?.(store, { onClose })
      )}
    </div>
  );
}
/** What the toggle-less inspector follows: the selected element, one note,
 * else the selected board (whose panel holds its size and fit controls). */
function canvasInspectorKey(
  elementSelection: CanvasSelection | null,
  selectedNotes: readonly CanvasFlowNode[],
  selectedBoards: readonly CanvasFlowNode[],
): string | null {
  if (elementSelection !== null) {
    const element = elementSelection.element;
    const identity = element.tid ?? element.marker ?? element.selector;
    return `element:${elementSelection.boardPath}:${identity}`;
  }
  if (selectedNotes.length === 1) return `note:${selectedNotes[0].data.path}`;
  if (selectedBoards.length === 1)
    return `board:${selectedBoards[0].data.path}`;
  return null;
}

function canvasInspectorOpen(
  elementSelection: CanvasSelection | null,
  selectedNotes: readonly CanvasFlowNode[],
  selectedBoards: readonly CanvasFlowNode[],
  dismissedKey: string | null,
): boolean {
  const key = canvasInspectorKey(
    elementSelection,
    selectedNotes,
    selectedBoards,
  );
  return key !== null && key !== dismissedKey;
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
  };
}

function canvasCommentSurfaces(
  events: CanvasFrameEvents | null,
  fullscreen: boolean,
  page: string,
  viewport: Viewport,
) {
  return {
    draft: events?.renderCommentDraft?.(),
    // Point pins live outside every board, so a fullscreen board shows none.
    pointPins: fullscreen ? null : events?.renderCanvasPins?.(page, viewport),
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
  const [x, y, zoom] = useStore((state) => state.transform);
  useLayoutEffect(() => {
    onShown({ x, y, zoom });
  }, [x, y, zoom, onShown]);
  return null;
}

/**
 * Reports, on the next frame, when React Flow's own store measures a new pane
 * size: `fitBounds` and `setCenter` read `width` and `height` from that store.
 * The frame's wait matters: the controlled viewport is synced later in the
 * same commit, and that sync would interrupt a glide started now.
 */
function CanvasFlowSize({ onSize }: { readonly onSize: () => void }) {
  const width = useStore((state) => state.width);
  const height = useStore((state) => state.height);
  const report = useEffectEvent(onSize);
  useLayoutEffect(() => {
    if (width <= 0 || height <= 0) return;
    const frame = window.requestAnimationFrame(() => report());
    return () => window.cancelAnimationFrame(frame);
  }, [width, height]);
  return null;
}

/** How long after a reveal a pane resize still refits it. */
const REVEAL_REFIT_WINDOW_MS = 1000;

type RevealTarget =
  | {
      readonly kind: "board";
      readonly bounds: {
        readonly x: number;
        readonly y: number;
        readonly width: number;
        readonly height: number;
      };
    }
  | {
      readonly kind: "point";
      readonly x: number;
      readonly y: number;
      readonly zoom: number;
    };

/**
 * The expansion wraps the editor instead of living inside it, because the
 * editor READS it - `useArtifactEscape` registers the canvas's own Escape
 * modes with it - and a component cannot consume a context it renders the
 * provider for.
 */
export function CanvasArtifactEditor(props: CanvasArtifactEditorProps) {
  return (
    <ArtifactExpansion title="Canvas" commentsInline>
      <CanvasEditorSurface {...props} />
    </ArtifactExpansion>
  );
}

function useRemoteCanvasPresence(
  presence: CanvasLayoutStorePort["presence"],
  page: string,
): {
  readonly remoteBoardDrags: ReadonlyMap<string, CanvasDragItemWire>;
  readonly remoteNoteDrags: ReadonlyMap<string, CanvasDragItemWire>;
} {
  const subscribe = presence === null ? noopSubscribe : presence.subscribe;
  const getSnapshot =
    presence === null ? getEmptyRemotePresence : presence.getSnapshot;
  const remotePresence = useSyncExternalStore(
    subscribe,
    getSnapshot,
    getSnapshot,
  );
  return useMemo(() => {
    const boards = new Map<string, CanvasDragItemWire>();
    const notes = new Map<string, CanvasDragItemWire>();
    const onPage = remotePresence.drags
      .filter((drag) => drag.page === page)
      .slice()
      .sort((a, b) => a.updatedAtMs - b.updatedAtMs);
    for (const drag of onPage) {
      for (const item of drag.items) {
        if (item.kind === "board") boards.set(item.id, item);
        else notes.set(item.id, item);
      }
    }
    return { remoteBoardDrags: boards, remoteNoteDrags: notes };
  }, [remotePresence.drags, page]);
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
 * Focusing the element sets `document.activeElement` and resets Tab order;
 * focusing `contentWindow` also delivers keyboard focus into an already-active
 * sandboxed iframe. On iPad, boards live in a second canvas page (`canvas-page.ts`)
 * where moving the keyboard needs a separate cross-view mechanism, so skip them here.
 */
function focusBoardFrame(iframe: HTMLIFrameElement): void {
  if (iframe.ownerDocument !== document) return;
  iframe.focus({ preventScroll: true });
  iframe.contentWindow?.focus();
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
  readonly index: number;
  readonly local: NodeInteraction | undefined;
  readonly remoteDrag: CanvasDragItemWire | undefined;
  readonly editingDisabled: boolean;
  readonly activeFullscreen: string | null;
  readonly pageBoards: readonly (readonly [string, CanvasBoard])[];
  readonly live: boolean;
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
    zIndex: input.index,
    style: {
      visibility: isBoardNodeHidden(
        input.path,
        input.activeFullscreen,
        input.pageBoards,
      )
        ? "hidden"
        : "visible",
    },
    data: {
      path: input.path,
      board: input.board,
      note: null,
      live: input.live,
      play: input.play,
    },
  };
}

function buildNoteFlowNode(input: {
  readonly path: string;
  readonly note: CanvasNote;
  readonly zIndex: number;
  readonly local: NodeInteraction | undefined;
  readonly remoteDrag: CanvasDragItemWire | undefined;
  readonly editingDisabled: boolean;
  readonly activeFullscreen: string | null;
}): CanvasFlowNode {
  const dimensions = noteDimensions(input.note);
  return {
    id: `note:${input.path}`,
    type: input.note.type ?? "sticky",
    position: resolveNoteNodePosition(
      input.local,
      input.remoteDrag,
      input.note,
    ),
    width: input.local?.dimensions?.width ?? dimensions.width,
    height: input.local?.dimensions?.height ?? dimensions.height,
    measured: input.local?.measured,
    selected: !input.editingDisabled && (input.local?.selected ?? false),
    zIndex: input.zIndex,
    style: {
      visibility: input.activeFullscreen === null ? "visible" : "hidden",
    },
    data: {
      path: input.path,
      board: null,
      note: input.note,
      live: false,
      play: false,
    },
  };
}

interface UnsavedNotes {
  readonly store: CanvasLayoutStorePort;
  readonly texts: readonly string[];
}

function UnsavedNoteBanner({
  drafts,
  store,
  onDismiss,
}: {
  readonly drafts: UnsavedNotes | null;
  readonly store: CanvasLayoutStorePort;
  readonly onDismiss: () => void;
}) {
  if (drafts?.store !== store) return null;
  return (
    <div
      role="alert"
      className="pointer-events-auto mx-auto flex w-full max-w-lg flex-wrap items-center gap-2 rounded-md border bg-card p-2 text-ui-xs shadow-sm"
    >
      <span className="flex-1">
        Note changes weren’t saved. Copy your text before closing.
        {drafts.texts.length > 1 ? ` (${drafts.texts.length} drafts)` : null}
      </span>
      <textarea
        aria-label="Unsaved note text"
        readOnly
        value={drafts.texts[0]}
        className="max-h-24 max-w-full select-text rounded border bg-background p-1"
      />
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label="Dismiss unsaved note"
        onClick={onDismiss}
      >
        <X />
      </Button>
    </div>
  );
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
  awareness,
  user,
  sourceForBoard,
  boardFiles,
  frameEvents,
  liveSlotBudget,
  boardByteLengths,
  viewOnly,
  onAddError,
}: CanvasArtifactEditorProps) {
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
  // One board plays in place at a time. The state is ephemeral by design:
  // never persisted or synced, and a page switch or reload stops it.
  const [playingBoard, setPlayingBoard] = useState<string | null>(null);
  const [commenting, setCommenting] = useState(false);
  const [pageErrors, setPageErrors] = useState<
    Readonly<Record<string, CanvasPageError | null | undefined>>
  >({});
  // The inspector has no toolbar toggle: it opens beside the canvas while an
  // in-board element or a single free note is selected, and closing it keeps
  // it closed until the selection moves to a different target.
  const [dismissedInspectorKey, setDismissedInspectorKey] = useState<
    string | null
  >(null);
  const elementSelection = useCanvasSelectionStore((state) =>
    state.selection?.artifactId === artifactId ? state.selection : null,
  );
  // Holding Space pans from any tool, as in design tools, without changing it.
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [editingNote, setEditingNote] = useState<string | null>(null);
  const noteDraft = useRef<string | null>(null);
  const [unsavedNotes, setUnsavedNotes] = useState<UnsavedNotes | null>(null);
  const keepNote = useCallback(
    (text: string) => {
      setUnsavedNotes((previous) => {
        const texts = previous?.store === store ? previous.texts : [];
        return texts[0] === text
          ? previous
          : { store, texts: [text, ...texts] };
      });
    },
    [store],
  );
  // A read-only render removes the textarea without necessarily blurring it.
  // Keep the local edit for copying, never as a command to replay on resume.
  useLayoutEffect(() => {
    if (editingNote === null) return;
    const interrupt = () => {
      if (!store.getSnapshot().readOnly) return;
      const text = noteDraft.current;
      if (text !== null) keepNote(text);
      noteDraft.current = null;
      setEditingNote(null);
    };
    interrupt();
    const unsubscribe = store.subscribe(interrupt);
    return () => {
      noteDraft.current = null;
      unsubscribe();
    };
  }, [editingNote, keepNote, store]);
  const [navigation, setNavigation] = useState<CanvasNodeActions["navigation"]>(
    {},
  );
  const [flow, setFlow] = useState<ReactFlowInstance<CanvasFlowNode> | null>(
    null,
  );
  const [viewport, setViewport] = useState(pageViews.opening);
  const [settledViewport, setSettledViewport] = useState(pageViews.opening);
  const [interactions, setInteractions] = useState<
    Readonly<Record<string, NodeInteraction | undefined>>
  >({});
  const surfaceRef = useRef<HTMLDivElement | null>(null);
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
    awareness,
    presence: store.presence,
    artifactId,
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
        store.presence?.publishDrag(page, user, dragItems);
      }),
    [store.presence, page, user],
  );
  const endLiveDrag = useCallback((): void => {
    dragPublisher.cancel();
    store.presence?.endDrag(page);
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
  const {
    presentation,
    activeFullscreen,
    setFullscreen,
    closeFullscreen,
    setSurface,
    sizing,
    setSizing,
    rememberBoard,
    liveBoards,
    onBoardStatus,
    renderedBoards,
    shownViewport,
  } = useCanvasPresentation({
    snapshot,
    items,
    boardByteLengths,
    liveSlotBudget,
    size,
    viewport,
    settledViewport,
    playingBoard,
  });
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
  const { activeTool, editingDisabled, toolsHidden, cursorClassName } = useMemo(
    () => canvasInteractionMode({ readOnly, commenting, spaceHeld, tool }),
    [readOnly, commenting, spaceHeld, tool],
  );
  const commentSurfaces = canvasCommentSurfaces(
    frameEvents,
    presentation.fullscreen,
    page,
    viewport,
  );
  const selectEnabled = canvasSelectionEnabled(readOnly, activeTool);
  const nodes = useMemo<CanvasFlowNode[]>(
    () => [
      ...renderedBoards.map(([path, board], index): CanvasFlowNode =>
        buildBoardFlowNode({
          path,
          board,
          index,
          local: interactions[`board:${path}`],
          remoteDrag: remoteBoardDrags.get(path),
          editingDisabled,
          activeFullscreen,
          pageBoards: items.boards,
          live: liveBoards.has(path),
          play: playingBoard === path,
        }),
      ),
      ...items.notes.map(([path, note]): CanvasFlowNode =>
        buildNoteFlowNode({
          path,
          note,
          zIndex: items.boards.length + 1,
          local: interactions[`note:${path}`],
          remoteDrag: remoteNoteDrags.get(path),
          editingDisabled,
          activeFullscreen,
        }),
      ),
    ],
    [
      items,
      renderedBoards,
      interactions,
      remoteBoardDrags,
      remoteNoteDrags,
      liveBoards,
      editingDisabled,
      playingBoard,
      activeFullscreen,
    ],
  );
  const changeNodes = useCallback(
    (changes: NodeChange<CanvasFlowNode>[]): void => {
      // A playing board is being tried out, not edited: the press the focus
      // relay replays on its frame when Play gives it the keyboard, or a click
      // inside it, must not select it, or the first Escape would only clear
      // that selection instead of stopping Play.
      const playingNode =
        playingBoard === null ? null : `board:${playingBoard}`;
      setInteractions((previous) => {
        const next = { ...previous };
        for (const change of changes) {
          if (change.type === "select" && change.id !== playingNode)
            next[change.id] = { ...next[change.id], selected: change.selected };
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
  const toCanvas = useCallback(
    (point: CanvasPoint): CanvasPoint =>
      flow?.screenToFlowPosition(point) ?? point,
    [flow],
  );
  const activeRevealRef = useRef<RevealTarget | null>(null);
  const {
    push: pushWheel,
    follow: followPinch,
    cancel: cancelWheel,
    settling: wheelSettling,
    onShown: onShownViewport,
  } = useCanvasWheelCamera({
    flow,
    stageRef,
    zoomLayers,
    // A fullscreen board owns the viewport; a move queued before it took
    // over must not land under it.
    suspended: activeFullscreen !== null,
    onMove: setViewport,
    onSettle: setSettledViewport,
    onSeen: seenViewport.show,
  });
  // Every camera move that takes over the view calls this, so it also ends a
  // reveal still waiting to refit to a pane that is changing size.
  const cancelWheelSettlement = useCallback((): void => {
    activeRevealRef.current = null;
    cancelWheel();
  }, [cancelWheel]);
  // A wheel step is the person moving the camera themselves, so it ends a
  // reveal too: our own wheel handling never reaches React Flow's input
  // move start, which calls the cancel above.
  const pushWheelStep = useCallback(
    (step: CanvasWheelStep): void => {
      activeRevealRef.current = null;
      pushWheel(step);
    },
    [pushWheel],
  );
  const moveToReveal = useCallback(
    (reveal: RevealTarget): void => {
      if (flow === null) return;
      if (reveal.kind === "board")
        void flow.fitBounds(reveal.bounds, { padding: 0.15, duration: 200 });
      else
        void flow.setCenter(reveal.x, reveal.y, {
          zoom: reveal.zoom,
          duration: 200,
        });
    },
    [flow],
  );
  // A comment's board or point is revealed while the comments list may still
  // be opening beside the canvas. For a fixed second after, a new pane size
  // from React Flow re-runs the move, so it fits the canvas the list leaves.
  // A fixed time, not the reveal's own glide: a slow render can open the
  // list after the glide has ended.
  const startReveal = useCallback(
    (reveal: RevealTarget): void => {
      activeRevealRef.current = reveal;
      moveToReveal(reveal);
      window.setTimeout(() => {
        if (activeRevealRef.current === reveal) activeRevealRef.current = null;
      }, REVEAL_REFIT_WINDOW_MS);
    },
    [moveToReveal],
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
      const boardPage = board.page ?? snapshot.pages.at(0)?.id ?? "";
      pageViews.moveTo(boardPage, viewport);
      setChosenPage(boardPage);
      const frame = boardFrame(board);
      // A move on the current page glides so the eye can follow it; a page
      // switch remounts the boards, so there is nothing to animate through.
      cancelWheelSettlement();
      void flow?.setCenter(frame.x + frame.w / 2, frame.y + frame.h / 2, {
        zoom: Math.min(1, viewport.zoom),
        duration: boardPage === page ? 300 : 0,
      });
    },
    [snapshot, flow, viewport, page, pageViews, cancelWheelSettlement],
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
  const revealCanvasPoint = useCallback(
    (pageId: string, x: number, y: number): boolean => {
      // A vanished page keeps the sidebar thread where it is: no silent
      // relocation to another page.
      if (flow === null || !snapshot.pages.some((item) => item.id === pageId))
        return false;
      pageViews.moveTo(pageId, viewport);
      // A page switch stops play, here as everywhere.
      if (pageId !== page) stopPlay();
      // Point pins live outside every board, so a fullscreen board cannot
      // show one: leave fullscreen before revealing the spot.
      setChosenPage(pageId);
      cancelWheelSettlement();
      const zoom = Math.min(1, viewport.zoom);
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
      cancelWheelSettlement,
      startReveal,
      viewport,
      size,
      activeFullscreen,
      closeFullscreen,
    ],
  );
  const revealCommentBoard = useCallback(
    (path: string): boolean => {
      if (flow === null || !Object.hasOwn(snapshot.boards, path)) return false;
      const board = snapshot.boards[path];
      rememberBoard(path);
      if (activeFullscreen !== null) {
        setFullscreen(path);
        return true;
      }
      const boardPage = board.page ?? snapshot.pages.at(0)?.id ?? "";
      pageViews.moveTo(boardPage, viewport);
      // A page switch stops play, here as everywhere.
      if (boardPage !== page) stopPlay();
      setChosenPage(boardPage);
      const frame = boardFrame(board);
      cancelWheelSettlement();
      startReveal({
        kind: "board",
        bounds: { x: frame.x, y: frame.y, width: frame.w, height: frame.h },
      });
      return true;
    },
    [
      snapshot.boards,
      snapshot.pages,
      page,
      pageViews,
      viewport,
      stopPlay,
      cancelWheelSettlement,
      startReveal,
      flow,
      rememberBoard,
      activeFullscreen,
      setFullscreen,
    ],
  );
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
      activeRevealRef.current = null;
      setFullscreen(path);
    },
    [clearNodeSelection, frameEvents, rememberBoard, setFullscreen],
  );
  useEffect(() => {
    frameEvents?.onCanvasView?.({
      tool: commenting ? "comment" : tool,
      // Only fullscreen covers the canvas; an in-place playing board leaves
      // the rest of the page editable, pasting included.
      play: activeFullscreen !== null,
      playedBoard: activeFullscreen ?? playingBoard,
      commenting,
      setCommenting,
      order: snapshot.order,
      sourceForBoard,
      revealBoard: revealCommentBoard,
      revealCanvasPoint,
      clearNodeSelection,
    });
    return () => frameEvents?.onCanvasView?.(null);
  }, [
    frameEvents,
    tool,
    activeFullscreen,
    playingBoard,
    commenting,
    readOnly,
    snapshot.order,
    sourceForBoard,
    revealCommentBoard,
    revealCanvasPoint,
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
            snapshot.boards[path].page ?? snapshot.pages.at(0)?.id ?? null,
          );
        frameEvents?.onBridge(path, bridge);
      },
      onFrame: (path, iframe) => {
        if (iframe === null) boardFramesRef.current.delete(path);
        else boardFramesRef.current.set(path, iframe);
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
        onBoardStatus(path, status);
        frameEvents?.onStatus(path, status);
      },
      onEditPointer: (path, point) => {
        if (!readOnly) frameEvents?.onEditPointer(path, point);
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
      readOnly,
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
  const commentMode = canvasCommentMode(activeTool, frameEvents);
  const actions = useMemo<CanvasNodeActions>(
    () => ({
      sourceForBoard,
      viewOnly: readOnly || commenting,
      selectionEnabled:
        selectEnabled ||
        (!readOnly &&
          activeTool === "comment" &&
          frameEvents?.commentsEnabled === true),
      commentMode,
      panMode: activeTool === "hand" && !readOnly,
      onAddError: (path, error) => {
        if (readOnly) return;
        onAddError?.(path, error);
        frameEvents?.onAddError?.(path, error);
      },
      frameEvents: boardEvents,
      fullscreen: openFullscreen,
      fullscreenPath: activeFullscreen,
      startPlay,
      stopPlay,
      playingBoard,
      navigation,
      renameBoard: (path, title) => store.renameBoard(path, title),
      setNoteText: (id, text) => {
        if (activeStore.current !== store || !store.isActive()) return;
        noteDraft.current = null;
        if (readOnly || store.getSnapshot().readOnly) {
          if (text !== snapshot.notes[id]?.text) keepNote(text);
          return;
        }
        if (Object.hasOwn(snapshot.notes, id)) store.setNoteText(id, text);
      },
      updateNote: (id, patch) => {
        if (Object.hasOwn(snapshot.notes, id))
          store.updateNote(id, patch, false);
      },
      growNoteHeight: (id, height) => {
        if (Object.hasOwn(snapshot.notes, id))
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
      onAddError,
      store,
      snapshot,
      editingNote,
      keepNote,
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
    setChosenPage(id);
    setInteractions({});
    if (id === page) return;
    const shown = pageViews.switchTo(
      id,
      canvasPageItems(snapshot, id, boardFiles).boards,
      viewport,
    );
    cancelWheelSettlement();
    setViewport(shown);
    setSettledViewport(shown);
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
    store.addNote(id, { ...note, page });
    if (!SELECT_AFTER_CREATE.has(note.type ?? "sticky")) return;
    // The new item replaces whatever was selected, so the inspector and the
    // note bar describe it rather than the board picked before.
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
  const inspectorOpen = canvasInspectorOpen(
    elementSelection,
    selectedNotes,
    selectedBoards,
    dismissedInspectorKey,
  );
  const deleteSelectedNotes = (event: KeyboardEvent): void => {
    if (selectedNotes.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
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
    const selectionHeld =
      elementSelection !== null || nodes.some((node) => node.selected);
    if (!selectionHeld && playingBoard !== null) {
      event.preventDefault();
      event.stopPropagation();
      stopPlay();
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
  return (
    <CanvasNodeContext.Provider value={actions}>
      <FrameFullscreenContext.Provider value={presentation.container}>
        <FrameCommentPortalContext.Provider
          value={presentation.commentContainer}
        >
          <div
            ref={setSurfaceRef}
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
            onChange={(event) => {
              const input = event.target;
              if (
                editingNote !== null &&
                input instanceof HTMLTextAreaElement &&
                input.hasAttribute("data-canvas-note-text")
              ) {
                noteDraft.current =
                  input.value === input.defaultValue ? null : input.value;
              }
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
            {commentSurfaces.draft}
            <CanvasFullscreen
              path={activeFullscreen}
              snapshot={snapshot}
              errors={pageErrors}
              events={boardEvents}
              viewOnly={readOnly}
              sizing={sizing}
              onSizing={setSizing}
              onSelect={openFullscreen}
              onClose={closeFullscreen}
              container={presentation.container}
            />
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
                  activeFullscreen === null ? "overflow-clip" : "overflow-auto",
                )}
                onPointerMove={(event) =>
                  pointer.publish(
                    toCanvas({ x: event.clientX, y: event.clientY }),
                  )
                }
                onPointerLeave={pointer.clear}
              >
                <CanvasMovingLayer
                  className="relative w-full"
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
                    edges={[]}
                    nodeTypes={NODE_TYPES}
                    onNodesChange={changeNodes}
                    onNodeClick={(_event, node) => {
                      if (!readOnly && node.data.board !== null)
                        frameEvents?.onBoardSelect?.(node.data.path);
                    }}
                    onPaneClick={(event) => {
                      if (readOnly) return;
                      if (
                        activeTool === "comment" &&
                        frameEvents?.commentsEnabled === true
                      )
                        frameEvents.onPaneComment?.({
                          screen: { x: event.clientX, y: event.clientY },
                          canvas: toCanvas({
                            x: event.clientX,
                            y: event.clientY,
                          }),
                          page,
                        });
                      else if (activeTool === "select") {
                        frameEvents?.onBoardSelect?.(null);
                        clearNodeSelection();
                      }
                    }}
                    onInit={setFlow}
                    viewport={shownViewport}
                    minZoom={presentation.minZoom}
                    maxZoom={presentation.maxZoom}
                    colorMode={theme}
                    proOptions={PRO_OPTIONS}
                    noDragClassName="touch-auto"
                    noPanClassName="canvas-nopan"
                    noWheelClassName="canvas-nowheel"
                    nodesConnectable={false}
                    nodesDraggable={selectEnabled}
                    elementsSelectable={selectEnabled}
                    selectionOnDrag={selectEnabled}
                    panOnDrag={canvasPanButtons(
                      activeFullscreen !== null,
                      !commenting && (readOnly || activeTool === "hand"),
                    )}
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
                      if (event !== null && !("sync" in event))
                        cancelWheelSettlement();
                    }}
                    onMove={(event, value) => {
                      if (activeFullscreen !== null) return;
                      if (fingersMoved(event) && followPinch(value)) return;
                      setViewport(value);
                    }}
                    onMoveEnd={(event, value) => {
                      if (activeFullscreen !== null) return;
                      // Lifting the fingers is the pinch's last move: the
                      // zoom is drawn once it has been quiet, not here.
                      if (fingersMoved(event) && followPinch(value)) return;
                      setViewport(value);
                      // Programmatic wheel moves fire end on every frame.
                      // Animated moves still settle here when their glide ends.
                      if (!wheelSettling()) setSettledViewport(value);
                    }}
                    onNodeDrag={(_event, node, dragged) => {
                      if (readOnly || store.presence === null) return;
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
                    <CanvasFlowSize
                      onSize={() => {
                        const active = activeRevealRef.current;
                        if (active !== null && activeFullscreen === null)
                          moveToReveal(active);
                      }}
                    />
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
                        viewport={viewport}
                        toCanvas={toCanvas}
                        onCreate={createNote}
                      />
                    ) : null}
                    {presentation.fullscreen ? null : (
                      <>
                        <CanvasCursors
                          awareness={awareness}
                          presence={store.presence}
                          artifactId={artifactId}
                          page={page}
                          viewport={viewport}
                        />
                        {commentSurfaces.pointPins}
                      </>
                    )}
                  </div>
                </CanvasMovingLayer>
                {activeFullscreen === null ? (
                  <div className="pointer-events-none absolute inset-0 flex">
                    <div className="flex min-w-0 flex-1 flex-col justify-between p-2">
                      <div className="flex min-w-0 items-start justify-between gap-2">
                        <div className="min-w-0 [&]:pointer-events-auto">
                          {toolsHidden ? null : (
                            <CanvasToolbar
                              viewOnly={readOnly}
                              tool={tool}
                              onTool={chooseTool}
                              pages={
                                <CanvasPageMenu
                                  viewOnly={readOnly}
                                  pages={snapshot.pages}
                                  page={page}
                                  boards={items.boards}
                                  onSelect={setPage}
                                  onRename={(id, name) =>
                                    store.renamePage(id, name)
                                  }
                                  onAdd={() => {
                                    const id = crypto.randomUUID();
                                    store.addPage(
                                      id,
                                      `Page ${snapshot.pages.length + 1}`,
                                    );
                                    setPage(id);
                                  }}
                                  onRemove={(id) => store.removePage(id)}
                                  onCenterBoard={centerBoard}
                                />
                              }
                            />
                          )}
                        </div>
                        <div className="shrink-0 [&]:pointer-events-auto">
                          <CanvasViewControls
                            viewOnly={readOnly}
                            commenting={commenting}
                            trailing={
                              <>
                                {frameEvents?.renderToolbarControls?.(null)}
                                <ArtifactExpandButton />
                              </>
                            }
                            undo={store.undo}
                            redo={store.redo}
                            canUndo={state.canUndo}
                            canRedo={state.canRedo}
                            zoom={{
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
                                void flow?.fitView({
                                  nodes: [
                                    ...items.boards.map(([path]) => ({
                                      id: `board:${path}`,
                                    })),
                                    ...items.notes.map(([path]) => ({
                                      id: `note:${path}`,
                                    })),
                                  ],
                                  padding: 0.15,
                                  duration: 200,
                                });
                              },
                              onZoom: (zoom) => {
                                cancelWheelSettlement();
                                void flow?.zoomTo(zoom);
                              },
                            }}
                          />
                        </div>
                      </div>
                      <UnsavedNoteBanner
                        drafts={unsavedNotes}
                        store={store}
                        onDismiss={() =>
                          setUnsavedNotes((previous) =>
                            previous?.store === store &&
                            previous.texts.length > 1
                              ? { store, texts: previous.texts.slice(1) }
                              : null,
                          )
                        }
                      />
                      <CanvasWriteStatusBanner
                        tooLarge={state.tooLarge}
                        hasRefusal={state.writeRefusal !== null}
                        onDismiss={store.dismissWriteRefusal}
                      />
                    </div>
                    {!CANVAS_INSPECTOR_ENABLED ||
                    editingDisabled ||
                    !inspectorOpen ? null : (
                      <CanvasInspectorOverlay
                        store={store}
                        frameEvents={frameEvents}
                        selectedNotes={selectedNotes}
                        onClose={() =>
                          setDismissedInspectorKey(
                            canvasInspectorKey(
                              elementSelection,
                              selectedNotes,
                              selectedBoards,
                            ),
                          )
                        }
                      />
                    )}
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
