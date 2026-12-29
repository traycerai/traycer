import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import { locateElement } from "@traycer/html-source";
import type {
  CanvasAnnotationRecord,
  CanvasElementCapture,
} from "@traycer/protocol/persistence/epic/messages";
import type { CanvasBox } from "@/lib/sandbox/canvas-bridge";
import type { PreparedImage } from "@/lib/composer/composer-image-preparation-session";
import { scheduleLandingImageReconcile } from "@/lib/composer/landing-image-gc";
import {
  startImageWrite,
  type LandingImageWrite,
} from "@/lib/composer/landing-image-store";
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
 * photograph by then, less than one whole pixel of it, or no photograph.
 * Rejects once `signal` ends the wait, with the chrome back.
 */
export async function captureCanvasRegionWithoutChrome(
  bridge: WindowCaptureBridge,
  captureRect: () => Promise<CanvasBox | null>,
  signal: AbortSignal,
): Promise<ArrayBuffer | null> {
  useCanvasSelectionStore.getState().setCapturing(true);
  try {
    await untilAborted(nextPresentedFrame(), signal);
    const rect = await untilAborted(captureRect(), signal);
    if (rect === null) return null;
    // The rectangle ends at the pane, and what is past it can be another
    // person's: not even a part of a pixel of that may be in the picture.
    const crop = await untilAborted(
      bridge.captureRegion({ ...rect, edges: "inside" }),
      signal,
    );
    return crop === null || crop.byteLength === 0 ? null : crop;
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
  readonly picture: PreparedImage | null;
  readonly signal: AbortSignal;
  readonly lifetime: DraftOwnerLifetime | null;
}): Promise<CanvasAnnotationRecord | null> {
  const { lifetime } = input;
  if (lifetime === null || !draftOwnerLifetimeCurrent(lifetime)) return null;
  return placeCanvasAnnotation(
    input.record,
    input.picture,
    input.signal,
    (record) => {
      if (!draftOwnerLifetimeCurrent(lifetime)) return null;
      useComposerDraftStore
        .getState()
        .addBrowserAnnotation(input.address, record);
      return record;
    },
  );
}

export function pictureFileName(record: CanvasAnnotationRecord): string {
  return `canvas-selection-${record.annotationId}.png`;
}

/** The hash `picture` is stored under: `null` if it fails or `signal` ends it. */
async function storedPicture(
  write: LandingImageWrite,
  picture: PreparedImage,
  signal: AbortSignal,
): Promise<string | null> {
  const storing = write.put(picture.bytes);
  try {
    return await untilAborted(storing, signal);
  } catch {
    // No card has it, should it be stored after all.
    void storing.then(scheduleLandingImageReconcile, () => undefined);
    return null;
  }
}

/**
 * Puts the picture into this window's image store, points the record at it and
 * answers what `place` answers for it. A picture that is not stored by the time
 * `signal` ends is left out. `place` puts the record into a composer, an
 * existing chat's sidecar or the new-conversation modal's, or gives it up with
 * `null`; the picture is held until it returns.
 */
export async function placeCanvasAnnotation<Placed>(
  record: CanvasAnnotationRecord,
  picture: PreparedImage | null,
  signal: AbortSignal,
  place: (record: CanvasAnnotationRecord) => Placed | null,
): Promise<Placed | null> {
  if (picture === null) return place(record);
  const write = startImageWrite();
  try {
    const imageHash = await storedPicture(write, picture, signal);
    const placed = place(
      imageHash === null
        ? record
        : { ...record, imageHash, imageFileName: picture.fileName },
    );
    if (placed === null) scheduleLandingImageReconcile();
    return placed;
  } finally {
    write.end();
  }
}
