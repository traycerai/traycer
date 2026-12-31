import {
  TabBodySelectedContext,
  useTabBodySelected,
} from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { ReadAheadContext } from "@/components/html-artifact/use-awaited-read";
import type { CanvasPageError } from "@/lib/sandbox/canvas-bridge";
import { CanvasErrorPill } from "./canvas-error-pill";
import {
  memo,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  NodeResizer,
  useViewportStore,
  type NodeProps,
  type OnResizeEnd,
} from "@xyflow/react";
import { Focus, Play, Square } from "lucide-react";
import type { CanvasNote } from "@traycer/protocol/persistence/epic/canvas-layout";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { Input } from "@/components/ui/input";
import { focusCanvasAround } from "@/lib/canvas-page";
import { cn } from "@/lib/utils";
import { CANVAS_UNSTRETCH_CLASS } from "./canvas-wheel";
import { CanvasBoardFrame } from "./canvas-frame";
import { isArtifactPath } from "@/lib/sandbox/artifact-serving/artifact-address";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import { CanvasNoteContent } from "./canvas-note-content";
import { CanvasNoteToolbar } from "./canvas-note-toolbar";
import {
  useCanvasNodeActions,
  type CanvasFlowNode,
  type CanvasNodeActions,
} from "./canvas-node-context";
import { showsInk } from "./canvas-geometry";
import {
  BOARD_HEADER_HEIGHT,
  boardFrame,
  boardName,
  isInkNote,
  noteDimensions,
} from "./canvas-model";
import { TITLE_PADDING } from "./canvas-title-fit";

/** How wide the band over a mark's line that takes the pointer is, on screen. */
const INK_GRAB_SCREEN_WIDTH = 12;

/**
 * `source` where a frame can open it: `null` for a board whose address under
 * the canvas's folder is longer than the sandbox serves, so the board draws
 * its placeholder rather than a frame that can never load. An image note
 * reads its bytes by object and keeps its source.
 */
function frameSource(source: SandboxSource | null): SandboxSource | null {
  if (source?.kind !== "artifact") return source;
  const { treePath, entryPath } = source;
  return isArtifactPath(
    treePath === "" ? entryPath : `${treePath}/${entryPath}`,
  )
    ? source
    : null;
}
function useResizeEnd(
  id: string,
  resize: CanvasNodeActions["resize"],
): OnResizeEnd {
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return (_event, frame) => {
    // The installed resizer can finish its gesture after its node unmounts.
    if (mounted.current) resize(id, frame);
  };
}

function CanvasEditShield({
  path,
  width,
  height,
  actions,
}: {
  readonly path: string;
  readonly width: number;
  readonly height: number;
  readonly actions: CanvasNodeActions;
}) {
  if (
    actions.selectionEnabled &&
    actions.frameEvents?.renderOverlay !== undefined
  )
    return actions.frameEvents.renderOverlay(path, true);
  return (
    <>
      {actions.frameEvents?.renderOverlay?.(path, false)}
      <div
        data-canvas-frame-overlay=""
        className="absolute inset-0 [&]:pointer-events-auto"
        onPointerDown={(event) => {
          if (!actions.selectionEnabled) return;
          const bounds = event.currentTarget.getBoundingClientRect();
          actions.frameEvents?.onEditPointer(path, {
            x: ((event.clientX - bounds.left) * width) / bounds.width,
            y: ((event.clientY - bounds.top) * height) / bounds.height,
          });
        }}
      />
    </>
  );
}

/** What lies over a board's frame: play pins, a pan pass-through, or the edit shield. */
function CanvasBoardOverlay({
  path,
  width,
  height,
  interactive,
  actions,
}: {
  readonly path: string;
  readonly width: number;
  readonly height: number;
  readonly interactive: boolean;
  readonly actions: CanvasNodeActions;
}) {
  const playSurface = interactive && !actions.commentMode;
  // The fullscreen board is a play surface whatever tool was armed inline:
  // there is no toolbar there to disarm a hand tool, so no pan shield either.
  if (playSurface && actions.fullscreenPath === path)
    return <CanvasPlayPins actions={actions} path={path} />;
  // The self variant enables hits without adding xyflow's no-pan marker, so
  // a hand drag that starts here pans the canvas instead of reaching the page.
  // Comment pins and an open thread stay above it and keep their own markers.
  // An armed hand tool claims the pointer even over the playing board.
  if (actions.panMode)
    return (
      <>
        <div aria-hidden className="absolute inset-0 [&]:pointer-events-auto" />
        {actions.frameEvents?.renderOverlay?.(path, false)}
      </>
    );
  if (playSurface) return <CanvasPlayPins actions={actions} path={path} />;
  return (
    <CanvasEditShield
      path={path}
      width={width}
      height={height}
      actions={actions}
    />
  );
}

function CanvasPlayPins(props: {
  readonly path: string;
  readonly actions: CanvasNodeActions;
}) {
  return props.actions.frameEvents?.renderOverlay?.(props.path, false);
}

function CanvasBoardButtons({
  path,
  title,
  actions,
}: {
  readonly path: string;
  readonly title: string;
  readonly actions: CanvasNodeActions;
}) {
  return (
    <div className="touch-auto flex items-center gap-0.5">
      {/* Keyed so React removes the Play button rather than reusing it as Stop:
          a playing board takes the keyboard only when no control holds it. */}
      {actions.playingBoard === path ? (
        <TooltipWrapper
          key="stop"
          label="Stop · Esc"
          side="bottom"
          sideOffset={undefined}
          align={undefined}
        >
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={`Stop ${title} (Escape)`}
            onClick={() => actions.stopPlay()}
          >
            <Square className="fill-current" />
          </Button>
        </TooltipWrapper>
      ) : (
        <TooltipWrapper
          key="play"
          label="Play"
          side="bottom"
          sideOffset={undefined}
          align={undefined}
        >
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={`Play ${title} on canvas`}
            onClick={(event) => {
              event.stopPropagation();
              actions.startPlay(path);
            }}
          >
            <Play />
          </Button>
        </TooltipWrapper>
      )}
      <TooltipWrapper
        label="Open board"
        side="bottom"
        sideOffset={undefined}
        align={undefined}
      >
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={`Play ${title} fullscreen`}
          onClick={() => actions.fullscreen(path)}
        >
          <Focus />
        </Button>
      </TooltipWrapper>
    </div>
  );
}

/**
 * The plain caption above a board. Counter-scaled against the zoom the reader
 * sees so it reads at the same size near normal zoom, with the scale bounded
 * so it occupies at most 100 canvas pixels above its board. It remains the
 * board's drag handle.
 *
 * That zoom is React Flow's, except through a zoom gesture, which stretches
 * the boards past it until the gesture ends: the stretch is divided back out
 * (`CANVAS_UNSTRETCH_CLASS`), so the caption keeps its size meanwhile.
 */
function CanvasBoardHeader({
  path,
  title,
  error,
  actions,
}: {
  readonly path: string;
  readonly title: string;
  readonly error: CanvasPageError | null;
  readonly actions: CanvasNodeActions;
}) {
  const zoom = useViewportStore((state) => state.transform[2]);
  const seenZoom = `${zoom} / var(--canvas-unstretch, 1)`;
  const [renaming, setRenaming] = useState(false);
  return (
    <div
      data-canvas-board-handle=""
      className={cn(
        CANVAS_UNSTRETCH_CLASS,
        "absolute bottom-full left-0 flex origin-bottom-left cursor-grab items-center gap-1 pb-0.5 text-muted-foreground",
      )}
      style={{
        height: BOARD_HEADER_HEIGHT,
        width: `calc(100% * max(${BOARD_HEADER_HEIGHT / 100}, ${seenZoom}))`,
        transform: `scale(min(${100 / BOARD_HEADER_HEIGHT}, 1 / (${seenZoom})))`,
      }}
    >
      <div className="min-w-10 flex-1">
        {renaming ? (
          <CanvasBoardNameInput
            value={title}
            onDone={(name) => {
              if (name !== null) actions.renameBoard(path, name);
              setRenaming(false);
            }}
          />
        ) : (
          <span
            className="block truncate text-ui-sm"
            onDoubleClick={() => {
              if (!actions.viewOnly && actions.playingBoard !== path)
                setRenaming(true);
            }}
          >
            {title}
          </span>
        )}
      </div>
      <CanvasErrorPill
        error={error}
        onAdd={
          actions.viewOnly
            ? null
            : () => {
                if (error !== null) actions.onAddError(path, error);
              }
        }
      />
      <CanvasBoardButtons path={path} title={title} actions={actions} />
    </div>
  );
}

function CanvasBoardNameInput({
  value,
  onDone,
}: {
  readonly value: string;
  readonly onDone: (name: string | null) => void;
}) {
  const cancelled = useRef(false);
  return (
    <Input
      className="touch-auto"
      aria-label="Board name"
      size="xs"
      defaultValue={value}
      ref={(node) => {
        node?.focus();
        node?.select();
      }}
      onBlur={(event) => {
        const name = event.currentTarget.value.trim();
        onDone(
          !cancelled.current && name.length > 0 && name !== value ? name : null,
        );
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.code === "Escape") {
          cancelled.current = true;
          focusCanvasAround(event.currentTarget);
        }
        if (event.code === "Enter") focusCanvasAround(event.currentTarget);
      }}
    />
  );
}

export const CanvasBoardNode = memo(function CanvasBoardNode({
  id,
  data,
  selected,
}: NodeProps<CanvasFlowNode>) {
  const actions = useCanvasNodeActions();
  const onResizeEnd = useResizeEnd(id, actions.resize);
  const admitted = useTabBodySelected() && data.readMode !== "paused";
  const { sourceForBoard } = actions;
  const [error, setError] = useState<CanvasPageError | null>(null);
  const board = data.board;
  const source = useMemo(
    () => (data.live ? frameSource(sourceForBoard(data.path)) : null),
    [sourceForBoard, data.path, data.live],
  );
  if (board === null) return null;
  const frame = boardFrame(board);
  const title = board.title || boardName(data.path);
  const fullscreen = actions.fullscreenPath === data.path;
  // Fullscreen is its own play surface, orthogonal to the in-place play state.
  const interactive = data.play || fullscreen;
  return (
    <div
      className={cn(
        "relative h-full w-full rounded-(--canvas-radius) bg-card shadow-md ring-1 ring-foreground/25",
        selected && !data.play && "ring-2 ring-ring",
        // A quiet "this board is live" marker; the stop icon carries the rest.
        data.play && "ring-2 ring-ring/45",
      )}
      style={
        {
          "--canvas-radius": `${Math.max(0, board.radius ?? 0)}px`,
        } as CSSProperties
      }
    >
      <NodeResizer
        handleClassName="z-10"
        lineClassName="z-10"
        isVisible={!actions.viewOnly && !data.play && selected}
        minWidth={80}
        minHeight={60}
        onResizeEnd={onResizeEnd}
      />
      {fullscreen ? null : (
        <CanvasBoardHeader
          path={data.path}
          title={title}
          error={error}
          actions={actions}
        />
      )}
      <div className="relative h-full w-full overflow-hidden rounded-(--canvas-radius)">
        {source === null ? (
          <div
            role="img"
            aria-label={`${title} preview`}
            className="flex h-full w-full flex-col items-center justify-center gap-2 bg-foreground/5 text-muted-foreground"
          >
            <span className="max-w-full truncate px-4 text-ui-sm">{title}</span>
            <span className="text-ui-xs tabular-nums">
              {Math.round(frame.w)} × {Math.round(frame.h)}
            </span>
          </div>
        ) : (
          <div
            className={cn(
              "touch-auto h-full w-full [&]:pointer-events-auto",
              // Only a board in play takes drags and wheels for itself; every
              // other board lets the canvas pan across it.
              interactive && "canvas-nopan canvas-nowheel",
            )}
          >
            <TabBodySelectedContext value={admitted}>
              <ReadAheadContext value={data.readMode === "preload"}>
                <CanvasBoardFrame
                  path={data.path}
                  title={title}
                  source={source}
                  events={actions.frameEvents}
                  fullscreen={fullscreen}
                  navigation={actions.navigation[data.path] ?? null}
                  mode={interactive ? "play" : "edit"}
                  onError={setError}
                />
              </ReadAheadContext>
            </TabBodySelectedContext>
          </div>
        )}
        <CanvasBoardOverlay
          path={data.path}
          width={frame.w}
          height={frame.h}
          interactive={interactive}
          actions={actions}
        />
      </div>
    </div>
  );
});

/**
 * The select tool picks a mark and a comment-mode press comments on it; no
 * other press does anything to it. A mark that shows no ink can still be
 * picked, to delete it, but keeps no comment from what is under it.
 */
function pressActsOnInk(note: CanvasNote, actions: CanvasNodeActions): boolean {
  return actions.selectionEnabled && (!actions.commentMode || showsInk(note));
}

/**
 * A drawn item's box, which comment mode shows as something to comment on. The
 * item's bar and resize controls go beside it, not in it: React counts the
 * pointer on them as still in the box, wherever they are drawn, and hears no
 * leave when they close under it.
 */
function CanvasNoteBox({
  noteId,
  note,
  size,
  selected,
  actions,
  children,
}: {
  readonly noteId: string;
  readonly note: CanvasNote;
  readonly size: { readonly width: number; readonly height: number };
  readonly selected: boolean;
  readonly actions: CanvasNodeActions;
  readonly children: ReactNode;
}) {
  const [hovered, setHovered] = useState(false);
  const type = note.type ?? "sticky";
  return (
    <>
      <div
        className={cn(
          "relative h-full w-full",
          actions.commentMode && "cursor-crosshair",
          selected && "outline outline-1 outline-ring",
          type === "sticky" &&
            "rounded-sm border border-border bg-(--canvas-note-fill) p-3 shadow-sm",
          type === "title" && "p-(--canvas-title-padding)",
        )}
        style={
          {
            "--canvas-note-fill": note.color ?? "var(--card)",
            "--canvas-title-padding": `${TITLE_PADDING}px`,
          } as CSSProperties
        }
        onPointerEnter={(event) => setHovered(event.pointerType !== "touch")}
        onPointerLeave={() => setHovered(false)}
      >
        {children}
      </div>
      {actions.frameEvents?.renderNoteOutline?.({
        noteId,
        note,
        size,
        hovered: hovered && actions.commentMode,
      })}
    </>
  );
}

export const CanvasNoteNode = memo(function CanvasNoteNode({
  id,
  data,
  width,
  height,
  selected,
}: NodeProps<CanvasFlowNode>) {
  const actions = useCanvasNodeActions();
  const onResizeEnd = useResizeEnd(id, actions.resize);
  const { sourceForBoard } = actions;
  const note = data.note;
  // Only an ink mark's band is sized against the zoom, so only it follows it.
  const zoom = useViewportStore((state) =>
    note !== null && isInkNote(note) ? state.transform[2] : 1,
  );
  const imagePath = note?.type === "image" ? note.src : undefined;
  const imageSource = useMemo(
    () => (imagePath ? sourceForBoard(imagePath) : null),
    [sourceForBoard, imagePath],
  );
  if (note === null) return null;
  const type = note.type ?? "sticky";
  const drawn = noteDimensions(note);
  const readOnly = actions.viewOnly;
  const editing = !readOnly && actions.editingNote === data.path;
  // An armed drawing tool lays its layer over the bar, where a press on a
  // swatch would draw instead.
  const barVisible =
    actions.selectionEnabled && !readOnly && (selected || editing);
  return (
    <>
      <CanvasNoteToolbar id={data.path} note={note} visible={barVisible} />
      <NodeResizer
        // An ink mark's box lets the pointer through. Its corners take it
        // back; its edges do not, as they lie on a rectangle's own line,
        // and a press on that line moves it.
        handleClassName="pointer-events-auto z-10"
        lineClassName="z-10"
        isVisible={!actions.viewOnly && selected}
        minWidth={12}
        minHeight={12}
        onResizeEnd={onResizeEnd}
      />
      <CanvasNoteBox
        noteId={data.path}
        note={note}
        size={{ width: width ?? drawn.width, height: height ?? drawn.height }}
        selected={selected}
        actions={actions}
      >
        <CanvasNoteContent
          note={note}
          imageSource={imageSource}
          inkGrabWidth={
            pressActsOnInk(note, actions) ? INK_GRAB_SCREEN_WIDTH / zoom : null
          }
          viewOnly={readOnly}
          editing={editing}
          onEdit={() => actions.setEditingNote(data.path)}
          onCommit={(text) => {
            // A text label is its text and nothing else: left empty it would
            // stay on the canvas as a placeholder nobody wrote.
            if (type === "title" && (text ?? note.text ?? "").trim() === "")
              actions.removeNote(data.path);
            else if (text !== null) actions.setNoteText(data.path, text);
            actions.setEditingNote(null);
          }}
          onGrow={(height) => {
            const next = Math.ceil(height + (type === "title" ? 8 : 26));
            // Grow around new text without undoing a manually enlarged note.
            if (height > 0 && next > (note.h ?? (type === "title" ? 64 : 160)))
              actions.growNoteHeight(data.path, next);
          }}
        />
      </CanvasNoteBox>
    </>
  );
});
