import { useMemo } from "react";
import { autoUpdate } from "@floating-ui/dom";
import type { CanvasBox } from "@/lib/sandbox/canvas-bridge";
import type { AnchoredCommentDraft } from "@/stores/comments/anchored-draft-store";

/** The view a comment is written in, as far as the comment's box needs it. */
export interface CommentedSurface {
  /** What the box stays inside. */
  readonly pane: () => Element | null;
  /**
   * What was pressed, in the pane's coordinates, or `null` where the view does
   * not show it, as on another page of a canvas.
   */
  readonly locate: (draft: AnchoredCommentDraft) => CanvasBox | null;
  /** Reports each move of it, in the frame that draws the move. */
  readonly onMove: (listener: () => void) => () => void;
  /** The name of the board it is on, if it is on one. */
  readonly boardName: (draft: AnchoredCommentDraft) => string | null;
  readonly bringIntoView: (draft: AnchoredCommentDraft) => void;
  /** Takes a wheel turned over the box, where the view moves under it. */
  readonly takeWheel?: (event: WheelEvent) => void;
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
      if (around === undefined) return null;
      if (element?.isConnected === true) last = element.getBoundingClientRect();
      const { x, y, width, height } = last ?? draft.rect;
      return { x: x - around.x, y: y - around.y, width, height };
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
