import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import { locateElement } from "@traycer/html-source";
import type {
  CanvasAnnotationRecord,
  CanvasElementCapture,
} from "@traycer/protocol/persistence/epic/messages";
import type { CanvasBox } from "@/lib/sandbox/canvas-bridge";
import type { ImageBytes } from "@/lib/attachments/image-bytes";
import {
  createComposerImagePreparationSession,
  prepareComposerImageBytesOrRefuse,
} from "@/lib/composer/composer-image-preparation";
import { scheduleLandingImageReconcile } from "@/lib/composer/landing-image-gc";
import { startImageWrite } from "@/lib/composer/landing-image-store";
import { untilAborted } from "@/lib/until-aborted";
import {
  draftOwnerLifetimeCurrent,
  type DraftOwnerLifetime,
} from "@/lib/persist/draft-owner";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import {
  useCanvasSelectionStore,
  type CanvasSelection,
} from "./canvas-selection-store";

export function canvasAnnotationElement(
  selection: CanvasSelection,
  source: string | null,
): CanvasElementCapture {
  const element = selection.element;
  const box = element.box;
  const sourceRange = canvasSourceRange(selection, source);
  return {
    selector: element.selector,
    tagName: element.tagName,
    elementId: element.elementId,
    classNames: [...element.classNames],
    textPreview: element.textPreview,
    ariaRole: element.ariaRole,
    accessibleName: element.accessibleName,
    boundingBox: {
      ...box,
      top: box.y,
      left: box.x,
      right: box.x + box.width,
      bottom: box.y + box.height,
    },
    computedStyles: [...element.computedStyles],
    sourceRange,
    tid: element.generated ? null : element.tid,
    textRange:
      selection.textRange === null
        ? null
        : {
            start: selection.textRange.start,
            end: selection.textRange.end,
            quote: selection.textRange.quote,
          },
  };
}

function canvasSourceRange(
  selection: CanvasSelection,
  source: string | null,
): CanvasElementCapture["sourceRange"] {
  const element = selection.element;
  if (source === null || element.marker === null || element.generated)
    return null;
  const located = locateElement(source, {
    kind: "position",
    startTagOffset: element.marker,
    tagName: element.tagName,
  });
  if (!located.ok || located.element.startTag === null) return null;
  const start = located.element.startTag.start;
  return {
    start,
    end: located.element.endTag?.end ?? located.element.startTag.end,
    line: source.slice(0, start).split(/\r\n|\r|\n/).length,
  };
}

/** The desktop's `WindowCaptureRect`, which says what `edges` does. */
export interface WindowCaptureRect extends CanvasBox {
  readonly edges: "cover" | "inside";
}

export interface WindowCaptureBridge {
  captureRegion(rect: WindowCaptureRect): Promise<ArrayBuffer | null>;
}

/**
 * Two frames: one for React to commit the hidden chrome, one for the
 * compositor to present it. A hidden window paints no frames at all, so the
 * wait ends as soon as the document is or becomes hidden, allowing the
 * capture to proceed without waiting for the window to be shown again.
 */
export function nextPresentedFrame(): Promise<void> {
  return new Promise((resolve) => {
    if (document.visibilityState === "hidden") {
      resolve();
      return;
    }
    const settle = (): void => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      resolve();
    };
    const onVisibilityChange = (): void => {
      if (document.visibilityState === "hidden") settle();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    requestAnimationFrame(() => requestAnimationFrame(settle));
  });
}

/**
 * Screenshot a region of the app window with nothing of ours painted over the
 * board. The desktop captures the window as composited, so the selection
 * outline, its handles and the action bar would otherwise be cut into the
 * crop with the element. The caller has already waited for its own popover
 * to leave the screen; this hides the overlay's chrome through the capture
 * and restores it whatever the capture does.
 *
 * The rectangle is measured after those frames: the board can be
 * dragged while the picker closes, and a rectangle measured at the pick
 * would then crop the old place. `null` when there is nothing left to
 * photograph by then, or less than one whole pixel of it.
 */
export async function captureCanvasRegionWithoutChrome(
  bridge: WindowCaptureBridge,
  captureRect: () => CanvasBox | null,
): Promise<ArrayBuffer | null> {
  useCanvasSelectionStore.getState().setCapturing(true);
  try {
    await nextPresentedFrame();
    const rect = captureRect();
    if (rect === null) return null;
    // The rectangle ends at the pane, and what is past it can be another
    // person's: not even a part of a pixel of that may be in the picture.
    const crop = await bridge.captureRegion({ ...rect, edges: "inside" });
    if (crop === null)
      throw new Error("The selected region could not be captured. Try again.");
    return crop.byteLength === 0 ? null : crop;
  } finally {
    useCanvasSelectionStore.getState().setCapturing(false);
  }
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
function isCaptureBridge(value: unknown): value is WindowCaptureBridge {
  return isRecord(value) && typeof value.captureRegion === "function";
}
export function canvasWindowCaptureBridge(): WindowCaptureBridge | null {
  const runnerHost: unknown = Reflect.get(globalThis, "runnerHost");
  if (!isRecord(runnerHost) || !isRecord(runnerHost.platform)) return null;
  return isCaptureBridge(runnerHost.platform.window)
    ? runnerHost.platform.window
    : null;
}

/**
 * Canvas cards remain in memory and in a separate window-scoped sidecar bucket
 * until sent. The shared composer-drafts localStorage bucket excludes them.
 * The mirrored composer draft contains content only; draft-head@1.0's legacy
 * stash annotation leaf remains browser-only. Sending carries the complete
 * sidecar through chat.subscribe@1.32 and chat-sync@1.10.
 */
export async function attachCanvasAnnotation(input: {
  readonly address: ChatDraftAddress;
  readonly record: CanvasAnnotationRecord;
  readonly crop: ImageBytes | null;
  readonly limit: AbortSignal | null;
  readonly lifetime: DraftOwnerLifetime | null;
}): Promise<CanvasAnnotationRecord | null> {
  const { lifetime } = input;
  if (lifetime === null || !draftOwnerLifetimeCurrent(lifetime)) return null;
  const { record, crop, limit } = input;
  return placeCanvasAnnotationPicture({
    record,
    crop,
    limit,
    place: (placed) => {
      useComposerDraftStore
        .getState()
        .addBrowserAnnotation(input.address, placed);
      return placed;
    },
    isCurrent: () => draftOwnerLifetimeCurrent(lifetime),
  });
}

/** How long a card waits for a picture where it could go without one before. */
const PICTURE_LIMIT_MS = 1_000;

/**
 * Begun at the press, where the window cannot be photographed, as on a phone:
 * there a card had no picture until its page could draw one, and must not wait
 * long for it. `null` where it can: a photograph takes as long as it takes.
 */
export function pictureLimit(): AbortSignal | null {
  if (canvasWindowCaptureBridge() !== null) return null;
  const limit = new AbortController();
  window.setTimeout(() => limit.abort(), PICTURE_LIMIT_MS);
  return limit.signal;
}

/**
 * Places the card with its picture. With a `limit`, a picture that cannot be
 * kept, or not by then, is left out and the card goes without.
 */
export async function placeCanvasAnnotationPicture<Placed>({
  record,
  crop,
  limit,
  place,
  isCurrent,
}: {
  readonly record: CanvasAnnotationRecord;
  readonly crop: ImageBytes | null;
  readonly limit: AbortSignal | null;
  readonly place: (record: CanvasAnnotationRecord) => Placed;
  readonly isCurrent: () => boolean;
}): Promise<Placed | null> {
  if (limit === null)
    return placeCanvasAnnotationCrop(record, crop, place, isCurrent);
  try {
    return await untilAborted(
      placeCanvasAnnotationCrop(
        record,
        crop,
        place,
        // One that is done later places no second card.
        () => isCurrent() && !limit.aborted,
      ),
      limit,
    );
  } catch {
    return isCurrent() ? place(record) : null;
  }
}

/**
 * Puts the crop into this window's image store, points the record at it and
 * answers what `place` answers for it. `place` puts the record into a
 * composer, an existing chat's sidecar or the new-conversation modal's, or
 * gives it up; the crop is held until it returns.
 */
export async function placeCanvasAnnotationCrop<Placed>(
  record: CanvasAnnotationRecord,
  crop: ImageBytes | null,
  place: (record: CanvasAnnotationRecord) => Placed,
  isCurrent: () => boolean,
): Promise<Placed | null> {
  if (!isCurrent()) return null;
  if (crop === null) return place(record);
  const write = startImageWrite();
  try {
    const prepared = await prepareComposerImageBytesOrRefuse(
      createComposerImagePreparationSession(),
      crop,
      `canvas-selection-${record.annotationId}.png`,
      "image/png",
    );
    if (!isCurrent()) return null;
    if (prepared.kind === "refused")
      throw new Error("The selected region could not be attached.");
    const imageHash = await write.put(prepared.image.bytes);
    if (!isCurrent()) {
      scheduleLandingImageReconcile();
      return null;
    }
    return place({
      ...record,
      imageHash,
      imageFileName: prepared.image.fileName,
    });
  } finally {
    write.end();
  }
}
