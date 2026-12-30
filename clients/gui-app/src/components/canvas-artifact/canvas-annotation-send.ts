import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import type { CanvasAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import type { EpicReadArtifactObjectResponse } from "@traycer/protocol/host/epic/artifact-objects";
import type {
  CanvasBox,
  CanvasElementPlace,
} from "@/lib/sandbox/canvas-bridge";
import type { ImageBytes } from "@/lib/attachments/image-bytes";
import {
  captureDraftOwnerLifetime,
  draftOwnerLifetimeCurrent,
} from "@/lib/persist/draft-owner";
import { insertedText } from "@/lib/comments/board-file-order";
import { untilAborted } from "@/lib/until-aborted";
import type { CanvasAnnotationScope } from "./canvas-annotation-action";
import {
  attachCanvasAnnotation,
  canvasAnnotationElement,
  canvasWindowCaptureBridge,
  captureCanvasRegionWithoutChrome,
  pictureLimit,
} from "./canvas-annotation-attach";
import type { CanvasElementPicture } from "./canvas-element-picture";
import type { CanvasSelection } from "./canvas-selection-store";

/**
 * The browser-annotation record for a selected element: the capture the chat
 * composer shows as a card and the agent reads as structured context. Throws
 * while the served source is still loading, since the source range is part of
 * the record for an element that has one.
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
  return {
    kind: "browser-annotation",
    annotationId: crypto.randomUUID(),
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
}

/**
 * The crop of the selected region, cut from the app window as composited, or
 * `null` where there is nothing to capture (no region, or no window bridge).
 * The picture is taken only once the caller's picker has left the screen and
 * with the selection chrome hidden, so neither ends up in the card.
 */
export async function captureCanvasAnnotationCrop(
  capture: CanvasAnnotationCapture,
): Promise<ImageBytes | null> {
  const bridge = canvasWindowCaptureBridge();
  // Whether there is anything on screen to photograph is decided now; the
  // rectangle itself is measured again right before the capture.
  if (bridge === null || capture.captureRect() === null) return null;
  await capture.awaitPickerClosed();
  const crop = await captureCanvasRegionWithoutChrome(
    bridge,
    capture.captureRect,
  );
  return crop === null ? null : new Uint8Array(crop);
}

/** How a send pictures its element, once the caller's picker is gone. */
export type CanvasPictureCapture = CanvasElementPicture &
  Pick<CanvasAnnotationCapture, "awaitPickerClosed">;

/**
 * The picture of a send's element. An element that shows well in the window is
 * photographed: nothing is truer. One that does not, as where it is panned away,
 * under a side panel, zoomed far out, or on a phone, is drawn by its page. Where
 * the page cannot, as with a video, a photograph of what does show has to do.
 * With a `limit` nothing can be photographed, and there is none once it ends.
 */
export async function takeElementPicture(
  capture: CanvasPictureCapture,
  limit: AbortSignal | null,
): Promise<ImageBytes | null> {
  if (limit !== null)
    return untilAborted(capture.draw(), limit).catch(() => null);
  const rectAt = (place: CanvasElementPlace | null): CanvasBox | null => {
    // It can still have a box, where something else shows.
    if (place === "not-drawn") return null;
    // One that is gone, or whose page is silent, is where it was picked.
    return capture.captureRect(place === "not-there" ? null : place);
  };
  let place = await capture.askPlace();
  if (place === "not-drawn") return null;
  const showsWell =
    place === null || place === "not-there"
      ? rectAt(place) !== null
      : capture.showsWell(place);
  if (!showsWell) {
    const drawing = await capture.draw();
    if (drawing !== null) return drawing;
  }
  return captureCanvasAnnotationCrop({
    captureRect: () => rectAt(place),
    awaitPickerClosed: async () => {
      await capture.awaitPickerClosed();
      // It can have moved since. Nothing waits for this answer: it counts if it
      // is there once the window is ready.
      void capture.askPlace().then((now) => {
        place = now ?? place;
      });
    },
  });
}

/**
 * Pictures the selected element and attaches the record to a chat's composer
 * draft. The picture is taken here, on the explicit send, before anything else
 * moves on screen: the selection bar and the comment draft box both route
 * through this one path so their cards match.
 */
export async function captureAndAttachCanvasAnnotation(
  input: CanvasPictureCapture & {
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
