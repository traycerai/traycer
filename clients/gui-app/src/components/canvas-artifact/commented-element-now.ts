import { frameCommentScreenRect } from "@/lib/comments/frame-comment-anchor";
import type {
  CanvasBox,
  CanvasPlaceInPicture,
} from "@/lib/sandbox/canvas-bridge";
import type { AnchoredCommentDraft } from "@/stores/comments/anchored-draft-store";
import type { CanvasAnnotationCapture } from "./canvas-annotation-send";
import { frameLocator } from "./canvas-element-locator";
import type { CanvasFrameRegistry } from "./canvas-frame-registry";
import {
  canvasSelectionCaptureRect,
  clipCanvasBox,
} from "./canvas-selection-geometry";
import { commentedOnPage } from "./commented-in-page";

export interface CommentedElementNow extends CanvasPlaceInPicture {
  readonly frame: HTMLIFrameElement;
  /** Whether the page that said so is still the one that the window shows. */
  readonly isOnShow: () => boolean;
}

/**
 * Asks the page where the element that a comment is on shows at this moment:
 * what the comment's box goes by can be older than a move. `null` where none of
 * it does, or the page does not say in time or is not on show by then.
 */
export async function commentedElementNow(
  registry: CanvasFrameRegistry,
  draft: AnchoredCommentDraft,
): Promise<CommentedElementNow | null> {
  if (draft.selection === null) return null;
  const { boardPath } = draft.selection;
  const asked = registry.get(boardPath);
  const { bridge, frame, sha256, readyDocument } = asked;
  const commented = commentedOnPage(draft, asked);
  const locator = commented === null ? null : frameLocator(commented.element);
  if (
    bridge === null ||
    frame === null ||
    readyDocument === null ||
    locator === null
  )
    return null;
  // A page is not drawn while its pane shows none of it, and would not answer.
  const { clientWidth: width, clientHeight: height } = frame;
  if (canvasSelectionCaptureRect(frame, { x: 0, y: 0, width, height }) === null)
    return null;
  const isOnShow = (): boolean => {
    const now = registry.get(boardPath);
    return (
      now.bridge === bridge &&
      now.frame === frame &&
      now.sha256 === sha256 &&
      now.readyDocument === readyDocument &&
      // The next page of an html artifact is served before this one is let go.
      bridge.servedDocumentGeneration() === readyDocument &&
      // The page that this one replaced covers it until it has painted.
      !frame.parentElement?.querySelector(":scope > iframe[inert]") &&
      // A tab behind another keeps its size and its place in the window.
      frame.checkVisibility({ checkVisibilityCSS: true })
    );
  };
  const place = await bridge.placeInNextPicture(locator);
  return place !== null && isOnShow() ? { ...place, frame, isOnShow } : null;
}

/**
 * Whether enough of the element is in a photograph of `rect`: a whole pixel, as
 * any two hold one, or all of it if it is thinner. Under a clip it takes all,
 * as what that leaves of a part is not known.
 */
function isInPicture(
  { frame, box, shown, isClipped }: CommentedElementNow,
  rect: CanvasBox,
): boolean {
  const whole = frameCommentScreenRect(frame, box);
  // One of no size counts as a pixel, as it does for the rectangle.
  const counted = { width: shown.width || 1, height: shown.height || 1 };
  const part = clipCanvasBox(
    frameCommentScreenRect(frame, { ...shown, ...counted }),
    rect,
  );
  const enough = (size: number) => (isClipped ? size : Math.min(size, 2)) - 0.1;
  return (
    part !== null &&
    part.width >= enough(whole.width) &&
    part.height >= enough(whole.height)
  );
}

/** How the element that a comment is on is photographed. */
export function commentedElementCapture(
  registry: CanvasFrameRegistry,
  draft: AnchoredCommentDraft,
): Omit<CanvasAnnotationCapture, "awaitPickerClosed"> {
  let now: CommentedElementNow | null = null;
  return {
    captureRect: async () => {
      now = await commentedElementNow(registry, draft);
      if (now === null) return null;
      const rect = canvasSelectionCaptureRect(now.frame, now.shown);
      return rect !== null && isInPicture(now, rect) ? rect : null;
    },
    isStillOnShow: () => now?.isOnShow() === true,
  };
}
