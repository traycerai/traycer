import {
  documentAssetKindOf,
  isImageAssetPath,
} from "@/lib/assets/image-extension-allowlist";

export type ArtifactFileViewer =
  | "image"
  | "pdf"
  | "docx"
  | "pptx"
  | "video"
  | "audio"
  | "text";

const PPTX_MEDIA_TYPE =
  "application/vnd.openxmlformats-officedocument.presentationml.presentation";

/** Uses the same image/document gates as workspace files, plus presentations and native media. */
export function artifactFileViewer(
  name: string,
  mediaType: string,
): ArtifactFileViewer | null {
  const document = documentAssetKindOf(name);
  if (document !== null) return document;
  if (mediaType === "application/pdf") return "pdf";
  if (
    mediaType ===
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  )
    return "docx";
  // Extension check precedes mediaType because artifact uploads fall back to
  // application/octet-stream when the host does not sniff OOXML presentations.
  if (/\.pptx$/i.test(name) || mediaType === PPTX_MEDIA_TYPE) return "pptx";
  if (
    isImageAssetPath(name) ||
    /\.(avif|bmp)$/i.test(name) ||
    mediaType.startsWith("image/")
  )
    return "image";
  if (mediaType.startsWith("video/") || /\.(mp4|webm|mov|m4v)$/i.test(name))
    return "video";
  if (mediaType.startsWith("audio/")) return "audio";
  if (
    mediaType.startsWith("text/") ||
    ["application/json", "application/javascript", "application/xml"].includes(
      mediaType,
    )
  )
    return "text";
  return null;
}
