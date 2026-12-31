import { useMemo } from "react";
import { autoUpdate } from "@floating-ui/dom";
import type { CanvasBox } from "@/lib/sandbox/canvas-bridge";
import type { AnchoredCommentDraft } from "@/stores/comments/anchored-draft-store";

/** Where a comment's subject is, in the pane's coordinates. */
export interface CommentedPlace {
  /** What was pressed, which the box stands beside. */
  readonly pressed: CanvasBox;
  /** All of what the comment is on, where that is more than the press. */
  readonly whole: CanvasBox;
  /** Where it was when it was pressed: its page has not said where it is now. */
  readonly asPressed?: boolean;
  /** It is there with none of it to see, as in a list scrolled past it. */
  readonly isCutOff?: boolean;
}

/**
 * Why a comment's subject has no place in the view. `another-page`: the view
 * shows another page of its artifact. `not-shown`: it is there and not drawn,
 * as behind another board in full view or in a closed fold. `page-changed`: it
 * has no id, and cannot be told from another since its page changed.
 * `not-found`: it is gone.
 */
export type CommentedAway =
  | "another-page"
  | "not-shown"
  | "page-changed"
  | "not-found";

export type CommentedWhere = CommentedPlace | CommentedAway;

/** Whether the reader has the page or board in front that the subject is on. */
export function isAtElement(where: CommentedWhere): boolean {
  return where !== "another-page" && where !== "not-shown";
}

/** The view a comment is written in, as far as the comment's box needs it. */
export interface CommentedSurface {
  /** What the box stays inside. */
  readonly pane: () => Element | null;
  /** The controls over the pane's top, which the box leaves in reach. */
  readonly controls?: () => Element | null;
  /**
   * Whether what lies behind those controls is out of view. A canvas can move
   * it out from there, and a page at its top cannot.
   */
  readonly controlsHide?: boolean;
  readonly locate: (draft: AnchoredCommentDraft) => CommentedWhere;
  /** Reports each move of it, in the frame that draws the move. */
  readonly onMove: (listener: () => void) => () => void;
  /** The name of the board it is on, if it is on one. */
  readonly boardName: (draft: AnchoredCommentDraft) => string | null;
  readonly bringIntoView: (draft: AnchoredCommentDraft) => void;
  /** Takes a wheel turned over the box, where the view moves under it. */
  readonly takeWheel?: (event: WheelEvent) => void;
  /**
   * Uses an Escape pressed outside the box, as on the tab of its tile, for
   * something closer to undo there. `false` leaves it to the box.
   */
  readonly takeEscape?: () => boolean;
}

type Pane = { readonly current: HTMLElement | null };

function elementSurface(
  element: HTMLElement | undefined,
  pane: Pane,
): CommentedSurface {
  // A long document lets go of a page far from view, and the element with it.
  let last: CanvasBox | null = null;
  return {
    pane: () => pane.current,
    locate: (draft) => {
      const around = pane.current?.getBoundingClientRect();
      if (around === undefined) return "not-shown";
      if (element?.isConnected === true) last = element.getBoundingClientRect();
      const { x, y, width, height } = last ?? draft.rect;
      const at = { x: x - around.x, y: y - around.y, width, height };
      return { pressed: at, whole: at };
    },
    onMove: (listener) =>
      element === undefined
        ? () => undefined
        : autoUpdate(element, null, listener),
    boardName: () => null,
    bringIntoView: () => element?.scrollIntoView({ block: "nearest" }),
  };
}

/** The surface of a document that draws what the comment is on as `element`. */
export function useElementSurface(
  element: HTMLElement | undefined,
  pane: Pane,
): CommentedSurface {
  return useMemo(() => elementSurface(element, pane), [element, pane]);
}
