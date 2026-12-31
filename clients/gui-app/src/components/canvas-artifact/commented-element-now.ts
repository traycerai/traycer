import type { CanvasBox } from "@/lib/sandbox/canvas-bridge";
import type { AnchoredCommentDraft } from "@/stores/comments/anchored-draft-store";
import type { CanvasAnnotationCapture } from "./canvas-annotation-send";
import { frameLocator } from "./canvas-element-locator";
import type { CanvasFrameRegistry } from "./canvas-frame-registry";
import { canvasSelectionCaptureRect } from "./canvas-selection-geometry";
import { sameCanvasBox } from "./canvas-selection-refresh";
import { commentedOnPage } from "./commented-in-page";

/** A page that hangs must not hold up a send. */
const ANSWER_TIMEOUT_MS = 500;

export interface CommentedElementNow {
  readonly frame: HTMLIFrameElement;
  readonly box: CanvasBox;
  /** Whether it is where it was picked, in its own page's pixels. */
  readonly isInPlace: boolean;
  /** Whether the page that said so is still the one that the window shows. */
  readonly isOnShow: () => boolean;
}

/**
 * Asks the page where the element that a comment is on is at this moment: what
 * the comment's box goes by can be older than a move. `null` where the page does
 * not have it or answer in time, or is not the one on show by then.
 */
export async function commentedElementNow(
  registry: CanvasFrameRegistry,
  draft: AnchoredCommentDraft,
): Promise<CommentedElementNow | null> {
  if (draft.selection === null) return null;
  const { boardPath, element } = draft.selection;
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
  const box = await Promise.race([
    bridge.elementBox(locator),
    new Promise<null>((resolve) => {
      window.setTimeout(() => resolve(null), ANSWER_TIMEOUT_MS);
    }),
  ]);
  if (box === null || !isOnShow()) return null;
  return { frame, box, isInPlace: sameCanvasBox(box, element.box), isOnShow };
}

/**
 * How the element that a comment is on is photographed. Only where it was
 * picked: elsewhere its box does not tell whether anything of it is painted in
 * what the window shows.
 */
export function commentedElementCapture(
  registry: CanvasFrameRegistry,
  draft: AnchoredCommentDraft,
): Omit<CanvasAnnotationCapture, "awaitPickerClosed"> {
  let now: CommentedElementNow | null = null;
  return {
    captureRect: async () => {
      now = await commentedElementNow(registry, draft);
      return now?.isInPlace === true
        ? canvasSelectionCaptureRect(now.frame, now.box)
        : null;
    },
    isStillOnShow: () => now?.isOnShow() === true,
  };
}
