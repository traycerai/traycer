import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import type { CanvasAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import type { EpicReadArtifactObjectResponse } from "@traycer/protocol/host/epic/artifact-objects";
import type { CanvasBox, CanvasElement } from "@/lib/sandbox/canvas-bridge";
import type { ImageBytes } from "@/lib/attachments/image-bytes";
import { base64ToBytes } from "@/lib/composer/image-base64";
import {
  captureDraftOwnerLifetime,
  draftOwnerLifetimeCurrent,
} from "@/lib/persist/draft-owner";
import { insertedText } from "@/lib/comments/board-file-order";
import type { CanvasAnnotationScope } from "./canvas-annotation-action";
import {
  attachCanvasAnnotation,
  canvasAnnotationElement,
  canvasWindowCaptureBridge,
  captureCanvasRegionWithoutChrome,
} from "./canvas-annotation-attach";
import type { CanvasSelectionFrame } from "./canvas-frame-registry";
import { canvasSelectionCaptureRect } from "./canvas-selection-geometry";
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

/** The two ways to the picture of an element. Either gives none by `null`. */
export interface CanvasElementPicture {
  /** Its page draws it, wherever the page is on the screen. */
  readonly draw: () => Promise<ImageBytes | null>;
  /** Where in the window it can be photographed now. */
  readonly captureRect: () => CanvasBox | null;
}

export const NO_ELEMENT_PICTURE: CanvasElementPicture = {
  draw: () => Promise.resolve(null),
  captureRect: () => null,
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

/** `mounted` is asked anew each time: the board can move, load again or go. */
export function canvasElementPicture(
  mounted: () => Pick<CanvasSelectionFrame, "frame" | "bridge">,
  element: CanvasElement,
): CanvasElementPicture {
  return {
    draw: async () => {
      const { frame, bridge } = mounted();
      if (frame === null || bridge === null) return null;
      const drawing = await bridge.drawElement(element, {
        backdrop: backdropOf(frame),
        colorScheme:
          window.getComputedStyle(frame).colorScheme === "dark"
            ? "dark"
            : "light",
      });
      return drawing?.startsWith(PNG_DATA_URL) === true
        ? base64ToBytes(drawing.slice(PNG_DATA_URL.length))
        : null;
    },
    captureRect: () => {
      const { frame } = mounted();
      return frame === null
        ? null
        : canvasSelectionCaptureRect(frame, element.box);
    },
  };
}

export interface CanvasAnnotationCapture extends CanvasElementPicture {
  /** Resolves once the caller's picker has left the screen. */
  readonly awaitPickerClosed: () => Promise<void>;
}

/**
 * The element cut from the app window as composited, or `null` where there is
 * nothing to photograph (none of it in view, or no window bridge). The picture
 * is taken only once the caller's picker has left the screen and with the
 * selection chrome hidden, so neither ends up in the card.
 */
async function photograph(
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

/**
 * The picture of a send's element: drawn by its page, which shows all of it
 * wherever it is, and photographed where a drawing cannot show what the person
 * sees, such as a video. `null` where neither can: the card goes without.
 */
export async function captureCanvasAnnotationCrop(
  capture: CanvasAnnotationCapture,
): Promise<ImageBytes | null> {
  return (await capture.draw()) ?? (await photograph(capture));
}

/**
 * Pictures the selected element and attaches the record to a chat's composer
 * draft. The picture is taken here, on the explicit send, before anything else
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
  const crop = await captureCanvasAnnotationCrop(input);
  if (!draftOwnerLifetimeCurrent(lifetime)) return null;
  return attachCanvasAnnotation({
    address: input.address,
    record: input.record,
    crop,
    lifetime,
  });
}
