import type { Viewport } from "@xyflow/react";
import type { CanvasBoard } from "@traycer/protocol/persistence/epic/canvas-layout";
import { boardFrame, type CanvasPageItems } from "./canvas-model";

/** A page's boards in reading order, as {@link canvasPageItems} lists them. */
type PageBoards = CanvasPageItems["boards"];

/** A page opens at this zoom, a size the boards read at, and never fitted. */
const LANDING_ZOOM = 0.6;
/**
 * Where a page's first board lands on screen. It leaves room above the board
 * for its name and for the title an agent puts over the row, which would
 * otherwise open underneath the tools bar.
 */
const LANDING_SPOT = { x: 60, y: 150 };

function canvasLandingView(firstBoard: CanvasBoard | undefined): Viewport {
  const origin =
    firstBoard === undefined ? { x: 0, y: 0 } : boardFrame(firstBoard);
  return {
    x: LANDING_SPOT.x - origin.x * LANDING_ZOOM,
    y: LANDING_SPOT.y - origin.y * LANDING_ZOOM,
    zoom: LANDING_ZOOM,
  };
}

interface Landing {
  readonly page: string;
  /**
   * The view the landing put on screen; null once something else placed the
   * view on this page: a restored view, or a deliberate move.
   */
  readonly view: Viewport | null;
  /** The page had no board when it landed, so its first board lands it again. */
  readonly awaitingBoard: boolean;
}

function land(
  page: string,
  boards: PageBoards,
): Landing & { readonly view: Viewport } {
  const firstBoard = boards.at(0)?.[1];
  return {
    page,
    view: canvasLandingView(firstBoard),
    awaitingBoard: firstBoard === undefined,
  };
}

function sameView(a: Viewport, b: Viewport): boolean {
  return a.x === b.x && a.y === b.y && a.zoom === b.zoom;
}

/**
 * Until a deliberate move, land on the first board each time a page
 * opens. React Flow echoing an unchanged view does not count. Restore
 * moved views only for the lifetime of this editor.
 */
export class CanvasPageViews {
  /** The views the person left on pages they had moved. */
  private readonly left = new Map<string, Viewport>();
  private landing: Landing;
  readonly opening: Viewport;

  constructor(page: string, boards: PageBoards) {
    const opening = land(page, boards);
    this.landing = opening;
    this.opening = opening.view;
  }

  /** The person picks `page`: the view they left there, else a landing. */
  switchTo(page: string, boards: PageBoards, current: Viewport): Viewport {
    this.leave(current);
    const kept = this.left.get(page);
    if (kept !== undefined) {
      this.landing = { page, view: null, awaitingBoard: false };
      return kept;
    }
    const landing = land(page, boards);
    this.landing = landing;
    return landing.view;
  }

  /** A deliberate move takes the view to `page`, and counts as moving it. */
  moveTo(page: string, current: Viewport): void {
    if (page !== this.landing.page) this.leave(current);
    this.landing = { page, view: null, awaitingBoard: false };
  }

  /**
   * Keep the view when layout changes switch pages automatically. Preserve
   * a chosen page even if the layout has yet to list it.
   */
  follow(page: string, chosenPage: string | null): void {
    if (this.landing.page === page || this.landing.page === chosenPage) return;
    this.landing = { ...this.landing, page };
  }

  /**
   * On the first board's arrival, land once if the empty page's view
   * still matches its initial position and zoom.
   */
  boardArrived(
    page: string,
    boards: PageBoards,
    current: Viewport,
  ): Viewport | null {
    const landing = this.landing;
    if (landing.page !== page || !landing.awaitingBoard || boards.length === 0)
      return null;
    if (landing.view === null || !sameView(landing.view, current)) {
      this.landing = { ...landing, awaitingBoard: false };
      return null;
    }
    const next = land(page, boards);
    this.landing = next;
    return next.view;
  }

  /**
   * Keeps the view on the page being left if the person moved it, and forgets
   * it otherwise, so that page lands afresh on the boards it has by then.
   */
  private leave(current: Viewport): void {
    const { page, view } = this.landing;
    if (view !== null && sameView(view, current)) this.left.delete(page);
    else this.left.set(page, current);
  }
}
