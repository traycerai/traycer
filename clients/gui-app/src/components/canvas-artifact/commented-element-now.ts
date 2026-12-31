import type { CanvasElementBox } from "@/lib/sandbox/canvas-bridge";
import type { AnchoredCommentDraft } from "@/stores/comments/anchored-draft-store";
import type { CanvasAnnotationCapture } from "./canvas-annotation-send";
import { frameLocator } from "./canvas-element-locator";
import type { CanvasFrameRegistry } from "./canvas-frame-registry";
import { canvasSelectionCaptureRect } from "./canvas-selection-geometry";
import { commentedOnPage } from "./commented-in-page";

/** Pages answer within 25 ms, also when all of a large one is laid out anew. */
const ANSWER_TIMEOUT_MS = 500;

export interface CommentedElementNow {
  readonly frame: HTMLIFrameElement;
  /** Its `isCutOff` is what the browser said last, up to a frame before. */
  readonly place: CanvasElementBox;
  /** Whether the page that said so is still the one that the window shows. */
  readonly isOnShow: () => boolean;
}

/**
 * Asks the page where the element that a comment is on is at this moment: what
 * the comment's box goes by can be older than a move. `null` where the page does
 * not draw it or answer in time, or is not the one on show by then.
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
  const place = await Promise.race([
    bridge.watchElementPlace(locator),
    new Promise<null>((resolve) => {
      window.setTimeout(() => resolve(null), ANSWER_TIMEOUT_MS);
    }),
  ]);
  const isOnShow = (): boolean => {
    const shown = registry.get(boardPath);
    return (
      shown.bridge === bridge &&
      shown.frame === frame &&
      shown.sha256 === sha256 &&
      shown.readyDocument === readyDocument &&
      // The next page of an html artifact is served before this one is let go.
      bridge.servedDocumentGeneration() === readyDocument &&
      // The page that this one replaced covers it until it has painted.
      !frame.parentElement?.querySelector(":scope > iframe[inert]")
    );
  };
  if (!isOnShow() || place === null || typeof place === "string") return null;
  return { frame, place, isOnShow };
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
      // Cut off by a list it is in, something else stands at its place.
      return now === null || now.place.isCutOff
        ? null
        : canvasSelectionCaptureRect(now.frame, now.place);
    },
    isStillOnShow: () => now?.isOnShow() === true,
  };
}
