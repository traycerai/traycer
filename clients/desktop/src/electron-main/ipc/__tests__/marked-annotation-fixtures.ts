import { createHash } from "node:crypto";
import type { CanvasAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import { pngBytesOfSize } from "@/lib/composer/__tests__/image-fixtures";
import { accountId, pending } from "./marked-driver-fixtures";

export const cropBytes = pngBytesOfSize(17);
export const cropHash = createHash("sha256").update(cropBytes).digest("hex");

export const firstCrop = {
  type: "imageAttachment",
  attrs: {
    id: "fb766698-4990-4b52-bb47-ec04d6eac12e",
    fileName: "first.png",
    hash: cropHash,
    size: cropBytes.byteLength,
    mimeType: "image/png",
    b64content: Buffer.from(cropBytes).toString("base64"),
  },
};

export const lastCrop = {
  ...firstCrop,
  attrs: {
    ...firstCrop.attrs,
    id: "326b3748-274b-46a4-85a5-973ce270cf32",
    fileName: "last.png",
  },
};

const card = {
  kind: "browser-annotation",
  annotationId: "first",
  source: {
    kind: "canvas",
    artifactId: "board",
    boardPath: "board.html",
    canvasPage: null,
    artifactTitle: "Board",
  },
  capturedAt: 1,
  comment: "Move this",
  counts: { elements: 0, regions: 1, strokes: 0 },
  elements: [],
  imageHash: cropHash,
  imageFileName: "first.png",
  droppedElementCount: 0,
} satisfies CanvasAnnotationRecord;

export const cards = [
  card,
  { ...card, annotationId: "text", imageHash: null, imageFileName: null },
  { ...card, annotationId: "last", imageFileName: "last.png" },
];

export const annotated = {
  ...pending,
  sourceMirrorHostId: null,
  request: {
    kind: "chat",
    parentId: null,
    placement: null,
    browserAnnotations: cards,
  },
};

export const whole = {
  content: annotated.content,
  wholeDraftOwnerId: accountId,
  wholeDraftAnnotations: cards,
};
