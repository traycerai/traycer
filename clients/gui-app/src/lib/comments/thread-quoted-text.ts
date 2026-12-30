import { isMarkdownArtifactKind } from "@/lib/artifacts/node-display";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import type { CommentArtifactKind } from "./artifact-comment-kind";

/**
 * Whether the thread was never put at a place, so it has none to lose. A reader
 * of a shared page comments without naming one, even about text they quote. A
 * Markdown artifact's threads are placed in its text, not in the thread.
 */
export function isUnplacedThread(
  artifactType: CommentArtifactKind,
  { data }: CommentThreadWire,
): boolean {
  if (data.anchorKind === "artifact") return true;
  return (
    data.anchorKind === undefined &&
    data.elementId === undefined &&
    !isMarkdownArtifactKind(artifactType)
  );
}

/** What the card quotes: a thread about no text says where it is instead. */
export function threadQuotedText(
  artifactType: CommentArtifactKind,
  thread: CommentThreadWire,
): string {
  const { anchorKind, label, quotedText } = thread.data;
  if (artifactType === "canvas") {
    if (anchorKind === "artifact") return "Whole canvas";
    if (anchorKind === "canvas-point") return label ?? "Pinned on canvas";
  }
  if (quotedText) return quotedText;
  if (!isUnplacedThread(artifactType, thread)) return "";
  if (artifactType === "html") return "Whole page";
  return artifactType === "canvas" ? "Whole canvas" : "";
}
