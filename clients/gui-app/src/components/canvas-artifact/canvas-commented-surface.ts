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
  CommentedWhere,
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
import type { CommentedInPage } from "./commented-in-page";

function controlsOver(view: Element | null): Element | null {
  return view?.querySelector("[data-controls-over-page]") ?? null;
}

/**
 * What was pressed, where its page has it now, or `null` if it has it no more.
 * The press goes along with its element as the page scrolls or changes.
 */
function pressedBox(
  { rect, selection }: AnchoredCommentDraft,
  pages: CommentedInPage,
): Pick<CommentedPlace, "pressed" | "asPressed"> | null {
  const to = selection === null ? undefined : pages.boxOf(selection);
  if (to === null) return null;
  if (selection === null || to === undefined)
    return { pressed: rect, asPressed: true };
  // A text comes with its element's box of the same moment.
  const from = (selection.textRange?.element ?? selection.element).box;
  const wider = from.width === 0 ? 1 : to.width / from.width;
  const higher = from.height === 0 ? 1 : to.height / from.height;
  return {
    pressed: {
      x: to.x + (rect.x - from.x) * wider,
      y: to.y + (rect.y - from.y) * higher,
      width: rect.width * wider,
      height: rect.height * higher,
    },
  };
}

/** Where the drawn item each press was on was first seen, to tell how it moved. */
const pressedItems = new WeakMap<CanvasBox, CanvasPoint>();

/**
 * What a comment is on, in canvas coordinates, and the page that is on, or
 * `null` once the canvas does not have it.
 */
function pressedOnCanvas(
  draft: AnchoredCommentDraft,
  { boards, notes, pages }: CanvasLayoutSnapshot,
  nodes: readonly CanvasFlowNode[],
  inPage: CommentedInPage,
): (CommentedPlace & { readonly page: string }) | null {
  const { anchor, selection, rect } = draft;
  const firstPage = pages.at(0)?.id ?? "";
  // As the canvas draws it, so that the box goes along with a drag.
  const placeOf = (id: string, saved: CanvasPoint): CanvasPoint =>
    nodes.find((node) => node.id === id)?.position ?? saved;
  if (anchor.kind === "canvas-point") {
    const { noteId } = anchor;
    if (noteId === undefined) {
      const { page } = anchor;
      const isThere = page === firstPage || pages.some(({ id }) => id === page);
      return isThere ? { page, pressed: rect, whole: rect } : null;
    }
    const note = ownValue(notes, noteId);
    if (note === undefined) return null;
    const frame = noteFrame(note);
    const now = placeOf(`note:${noteId}`, frame);
    const before = pressedItems.get(rect) ?? now;
    pressedItems.set(rect, before);
    return {
      page: note.page ?? firstPage,
      pressed: {
        ...rect,
        x: rect.x + now.x - before.x,
        y: rect.y + now.y - before.y,
      },
      whole: { x: now.x, y: now.y, width: frame.w, height: frame.h },
    };
  }
  const board =
    selection === null ? undefined : ownValue(boards, selection.boardPath);
  const inBoard = pressedBox(draft, inPage);
  if (selection === null || board === undefined || inBoard === null)
    return null;
  const { x, y } = placeOf(`board:${selection.boardPath}`, boardFrame(board));
  const pressed = {
    ...inBoard.pressed,
    x: x + inBoard.pressed.x,
    y: y + inBoard.pressed.y,
  };
  return {
    ...inBoard,
    page: board.page ?? firstPage,
    pressed,
    whole: pressed,
  };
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
  inPage,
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
  readonly inPage: CommentedInPage;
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
      const on = pressedOnCanvas(draft, snapshot, drawn.current, inPage);
      if (on === null) return "not-found";
      const { page: pageOfIt, ...place } = on;
      if (pageOfIt !== page) return "another-page";
      if (
        fullscreenBoard !== null &&
        draft.selection?.boardPath !== fullscreenBoard
      )
        return "covered";
      const { x, y, zoom } = seen.current();
      // Only a board in full view is scrolled; the canvas itself pans.
      const scrolled = fullscreenBoard === null ? null : stageRef.current;
      const inPane = (box: CanvasBox): CanvasBox => ({
        x: box.x * zoom + x - (scrolled?.scrollLeft ?? 0),
        y: box.y * zoom + y - (scrolled?.scrollTop ?? 0),
        width: box.width * zoom,
        height: box.height * zoom,
      });
      return {
        ...place,
        pressed: inPane(place.pressed),
        whole: inPane(place.whole),
      };
    };
    const bringIntoView = (draft: AnchoredCommentDraft): void => {
      const on = pressedOnCanvas(draft, snapshot, drawn.current, inPage);
      const stage = stageRef.current;
      if (on === null || stage === null) return;
      const where = locate(draft);
      const at = typeof where === "string" ? null : where.pressed;
      const controls = controlsOver(stage)?.getBoundingClientRect();
      const shownFrom =
        controls === undefined
          ? 0
          : controls.bottom - stage.getBoundingClientRect().top;
      if (
        at !== null &&
        at.x >= 0 &&
        at.y >= shownFrom &&
        at.x + at.width <= stage.clientWidth &&
        at.y + at.height <= stage.clientHeight
      )
        return;
      const board = draft.selection?.boardPath;
      if (fullscreenBoard === null || board === undefined) {
        const { x, y, width, height } = on.pressed;
        reveal.current.point(on.page, {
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
      controlsHide: true,
      locate,
      onMove: (listener) => {
        const stage = stageRef.current;
        const stopSeen = seen.subscribe(listener);
        const stopInPage = inPage.subscribe(listener);
        stage?.addEventListener("scroll", listener);
        onDrawn.add(listener);
        return () => {
          onDrawn.delete(listener);
          stopSeen();
          stopInPage();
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
  }, [snapshot, onDrawn, page, stageRef, seen, fullscreenBoard, inPage]);
}

/** An html page around a comment's box. It has no boards, and scrolls inside its frame. */
export function useHtmlCommentedSurface(
  registry: CanvasFrameRegistry,
  view: RefObject<HTMLElement | null>,
  inPage: CommentedInPage,
  bringIntoView: (draft: AnchoredCommentDraft) => void,
): CommentedSurface {
  // A page loading again has no frame for a moment, and nothing takes its place.
  const last = useRef<CommentedWhere>("covered");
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
        // Without a view, an older version of the artifact is on show.
        if (around === undefined || shown === null) return "covered";
        if (!shown.order.includes(path)) return "not-found";
        if (shown.playedBoard !== null && shown.playedBoard !== path)
          return "another-page";
        const inFrame = pressedBox(draft, inPage);
        if (inFrame === null) return "not-found";
        const { frame } = registry.get(path);
        if (frame === null) return last.current;
        const box = frameCommentScreenRect(frame, inFrame.pressed);
        const pressed = { ...box, x: box.x - around.x, y: box.y - around.y };
        last.current = { ...inFrame, pressed, whole: pressed };
        return last.current;
      },
      onMove: (listener) => {
        const stopInPage = inPage.subscribe(listener);
        const stopPages = registry.subscribe(listener);
        return () => {
          stopInPage();
          stopPages();
        };
      },
      boardName: () => null,
      bringIntoView: (draft) => {
        const path = draft.selection?.boardPath ?? "";
        if (registry.get(path).bridge !== null) bringIntoView(draft);
        else if (registry.view?.revealBoard(path) === true) {
          // Another page has to be turned to first, and answers once it is up.
          const stop = registry.subscribe(() => {
            if (registry.get(path).bridge === null) return;
            stop();
            bringIntoView(draft);
          });
        }
      },
    };
  }, [registry, view, inPage, bringIntoView]);
}
