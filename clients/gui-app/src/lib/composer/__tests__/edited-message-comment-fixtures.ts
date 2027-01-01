import type { JsonContent } from "@traycer/protocol/common/registry";
import { canvasAnnotationRecordSchema } from "@traycer/protocol/persistence/epic/schemas";
import type { BrowserAnnotationRecord } from "@/lib/browser-view/annotation/browser-annotation-record";

/** A canvas comment; `imageHash` is its picture's, or `null` where it has none. */
export function commentRecord(
  annotationId: string,
  imageHash: string | null,
): BrowserAnnotationRecord {
  return canvasAnnotationRecordSchema.parse({
    kind: "browser-annotation",
    annotationId,
    source: {
      kind: "canvas",
      artifactId: "artifact-1",
      boardPath: "boards/home.html",
      canvasPage: null,
      artifactTitle: "Study",
    },
    capturedAt: 1,
    comment: `note ${annotationId}`,
    counts: { elements: 1, regions: 0, strokes: 0 },
    elements: [],
    imageFileName:
      imageHash === null ? null : `canvas-selection-${annotationId}.png`,
    imageHash,
  });
}

/** A comment's picture as a send writes it, under the name its record has. */
export function pictureOf(record: BrowserAnnotationRecord): JsonContent {
  return {
    type: "imageAttachment",
    attrs: {
      id: `picture-${record.annotationId}`,
      hash: record.imageHash,
      fileName: record.imageFileName,
      size: 5,
      mimeType: "image/png",
    },
  };
}

/** An image the person attached themselves. */
export function imageNode(id: string, hash: string): JsonContent {
  return {
    type: "imageAttachment",
    attrs: {
      id,
      hash,
      fileName: `${id}.png`,
      size: 5,
      mimeType: "image/png",
    },
  };
}

export function paragraphOf(text: string): JsonContent {
  return { type: "paragraph", content: [{ type: "text", text }] };
}

export function docWith(...content: JsonContent[]): JsonContent {
  return { type: "doc", content };
}
