import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { CanvasLayoutSnapshot } from "@traycer/protocol/persistence/epic/canvas-layout";
import type {
  CommentedPlace,
  CommentedSurface,
} from "@/components/comments/commented-surface";
import type { StackedPin } from "@/lib/comments/stack-comment-pins";
import { frameCommentScreenRect } from "@/lib/comments/frame-comment-anchor";
import { ownValue } from "@/lib/own-value";
import type { CanvasBox } from "@/lib/sandbox/canvas-bridge";
import type { AnchoredCommentDraft } from "@/stores/comments/anchored-draft-store";
import type { CanvasFrameRegistry } from "./canvas-frame-registry";
import { boardFrame, noteFrame, type CanvasPoint } from "./canvas-model";
import type { CanvasFlowNode } from "./canvas-node-context";
import type { CanvasSeenViewport } from "./canvas-seen-viewport";
import {
  sameCanvasElement,
  useCanvasSelectionStore,
} from "./canvas-selection-store";

function controlsOver(view: Element | null): Element | null {
  return view?.querySelector("[data-controls-over-page]") ?? null;
}

/** Where each press was last seen in its page, once that has moved it. */
const movedPresses = new WeakMap<CanvasBox, CanvasBox>();

/**
 * What was pressed, where its page has it now. The outline follows its element
 * as the page scrolls or changes, and the press goes along with that.
 */
function pressedBox({ rect, selection }: AnchoredCommentDraft): CanvasBox {
  const outlined = useCanvasSelectionStore.getState().selection;
  if (
    selection === null ||
    outlined?.artifactId !== selection.artifactId ||
    outlined.boardPath !== selection.boardPath ||
    !sameCanvasElement(outlined.element, selection.element)
  )
    return movedPresses.get(rect) ?? rect;
  const from = selection.element.box;
  const to = outlined.element.box;
  const wider = from.width === 0 ? 1 : to.width / from.width;
  const higher = from.height === 0 ? 1 : to.height / from.height;
  const now = {
    x: to.x + (rect.x - from.x) * wider,
    y: to.y + (rect.y - from.y) * higher,
    width: rect.width * wider,
    height: rect.height * higher,
  };
  movedPresses.set(rect, now);
  return now;
}

/** Where the drawn item each press was on was first seen, to tell how it moved. */
const pressedItems = new WeakMap<CanvasBox, CanvasPoint>();

/**
 * What was pressed on a canvas and all of what the comment is on, in canvas
 * coordinates, and the page that is on.
 */
function pressedOnCanvas(
  draft: AnchoredCommentDraft,
  { boards, notes, pages }: CanvasLayoutSnapshot,
  nodes: readonly CanvasFlowNode[],
): {
  readonly page: string;
  readonly box: CanvasBox;
  readonly whole: CanvasBox;
} | null {
  const { anchor, selection, rect } = draft;
  const firstPage = pages.at(0)?.id ?? "";
  // As the canvas draws it, so that the box goes along with a drag.
  const placeOf = (id: string, saved: CanvasPoint): CanvasPoint =>
    nodes.find((node) => node.id === id)?.position ?? saved;
  if (anchor.kind === "canvas-point") {
    const { noteId } = anchor;
    const note = noteId === undefined ? undefined : ownValue(notes, noteId);
    if (note === undefined)
      return { page: anchor.page, box: rect, whole: rect };
    const frame = noteFrame(note);
    const now = placeOf(`note:${noteId}`, frame);
    const before = pressedItems.get(rect) ?? now;
    pressedItems.set(rect, before);
    return {
      page: note.page ?? firstPage,
      box: {
        ...rect,
        x: rect.x + now.x - before.x,
        y: rect.y + now.y - before.y,
      },
      whole: { x: now.x, y: now.y, width: frame.w, height: frame.h },
    };
  }
  const board =
    selection === null ? undefined : ownValue(boards, selection.boardPath);
  if (selection === null || board === undefined) return null;
  const { x, y } = placeOf(`board:${selection.boardPath}`, boardFrame(board));
  const pressed = pressedBox(draft);
  const box = { ...pressed, x: x + pressed.x, y: y + pressed.y };
  return { page: board.page ?? firstPage, box, whole: box };
}

/** The canvas around a comment's box. */
export function useCanvasCommentedSurface({
  snapshot,
  nodes,
  page,
  stageRef,
  seen,
  fullscreenBoard,
  revealBoard,
  revealPoint,
}: {
  readonly snapshot: CanvasLayoutSnapshot;
  /** The boards and drawn items where they are drawn now. */
  readonly nodes: readonly CanvasFlowNode[];
  readonly page: string;
  readonly stageRef: RefObject<HTMLDivElement | null>;
  readonly seen: CanvasSeenViewport;
  readonly fullscreenBoard: string | null;
  readonly revealBoard: (path: string) => void;
  readonly revealPoint: (page: string, point: StackedPin) => void;
}): CommentedSurface {
  // A drag is new nodes on every step, which must move the box and not start
  // its placing over.
  const drawn = useRef(nodes);
  const [onDrawn] = useState(() => new Set<() => void>());
  useLayoutEffect(() => {
    drawn.current = nodes;
    for (const listener of onDrawn) listener();
  }, [nodes, onDrawn]);
  // Both are new with every size the canvas takes, as through a divider's drag.
  const reveal = useRef({ board: revealBoard, point: revealPoint });
  useLayoutEffect(() => {
    reveal.current = { board: revealBoard, point: revealPoint };
  }, [revealBoard, revealPoint]);
  return useMemo(() => {
    const locate: CommentedSurface["locate"] = (draft) => {
      const pressed = pressedOnCanvas(draft, snapshot, drawn.current);
      if (
        pressed?.page !== page ||
        (fullscreenBoard !== null &&
          draft.selection?.boardPath !== fullscreenBoard)
      )
        return null;
      const { x, y, zoom } = seen.current();
      // Only a board in full view is scrolled; the canvas itself pans.
      const scrolled = fullscreenBoard === null ? null : stageRef.current;
      const inPane = (box: CanvasBox): CanvasBox => ({
        x: box.x * zoom + x - (scrolled?.scrollLeft ?? 0),
        y: box.y * zoom + y - (scrolled?.scrollTop ?? 0),
        width: box.width * zoom,
        height: box.height * zoom,
      });
      return { pressed: inPane(pressed.box), whole: inPane(pressed.whole) };
    };
    const bringIntoView = (draft: AnchoredCommentDraft): void => {
      const pressed = pressedOnCanvas(draft, snapshot, drawn.current);
      const stage = stageRef.current;
      if (pressed === null || stage === null) return;
      const at = locate(draft)?.pressed ?? null;
      if (
        at !== null &&
        at.x >= 0 &&
        at.y >= 0 &&
        at.x + at.width <= stage.clientWidth &&
        at.y + at.height <= stage.clientHeight
      )
        return;
      const board = draft.selection?.boardPath;
      if (fullscreenBoard === null || board === undefined) {
        const { x, y, width, height } = pressed.box;
        reveal.current.point(pressed.page, {
          box: { x: x + width / 2, y: y + height / 2 },
          stacked: 0,
        });
      } else if (at === null) reveal.current.board(board);
      else
        stage.scrollBy({
          left: at.x + at.width / 2 - stage.clientWidth / 2,
          top: at.y + at.height / 2 - stage.clientHeight / 2,
          behavior: "smooth",
        });
    };
    return {
      pane: () => stageRef.current,
      controls: () => controlsOver(stageRef.current),
      locate,
      onMove: (listener) => {
        const stage = stageRef.current;
        const stopSeen = seen.subscribe(listener);
        const stopOutline = useCanvasSelectionStore.subscribe(listener);
        stage?.addEventListener("scroll", listener);
        onDrawn.add(listener);
        return () => {
          onDrawn.delete(listener);
          stopSeen();
          stopOutline();
          stage?.removeEventListener("scroll", listener);
        };
      },
      boardName: ({ selection }) => {
        if (selection === null) return null;
        const { boardPath } = selection;
        return ownValue(snapshot.boards, boardPath)?.title || boardPath;
      },
      bringIntoView,
      takeWheel: (event) => {
        const stage = stageRef.current;
        // The canvas takes it as its own; a board in full view scrolls.
        if (stage?.dispatchEvent(new WheelEvent("wheel", event)) === true)
          stage.scrollBy({ left: event.deltaX, top: event.deltaY });
      },
    };
  }, [snapshot, onDrawn, page, stageRef, seen, fullscreenBoard]);
}

/** An html page around a comment's box. It has no boards, and scrolls inside its frame. */
export function useHtmlCommentedSurface(
  registry: CanvasFrameRegistry,
  view: RefObject<HTMLElement | null>,
  bringIntoView: (draft: AnchoredCommentDraft) => void,
): CommentedSurface {
  // A page loading again has no frame for a moment, and nothing takes its place.
  const last = useRef<CommentedPlace | null>(null);
  return useMemo(() => {
    // What the page is drawn in. Raised over the task, it leaves the view's own
    // element behind.
    const pane = (): Element | null =>
      view.current?.querySelector("iframe")?.offsetParent ?? view.current;
    return {
      pane,
      controls: () => controlsOver(view.current),
      locate: (draft) => {
        const around = pane()?.getBoundingClientRect();
        const path = draft.selection?.boardPath ?? "";
        const shown = registry.view;
        // Another page of the artifact is on show, or an older version of it.
        if (
          around === undefined ||
          shown === null ||
          (shown.playedBoard !== null && shown.playedBoard !== path)
        )
          return null;
        const { frame } = registry.get(path);
        if (frame === null) return last.current;
        const box = frameCommentScreenRect(frame, pressedBox(draft));
        const at = { ...box, x: box.x - around.x, y: box.y - around.y };
        last.current = { pressed: at, whole: at };
        return last.current;
      },
      onMove: (listener) => {
        const stopOutline = useCanvasSelectionStore.subscribe(listener);
        const stopPages = registry.subscribe(listener);
        return () => {
          stopOutline();
          stopPages();
        };
      },
      boardName: () => null,
      bringIntoView: (draft) => {
        if (draft.selection !== null)
          registry.view?.revealBoard(draft.selection.boardPath);
        bringIntoView(draft);
      },
    };
  }, [registry, view, bringIntoView]);
}
