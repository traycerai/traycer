import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import type { CanvasAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import type { EpicReadArtifactObjectResponse } from "@traycer/protocol/host/epic/artifact-objects";
import type { CanvasBox } from "@/lib/sandbox/canvas-bridge";
import type { ImageBytes } from "@/lib/attachments/image-bytes";
import {
  captureDraftOwnerLifetime,
  draftOwnerLifetimeCurrent,
} from "@/lib/persist/draft-owner";
import { insertedText } from "@/lib/comments/board-file-order";
import { untilAborted } from "@/lib/until-aborted";
import { rememberAttachedCommentRevision } from "@/stores/comments/attached-comment-revision-store";
import type { CanvasAnnotationScope } from "./canvas-annotation-action";
import {
  attachCanvasAnnotation,
  canvasAnnotationElement,
  canvasWindowCaptureBridge,
  captureCanvasRegionWithoutChrome,
  pictureLimit,
} from "./canvas-annotation-attach";
import type { CanvasElementDrawing } from "./canvas-element-drawing";
import type { CanvasSelection } from "./canvas-selection-store";

/**
 * The browser-annotation record for a selected element: the capture the chat
 * composer shows as a card and the agent reads as structured context. Throws
 * while the served source is still loading, since the source range is part of
 * the record for an element that has one.
 *
 * This device also keeps the revision it was made on, so that its card can find
 * the element again.
 */
export function canvasSelectionAnnotationRecord(
  scope: CanvasAnnotationScope,
  selection: CanvasSelection,
  served: {
    readonly source: EpicReadArtifactObjectResponse | undefined;
    /** What the board is read under now (`canvasSourceAuthority`). */
    readonly authority: number | null;
  },
  comment: string,
): CanvasAnnotationRecord {
  // The computer reports a text it saved, or an id, seconds later.
  const text =
    insertedText(selection, selection.servedSha256, served.authority) ??
    (served.source?.kind === "text" ? served.source.text : null);
  if (!selection.element.generated && text === null)
    throw new Error("The artboard source is still loading. Try again.");
  const annotationId = crypto.randomUUID();
  rememberAttachedCommentRevision(annotationId, selection.servedSha256);
  return {
    kind: "browser-annotation",
    annotationId,
    source: {
      kind: "canvas",
      artifactId: scope.artifactId,
      artifactTitle: scope.artifactTitle,
      boardPath: selection.boardPath,
      canvasPage: selection.page,
    },
    capturedAt: Date.now(),
    comment,
    counts: { elements: 1, regions: 0, strokes: 0 },
    elements: [canvasAnnotationElement(selection, text)],
    imageFileName: null,
    imageHash: null,
    droppedElementCount: 0,
  };
}

/** How a send photographs its element: where, and when the picker is gone. */
export interface CanvasAnnotationCapture {
  /** Measured right before the capture, since the board can move while the picker closes. */
  readonly captureRect: () => CanvasBox | null;
  /** Resolves once the caller's picker has left the screen. */
  readonly awaitPickerClosed: () => Promise<void>;
  /** Tried before a photograph that would not show the element well. */
  readonly drawing: CanvasElementDrawing;
}

/**
 * The crop of the selected region, cut from the app window as composited, or
 * `null` where there is nothing to capture (no region, or no window bridge).
 * The picture is taken only once the caller's picker has left the screen and
 * with the selection chrome hidden, so neither ends up in the card.
 *
 * An element that would not show well is drawn meanwhile. A refused drawing
 * changes nothing for the photograph but when it is taken.
 */
export async function captureCanvasAnnotationCrop(
  capture: CanvasAnnotationCapture,
): Promise<ImageBytes | null> {
  const bridge = canvasWindowCaptureBridge();
  const drawing = capture.drawing.showsWell() ? null : capture.drawing.draw();
  // Whether there is anything on screen to photograph is decided now; the
  // rectangle itself is measured again right before the capture.
  if (bridge === null || capture.captureRect() === null) return drawing;
  await capture.awaitPickerClosed();
  // Not awaited where there is none: that gives up the turn too, and the board
  // could move before its place is measured.
  if (drawing !== null) {
    const drawn = await drawing;
    if (drawn !== null) return drawn;
  }
  const crop = await captureCanvasRegionWithoutChrome(
    bridge,
    capture.captureRect,
  );
  return crop === null ? null : new Uint8Array(crop);
}

/**
 * The picture of a send's element. On a phone or in a browser no window can be
 * photographed: there it is a drawing, or none once `limit` ends.
 */
export function takeElementPicture(
  capture: CanvasAnnotationCapture,
  limit: AbortSignal | null,
): Promise<ImageBytes | null> {
  return limit === null
    ? captureCanvasAnnotationCrop(capture)
    : untilAborted(capture.drawing.draw(), limit).catch(() => null);
}

/**
 * Captures the selected region and attaches the record to a chat's composer
 * draft. The capture happens here, on the explicit send, before anything else
 * moves on screen: the selection bar and the comment draft box both route
 * through this one path so their cards match.
 */
export async function captureAndAttachCanvasAnnotation(
  input: CanvasAnnotationCapture & {
    readonly address: ChatDraftAddress;
    readonly record: CanvasAnnotationRecord;
  },
): Promise<CanvasAnnotationRecord | null> {
  const lifetime = captureDraftOwnerLifetime();
  if (lifetime === null) return null;
  const limit = pictureLimit();
  const crop = await takeElementPicture(input, limit);
  if (!draftOwnerLifetimeCurrent(lifetime)) return null;
  return attachCanvasAnnotation({
    address: input.address,
    record: input.record,
    crop,
    limit,
    lifetime,
  });
}
