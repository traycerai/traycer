import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import type { BrowserAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import { fileAttachmentAttrsOf } from "@/lib/composer/file-attachments";
import {
  BUILD_LOG_FILE_NAME,
  type SandboxSetupFixFile,
} from "@/lib/sandboxes/sandbox-setup-fix-file-schema";

export interface PendingLandingImage {
  readonly hash: string;
  /** Cards name bytes only. Their MIME type is learned from the durable bytes. */
  readonly mimeType: string | null;
  readonly size: number | null;
}

export interface PendingLandingCrop {
  readonly hash: string;
  readonly fileName: string;
}

/** The request parser checks each pair. Keep one atom per pictured card. */
export function pendingLandingCrops(
  cards: readonly BrowserAnnotationRecord[] | undefined,
): readonly PendingLandingCrop[] {
  return (cards ?? []).flatMap(({ imageHash, imageFileName }) =>
    imageHash === null || imageFileName === null
      ? []
      : [{ hash: imageHash, fileName: imageFileName }],
  );
}

/** Both removal and return must prove the editor images and the separate crops. */
export function pendingLandingMessageImages(
  source: unknown,
  saved: unknown,
  cards: readonly BrowserAnnotationRecord[] | undefined,
): readonly PendingLandingImage[] | null {
  const images = pendingLandingContentMatch(source, saved);
  if (images === null || cards === undefined) return images;
  const crops = pendingLandingCrops(cards);
  return [
    ...images,
    ...crops.map(({ hash }) => ({ hash, mimeType: null, size: null })),
  ];
}

function imageSizeClaim(value: unknown): number | null | undefined {
  if (value === null || value === undefined) return null;
  const size =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d+$/.test(value)
        ? Number(value)
        : NaN;
  return Number.isSafeInteger(size) && size >= 0 ? size : undefined;
}

/** Compare the saved import to the pending document and collect its image claims. */
export function pendingLandingContentMatch(
  source: unknown,
  saved: unknown,
): readonly PendingLandingImage[] | null {
  if (
    !isFieldRecord(source) ||
    !isFieldRecord(saved) ||
    source.type !== "doc" ||
    saved.type !== "doc"
  )
    return null;
  const images: PendingLandingImage[] = [];
  const matchesNode = (left: unknown, right: unknown): boolean => {
    if (
      !isFieldRecord(left) ||
      !isFieldRecord(right) ||
      typeof left.type !== "string" ||
      left.type !== right.type
    )
      return false;
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    if (
      leftKeys.length !== rightKeys.length ||
      leftKeys.some((key) => !Object.hasOwn(right, key))
    )
      return false;
    const image = left.type === "imageAttachment";
    if (
      left.type === "fileAttachment" &&
      (!isFieldRecord(left.attrs) ||
        fileAttachmentAttrsOf(left.attrs) === null ||
        (left.attrs.uploadState !== undefined &&
          left.attrs.uploadState !== null) ||
        Object.hasOwn(left, "content"))
    )
      return false;
    if (image) {
      if (
        !isFieldRecord(left.attrs) ||
        !isFieldRecord(right.attrs) ||
        typeof left.attrs.id !== "string" ||
        left.attrs.id.length === 0 ||
        typeof right.attrs.id !== "string" ||
        right.attrs.id.length === 0 ||
        typeof left.attrs.hash !== "string" ||
        !/^[a-f0-9]{64}$/.test(left.attrs.hash) ||
        right.attrs.hash !== left.attrs.hash ||
        (left.attrs.b64content !== undefined &&
          left.attrs.b64content !== null) ||
        (right.attrs.b64content !== undefined &&
          right.attrs.b64content !== null) ||
        (left.attrs.fileName != null &&
          typeof left.attrs.fileName !== "string") ||
        (left.attrs.mimeType != null &&
          typeof left.attrs.mimeType !== "string") ||
        imageSizeClaim(left.attrs.size) === undefined ||
        Object.hasOwn(left, "content") ||
        Object.hasOwn(right, "content")
      )
        return false;
      const leftAttrs = { ...left.attrs, id: null };
      const rightAttrs = { ...right.attrs, id: null };
      if (!jsonValuesEqual(leftAttrs, rightAttrs)) return false;
      images.push({
        hash: left.attrs.hash,
        mimeType:
          typeof left.attrs.mimeType === "string" &&
          left.attrs.mimeType.length > 0
            ? left.attrs.mimeType
            : "image/png",
        size: imageSizeClaim(left.attrs.size) ?? null,
      });
    }
    for (const key of leftKeys) {
      if (image && key === "attrs") continue;
      if (key === "content") {
        if (!Array.isArray(left.content) || !Array.isArray(right.content))
          return false;
        const leftChildren = left.content;
        const rightChildren = right.content;
        if (
          leftChildren.length !== rightChildren.length ||
          !leftChildren.every((child, index) =>
            matchesNode(child, rightChildren[index]),
          )
        )
          return false;
      } else if (!jsonValuesEqual(left[key], right[key])) return false;
    }
    return true;
  };
  return matchesNode(source, saved) ? images : null;
}

/** A removed setup log has no upload obligation; a present one must be exact. */
export function pendingLandingSetupFileLinked(
  content: unknown,
  fix: SandboxSetupFixFile | undefined,
): boolean {
  if (fix === undefined) return true;
  let matches = 0;
  let valid = true;
  const visit = (node: unknown): void => {
    if (!isFieldRecord(node)) {
      valid = false;
      return;
    }
    if (
      node.type === "fileAttachment" &&
      isFieldRecord(node.attrs) &&
      node.attrs.id === fix.nodeId
    ) {
      matches += 1;
      const attrs = fileAttachmentAttrsOf(node.attrs);
      if (
        attrs === null ||
        attrs.fileName !== BUILD_LOG_FILE_NAME ||
        (node.attrs.uploadState !== undefined &&
          node.attrs.uploadState !== null)
      )
        valid = false;
    }
    if (node.content === undefined) return;
    if (!Array.isArray(node.content)) {
      valid = false;
      return;
    }
    node.content.forEach(visit);
  };
  visit(content);
  return valid && matches <= 1;
}
