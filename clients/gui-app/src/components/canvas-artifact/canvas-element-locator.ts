import type { ArtboardElementLocator } from "@traycer/protocol/host/epic/artboard-edit";
import type {
  CanvasElement,
  CanvasElementName,
} from "@/lib/sandbox/canvas-bridge";

type Identity = Pick<CanvasElement, "marker" | "tid" | "tagName">;
export function frameLocator(element: Identity): CanvasElementName | null {
  if (element.tid !== null) return { tid: element.tid };
  return element.marker === null ? null : { marker: element.marker };
}
export function sourceLocator(
  element: Identity,
): ArtboardElementLocator | null {
  if (element.marker !== null)
    return {
      kind: "position",
      startTagOffset: element.marker,
      tagName: element.tagName,
    };
  return element.tid === null ? null : { kind: "tid", tid: element.tid };
}
