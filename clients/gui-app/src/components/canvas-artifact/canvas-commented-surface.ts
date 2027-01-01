import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { CanvasLayoutSnapshot } from "@traycer/protocol/persistence/epic/canvas-layout";
import type {
  CommentedAway,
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
import {
  boardFrame,
  canvasItemPage,
  noteFrame,
  type CanvasDrawnItems,
  type CanvasPoint,
} from "./canvas-model";
import type { CanvasFlowNode } from "./canvas-node-context";
import type { CanvasSeenViewport } from "./canvas-seen-viewport";
import type { CanvasSelection } from "./canvas-selection-store";
import { wheelUnit } from "./canvas-wheel";
import type { CommentedInPage } from "./commented-in-page";

function controlsOver(view: Element | null): Element | null {
  return view?.querySelector("[data-controls-over-page]") ?? null;
}

/** Whether all of `at` can be seen in `stage`, below the controls over it. */
function showsWhole(at: CanvasBox, stage: HTMLElement): boolean {
  const controls = controlsOver(stage)?.getBoundingClientRect();
  const top =
    controls === undefined
      ? 0
      : controls.bottom - stage.getBoundingClientRect().top;
  return (
    at.x >= 0 &&
    at.y >= top &&
    at.x + at.width <= stage.clientWidth &&
    at.y + at.height <= stage.clientHeight
  );
}

interface CanvasAround {
  readonly snapshot: CanvasLayoutSnapshot;
  /** What of the layout the canvas draws, on any of its pages. */
  readonly drawnItems: CanvasDrawnItems;
  /** The boards and drawn items where they are drawn now. */
  readonly nodes: readonly CanvasFlowNode[];
  readonly inPage: CommentedInPage;
}

type InPlace = Pick<CommentedPlace, "pressed" | "asPressed" | "isCutOff">;

/**
 * What was pressed, where its page has it now. The press goes along with its
 * element as the page scrolls or changes.
 */
function pressedBox(
  { rect, selection }: AnchoredCommentDraft,
  pages: CommentedInPage,
): InPlace | CommentedAway {
  const to = selection === null ? undefined : pages.placeOf(selection);
  if (to === "not-there") return "not-found";
  if (to === "not-drawn") return "not-shown";
  if (to === "page-changed") return to;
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
    isCutOff: to.isCutOff,
  };
}

/** The last name of each commented board, for one that is gone. */
const boardNames = new WeakMap<CanvasSelection, string>();

/** Where the drawn item each press was on was first seen, to tell how it moved. */
const pressedItems = new WeakMap<CanvasBox, CanvasPoint>();

/**
 * The page of the canvas a comment is on, and where on that, in canvas
 * coordinates. `null` once the canvas does not draw it on any page, as a board
 * whose file is gone and whose place in the layout is kept.
 */
function pressedOnCanvas(
  draft: AnchoredCommentDraft,
  { snapshot, drawnItems, nodes, inPage }: CanvasAround,
): {
  readonly page: string;
  readonly at: CommentedPlace | CommentedAway;
} | null {
  const { anchor, selection, rect } = draft;
  // As the canvas draws it, so that the box goes along with a drag.
  const placeOf = (id: string, saved: CanvasPoint): CanvasPoint =>
    nodes.find((node) => node.id === id)?.position ?? saved;
  if (anchor.kind === "canvas-point") {
    const { noteId, page } = anchor;
    if (noteId === undefined)
      return drawnItems.pages.includes(page)
        ? { page, at: { pressed: rect, whole: rect } }
        : null;
    const note = ownValue(snapshot.notes, noteId);
    if (note === undefined) return null;
    const { x, y, w, h } = noteFrame(note);
    const now = placeOf(`note:${noteId}`, { x, y });
    const before = pressedItems.get(rect) ?? now;
    pressedItems.set(rect, before);
    return {
      page: canvasItemPage(snapshot.pages, note),
      at: {
        pressed: {
          ...rect,
          x: rect.x + now.x - before.x,
          y: rect.y + now.y - before.y,
        },
        whole: { x: now.x, y: now.y, width: w, height: h },
      },
    };
  }
  if (selection === null) return null;
  const { boardPath } = selection;
  const board = ownValue(snapshot.boards, boardPath);
  if (board === undefined || !drawnItems.boards.includes(boardPath))
    return null;
  const page = canvasItemPage(snapshot.pages, board);
  const inBoard = pressedBox(draft, inPage);
  if (typeof inBoard === "string") return { page, at: inBoard };
  const { x, y } = placeOf(`board:${boardPath}`, boardFrame(board));
  const pressed = {
    ...inBoard.pressed,
    x: x + inBoard.pressed.x,
    y: y + inBoard.pressed.y,
  };
  return { page, at: { ...inBoard, pressed, whole: pressed } };
}

/** The canvas around a comment's box. */
export function useCanvasCommentedSurface({
  snapshot,
  drawnItems,
  nodes,
  page,
  stageRef,
  seen,
  fullscreenBoard,
  revealBoard,
  revealPoint,
  takeEscape,
  inPage,
}: CanvasAround & {
  readonly page: string;
  readonly stageRef: RefObject<HTMLDivElement | null>;
  readonly seen: CanvasSeenViewport;
  readonly fullscreenBoard: string | null;
  readonly revealBoard: (path: string) => void;
  readonly revealPoint: (page: string, point: StackedPin) => void;
  readonly takeEscape: () => boolean;
}): CommentedSurface {
  // A drag is new nodes on every step, which must move the box and not start
  // its placing over.
  const drawn = useRef(nodes);
  const [onDrawn] = useState(() => new Set<() => void>());
  useLayoutEffect(() => {
    drawn.current = nodes;
    for (const listener of onDrawn) listener();
  }, [nodes, onDrawn]);
  // These are new with every size the canvas takes, as through a divider's drag.
  const canvas = useRef({ revealBoard, revealPoint, takeEscape });
  useLayoutEffect(() => {
    canvas.current = { revealBoard, revealPoint, takeEscape };
  }, [revealBoard, revealPoint, takeEscape]);
  return useMemo(() => {
    const onCanvas = (draft: AnchoredCommentDraft) =>
      pressedOnCanvas(draft, {
        snapshot,
        drawnItems,
        nodes: drawn.current,
        inPage,
      });
    const locate: CommentedSurface["locate"] = (draft) => {
      const on = onCanvas(draft);
      if (on === null) return "not-found";
      // Full view goes through the boards of every page.
      if (draft.selection?.boardPath !== fullscreenBoard) {
        if (on.page !== page) return "another-page";
        if (fullscreenBoard !== null) return "not-shown";
      }
      if (typeof on.at === "string") return on.at;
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
        ...on.at,
        pressed: inPane(on.at.pressed),
        whole: inPane(on.at.whole),
      };
    };
    const moveCanvasTo = (draft: AnchoredCommentDraft): void => {
      const on = onCanvas(draft);
      const stage = stageRef.current;
      if (on === null || stage === null) return;
      const board = draft.selection?.boardPath;
      const isInFullView = fullscreenBoard !== null && board !== undefined;
      // The canvas underneath goes to the comment's page, however little there
      // is to do in full view itself.
      if (isInFullView) canvas.current.revealBoard(board);
      const where = locate(draft);
      const at = typeof where === "string" ? null : where.pressed;
      if (at !== null && showsWhole(at, stage)) return;
      if (typeof on.at !== "string" && !isInFullView) {
        const { x, y, width, height } = on.at.pressed;
        canvas.current.revealPoint(on.page, {
          box: { x: x + width / 2, y: y + height / 2 },
          stacked: 0,
        });
      } else if (at !== null)
        stage.scrollBy({
          left: at.x + at.width / 2 - stage.clientWidth / 2,
          top: at.y + at.height / 2 - stage.clientHeight / 2,
          behavior: "smooth",
        });
      else if (board !== undefined && !isInFullView)
        canvas.current.revealBoard(board);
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
        const board = ownValue(snapshot.boards, boardPath);
        if (board !== undefined)
          boardNames.set(selection, board.title || boardPath);
        return boardNames.get(selection) ?? boardPath;
      },
      bringIntoView: (draft) => {
        void inPage.reveal().then((isOpen) => {
          if (isOpen) moveCanvasTo(draft);
        });
      },
      takeWheel: (event) => {
        const stage = stageRef.current;
        // The canvas takes it as its own; a board in full view scrolls.
        if (stage?.dispatchEvent(new WheelEvent("wheel", event)) !== true)
          return;
        const unit = wheelUnit(event.deltaMode, stage.clientHeight);
        stage.scrollBy({
          left: event.deltaX * unit,
          top: event.deltaY * unit,
        });
      },
      takeEscape: () => canvas.current.takeEscape(),
    };
  }, [
    snapshot,
    drawnItems,
    onDrawn,
    page,
    stageRef,
    seen,
    fullscreenBoard,
    inPage,
  ]);
}

/** An html page around a comment's box. It has no boards, and scrolls inside its frame. */
export function useHtmlCommentedSurface({
  registry,
  watchReader,
  view,
  inPage,
  draftId,
  bringIntoView,
}: {
  readonly registry: CanvasFrameRegistry;
  /** Tells, from the call on, whether the reader has done something else. */
  readonly watchReader: () => () => boolean;
  readonly view: RefObject<HTMLElement | null>;
  readonly inPage: CommentedInPage;
  /** The comment open in this view, if any. */
  readonly draftId: string | null;
  readonly bringIntoView: (draft: AnchoredCommentDraft) => void;
}): CommentedSurface {
  // A page loading again has no frame for a moment, and nothing takes its place.
  const last = useRef<CommentedWhere>("not-shown");
  // Another page has to be turned to first, and answers once it is up. That is
  // waited for once, and no longer than the comment is open.
  const stopWaiting = useRef((): void => undefined);
  useEffect(() => () => stopWaiting.current(), [draftId]);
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
        if (around === undefined || shown === null) return "not-shown";
        if (!shown.order.includes(path)) return "not-found";
        if (shown.playedBoard !== null && shown.playedBoard !== path)
          return "another-page";
        const inFrame = pressedBox(draft, inPage);
        if (typeof inFrame === "string") return inFrame;
        const { frame } = registry.get(path);
        // One taken out of the document measures as the window's corner.
        if (frame?.isConnected !== true) return last.current;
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
        stopWaiting.current();
        if (registry.get(path).bridge !== null) bringIntoView(draft);
        else if (registry.view?.revealBoard(path) === true) {
          // From after that turn, which is the app's.
          const hasActed = watchReader();
          stopWaiting.current = registry.subscribe(() => {
            if (registry.get(path).bridge === null) return;
            stopWaiting.current();
            if (!hasActed()) bringIntoView(draft);
          });
        }
      },
    };
  }, [registry, watchReader, view, inPage, bringIntoView]);
}
