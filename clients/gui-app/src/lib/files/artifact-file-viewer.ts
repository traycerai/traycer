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

const AUDIO_EXTENSION = /\.(mp3|wav|m4a|aac|ogg|oga|opus|flac)$/i;
const TEXT_EXTENSION =
  /\.(txt|md|markdown|csv|tsv|log|json|jsonl|js|mjs|cjs|ts|tsx|jsx|xml|ya?ml|toml|ini|css|html?|py|rb|go|rs|java|kt|swift|c|h|cpp|hpp|cs|sh|sql)$/i;

/**
 * The viewer a file artifact opens in, from its name alone: for a reader
 * that holds the artifact's row but not its object (a tab, a chip, a card, a
 * tree row), which must not ask for content just to draw a glyph. Audio and
 * text are read from the extension in place of the media type; a file whose
 * kind only its bytes would tell gets no viewer, the plain file glyph. A
 * reader that holds the object reads {@link artifactFileViewer} instead.
 */
export function artifactFileViewerFromName(
  name: string,
): ArtifactFileViewer | null {
  if (AUDIO_EXTENSION.test(name)) return "audio";
  if (TEXT_EXTENSION.test(name)) {
    return artifactFileViewer(name, "text/plain");
  }
  return artifactFileViewer(name, "");
}
