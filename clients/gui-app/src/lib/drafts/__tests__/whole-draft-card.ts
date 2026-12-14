import { v4 as uuidv4 } from "uuid";
import { canvasAnnotationRecordSchema } from "@traycer/protocol/persistence/epic/messages";

export function wholeDraftCard(hash: string | null) {
  return canvasAnnotationRecordSchema.parse({
    kind: "browser-annotation",
    annotationId: uuidv4(),
    source: {
      kind: "canvas",
      artifactId: uuidv4(),
      boardPath: "board.html",
      canvasPage: null,
      artifactTitle: "Board",
    },
    capturedAt: 1,
    comment: "Move this label",
    counts: { elements: 0, regions: 1, strokes: 0 },
    elements: [],
    imageHash: hash,
    imageFileName: hash === null ? null : "region.png",
  });
}
