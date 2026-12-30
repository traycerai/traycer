import type { ImageBytes } from "@/lib/attachments/image-bytes";
import { sniffImageMimeType } from "@/lib/attachments/image-mime-signature";
import { createComposerImagePreparationSession } from "@/lib/composer/composer-image-preparation";
import {
  sniffImageDimensions,
  type PreparedImage,
} from "@/lib/composer/composer-image-preparation-session";
import { base64ToBytes } from "@/lib/composer/image-base64";
import { decodeBitmap } from "@/lib/images/bitmap-codec";
import {
  CANVAS_PICTURE,
  canvasElementLocator,
  type CanvasBox,
  type CanvasElement,
} from "@/lib/sandbox/canvas-bridge";
import { untilAborted } from "@/lib/until-aborted";
import {
  canvasWindowCaptureBridge,
  captureCanvasRegionWithoutChrome,
} from "./canvas-annotation-attach";
import type { CanvasSelectionFrame } from "./canvas-frame-registry";
import {
  canvasSelectionCaptureRect,
  canvasSelectionShowsWell,
} from "./canvas-selection-geometry";

/**
 * What a photograph has to show of an element: `well`, all of it that its page
 * shows and as large, or `some` of it.
 */
type Showing = "well" | "some";

/** The two ways to the picture of an element. Either gives none by `null`. */
export interface CanvasElementPicture {
  /** Whether the page of the press is still the one that is shown. */
  readonly isOfShownPage: () => boolean;
  /** Its page draws it, wherever the page is on the screen. */
  readonly draw: () => Promise<ImageBytes | null>;
  /** Where in the window it can be photographed now, if it shows so there. */
  readonly captureRect: (showing: Showing) => Promise<CanvasBox | null>;
}

export const NO_ELEMENT_PICTURE: CanvasElementPicture = {
  isOfShownPage: () => false,
  draw: () => Promise.resolve(null),
  captureRect: () => Promise.resolve(null),
};

/** The first colour behind a frame, which shows through a page without one. */
function backdropOf(frame: HTMLIFrameElement): string {
  let behind: Element | null = frame;
  while (behind !== null) {
    const { backgroundColor } = window.getComputedStyle(behind);
    if (backgroundColor !== "rgba(0, 0, 0, 0)") return backgroundColor;
    behind = behind.parentElement;
  }
  return "Canvas";
}

const PNG_DATA_URL = "data:image/png;base64,";

/** The bytes a page says are its drawing, only if they are a picture. */
async function drawnPicture(drawing: string): Promise<ImageBytes | null> {
  if (!drawing.startsWith(PNG_DATA_URL)) return null;
  const bytes = base64ToBytes(drawing.slice(PNG_DATA_URL.length));
  if (bytes === null || sniffImageMimeType(bytes) !== "image/png") return null;
  const size = sniffImageDimensions(bytes, "image/png");
  // Read before it is decoded: a small file can say that it is a huge one.
  if (
    size === null ||
    Math.max(size.width, size.height) > CANVAS_PICTURE.longestEdge
  )
    return null;
  return decodeBitmap(new Blob([bytes], { type: "image/png" })).then(
    (decoded) => {
      decoded.close();
      return bytes;
    },
    () => null,
  );
}

/**
 * Called at the press. Both ways are of the page that is shown then: one that
 * takes its place while a picture is waited for shows something else. In the same
 * frame it does so from the moment it is asked for, as it can be painted before
 * it says that it is there.
 */
export function canvasElementPicture(
  mounted: () => Pick<CanvasSelectionFrame, "frame" | "bridge">,
  element: CanvasElement,
): CanvasElementPicture {
  const { frame, bridge } = mounted();
  if (frame === null || bridge === null) return NO_ELEMENT_PICTURE;
  const generation = bridge.servedDocumentGeneration();
  const isOfShownPage = (): boolean =>
    mounted().frame === frame &&
    mounted().bridge === bridge &&
    !bridge.isBeingReplaced() &&
    bridge.servedDocumentGeneration() === generation;
  return {
    isOfShownPage,
    draw: async () => {
      const drawing = await bridge.drawElement(element, {
        backdrop: backdropOf(frame),
        colorScheme:
          window.getComputedStyle(frame).colorScheme === "dark"
            ? "dark"
            : "light",
      });
      return drawing === null ? null : drawnPicture(drawing);
    },
    captureRect: async (showing) => {
      const place = await bridge.elementPlace(canvasElementLocator(element));
      // A page can say where one is that it does not draw: something else shows there.
      if (place === null || typeof place === "string" || !isOfShownPage())
        return null;
      return showing === "some" || canvasSelectionShowsWell(frame, place)
        ? canvasSelectionCaptureRect(frame, place)
        : null;
    },
  };
}

export interface CanvasAnnotationCapture extends CanvasElementPicture {
  /** Resolves once the caller's picker has left the screen. */
  readonly awaitPickerClosed: () => Promise<void>;
}

/**
 * The element cut from the app window as composited, or `null` where there is
 * nothing to photograph (it does not show so, or no window bridge). The picture
 * is taken only once the caller's picker has left the screen and with the
 * selection chrome hidden, so neither ends up in the card.
 */
async function photograph(
  capture: CanvasAnnotationCapture,
  showing: Showing,
  signal: AbortSignal,
): Promise<ImageBytes | null> {
  const bridge = canvasWindowCaptureBridge();
  const captureRect = () => capture.captureRect(showing);
  // Whether there is anything on screen to photograph is decided now; the
  // rectangle itself is measured again right before the capture.
  if (bridge === null || (await untilAborted(captureRect(), signal)) === null)
    return null;
  await untilAborted(capture.awaitPickerClosed(), signal);
  const crop = await captureCanvasRegionWithoutChrome(
    bridge,
    captureRect,
    signal,
  );
  return crop === null ? null : new Uint8Array(crop);
}

/** How long a message waits for its picture to be taken and stored. */
const PICTURE_DEADLINE_MS = 1_000;

/** Begun at the press: ends every wait for the picture that is not over then. */
export function pictureDeadline(): AbortSignal {
  const deadline = new AbortController();
  window.setTimeout(() => deadline.abort(), PICTURE_DEADLINE_MS);
  return deadline.signal;
}

/**
 * The picture of a send's element, ready to be attached. Where the app can
 * photograph its window and the element shows well in it, that is the picture:
 * nothing is truer. Its page draws it otherwise, such as panned away, under a side
 * panel, zoomed far out, or on a phone. Where the page cannot, as with a video, a
 * photograph of what does show has to do. It is optional. `null` where no way
 * gives one, fails, or is done in time, and where another page took the place of
 * the element's meanwhile: the card goes without.
 */
export async function takeElementPicture(
  capture: CanvasAnnotationCapture,
  fileName: string,
  signal: AbortSignal,
): Promise<PreparedImage | null> {
  const ways = [
    () => photograph(capture, "well", signal),
    () => untilAborted(capture.draw(), signal),
    () => photograph(capture, "some", signal),
  ];
  for (const way of ways) {
    try {
      const bytes = await way();
      if (bytes === null) continue;
      const picture = await createComposerImagePreparationSession().prepare({
        bytes,
        fileName,
        declaredMimeType: "image/png",
        signal,
      });
      return capture.isOfShownPage() ? picture : null;
    } catch {
      // One that fails says nothing about the next, unless the time is over.
      if (signal.aborted) return null;
    }
  }
  return null;
}
