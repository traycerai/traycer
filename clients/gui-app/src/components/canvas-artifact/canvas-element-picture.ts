import type { ImageBytes } from "@/lib/attachments/image-bytes";
import { sniffImageMimeType } from "@/lib/attachments/image-mime-signature";
import { followInsertedIds } from "@/lib/comments/board-file-order";
import { sniffImageDimensions } from "@/lib/composer/composer-image-preparation-session";
import { base64ToBytes } from "@/lib/composer/image-base64";
import { decodeBitmap } from "@/lib/images/bitmap-codec";
import {
  CANVAS_PICTURE,
  type CanvasBox,
  type CanvasPick,
} from "@/lib/sandbox/canvas-bridge";
import { abortedAfter, untilAborted } from "@/lib/until-aborted";
import { frameLocator } from "./canvas-element-locator";
import type { CanvasSelectionFrame } from "./canvas-frame-registry";
import {
  canvasSelectionCaptureRect,
  canvasSelectionShowsWell,
} from "./canvas-selection-geometry";
import type { CanvasSelection } from "./canvas-selection-store";

/** Where in the window an element is, by the box that it had at the pick. */
export interface CanvasElementPicture {
  /** What to photograph, if any of it shows. */
  readonly captureRect: () => CanvasBox | null;
  /** Whether a photograph is as good a picture of it as its page could draw. */
  readonly showsWell: () => boolean;
  /** `null` where its page cannot draw it, or not in time. */
  readonly draw: () => Promise<ImageBytes | null>;
}

export const NO_ELEMENT_PICTURE: CanvasElementPicture = {
  captureRect: () => null,
  showsWell: () => false,
  draw: () => Promise.resolve(null),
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
 * Called at the press. A drawing is of the page that is shown then: one that
 * takes its place while it is drawn shows something else. In the same frame it
 * does so from the moment it is asked for, as it can be painted before it says
 * that it is there.
 */
export function canvasElementPicture(
  mounted: () => Pick<CanvasSelectionFrame, "frame" | "bridge" | "sha256">,
  selection: CanvasSelection,
): CanvasElementPicture {
  const { frame, bridge, sha256 } = mounted();
  const { element } = selection;
  // Without an id, only its place in the file it was picked in names it there.
  const inThisFile =
    element.tid !== null || sha256 === null
      ? selection
      : followInsertedIds(selection, sha256);
  const pick: CanvasPick = {
    node: element.node,
    tagName: element.tagName,
    inFile: inThisFile === null ? null : frameLocator(inThisFile.element),
  };
  const generation = bridge?.servedDocumentGeneration();
  const isOfShownPage = (): boolean =>
    mounted().frame === frame &&
    mounted().bridge === bridge &&
    bridge?.isBeingReplaced() === false &&
    bridge.servedDocumentGeneration() === generation;
  const drawn = async (): Promise<ImageBytes | null> => {
    if (frame === null || bridge === null) return null;
    const drawing = await bridge.drawElement(pick, {
      backdrop: backdropOf(frame),
      colorScheme:
        window.getComputedStyle(frame).colorScheme === "dark"
          ? "dark"
          : "light",
    });
    const picture = drawing === null ? null : await drawnPicture(drawing);
    return isOfShownPage() ? picture : null;
  };
  return {
    captureRect: () => {
      const shown = mounted().frame;
      return shown === null
        ? null
        : canvasSelectionCaptureRect(shown, element.box);
    },
    showsWell: () =>
      frame !== null && canvasSelectionShowsWell(frame, element.box),
    // Decoding it, too, has to be done in time.
    draw: () =>
      untilAborted(drawn(), abortedAfter(CANVAS_PICTURE.timeoutMs)).catch(
        () => null,
      ),
  };
}
