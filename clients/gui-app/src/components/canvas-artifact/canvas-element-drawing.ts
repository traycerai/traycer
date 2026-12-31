import type { ImageBytes } from "@/lib/attachments/image-bytes";
import { sniffImageMimeType } from "@/lib/attachments/image-mime-signature";
import { followInsertedIds } from "@/lib/comments/board-file-order";
import { sniffImageDimensions } from "@/lib/composer/composer-image-preparation-session";
import { base64ToBytes } from "@/lib/composer/image-base64";
import { decodeBitmap } from "@/lib/images/bitmap-codec";
import { CANVAS_PICTURE } from "@/lib/sandbox/canvas-bridge";
import { frameLocator } from "./canvas-element-locator";
import type { CanvasFrameRegistry } from "./canvas-frame-registry";
import { isPictureMarked } from "./canvas-marks";
import type { CanvasSelection } from "./canvas-selection-store";

/** What a send tries before a photograph. */
export interface CanvasElementDrawing {
  /** Whether a photograph is as good a picture of the element as a drawing. */
  readonly showsWell: () => boolean;
  /** `null` where its page cannot draw it, or not in time. */
  readonly draw: () => Promise<ImageBytes | null>;
}

/** For what is no element of a page. */
export const NO_DRAWING: CanvasElementDrawing = {
  showsWell: () => true,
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
 * Has its page draw the element. The drawing is of the page that is shown at the
 * call: one that takes its place meanwhile shows something else. In the same
 * frame it does so from the moment it is asked for, as it can be painted before
 * it says that it is there.
 */
async function drawingBy(
  registry: CanvasFrameRegistry,
  selection: CanvasSelection,
): Promise<ImageBytes | null> {
  const { boardPath, element } = selection;
  const { frame, bridge, sha256 } = registry.get(boardPath);
  if (frame === null || bridge === null) return null;
  // Without an id, only its place in the file it was picked in names it there.
  const inThisFile =
    element.tid !== null || sha256 === null
      ? selection
      : followInsertedIds(selection, sha256);
  const generation = bridge.servedDocumentGeneration();
  const drawing = await bridge.drawElement(
    {
      node: element.node,
      tagName: element.tagName,
      inFile: inThisFile === null ? null : frameLocator(inThisFile.element),
    },
    {
      backdrop: backdropOf(frame),
      colorScheme:
        window.getComputedStyle(frame).colorScheme === "dark"
          ? "dark"
          : "light",
    },
  );
  if (drawing === null) return null;
  const picture = await drawnPicture(drawing.picture);
  const now = registry.get(boardPath);
  const isOfShownPage =
    now.frame === frame &&
    now.bridge === bridge &&
    !bridge.isBeingReplaced() &&
    bridge.servedDocumentGeneration() === generation;
  // Last, as a mark can come onto the element while its picture is decoded.
  return isOfShownPage && !isPictureMarked(registry, boardPath, drawing.box)
    ? picture
    : null;
}

/**
 * The picture of an element by its page, within the time that a send has for it.
 * `null` also where a reader's mark would be missing from it.
 */
export function drawPickedElement(
  registry: CanvasFrameRegistry,
  selection: CanvasSelection,
): Promise<ImageBytes | null> {
  const tooLate = new Promise<null>((resolve) => {
    window.setTimeout(() => resolve(null), CANVAS_PICTURE.timeoutMs);
  });
  return Promise.race([
    drawingBy(registry, selection).catch(() => null),
    tooLate,
  ]);
}
