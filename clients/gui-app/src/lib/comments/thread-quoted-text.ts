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

/** What the card quotes: canvas-wide anchors carry a label, not page text. */
export function threadQuotedText(
  artifactType: CommentArtifactKind,
  thread: CommentThreadWire,
): string {
  if (artifactType !== "canvas") return thread.data.quotedText ?? "";
  if (thread.data.anchorKind === "artifact") return "Whole canvas";
  if (thread.data.anchorKind === "canvas-point")
    return thread.data.label ?? "Pinned on canvas";
  if (thread.data.quotedText) return thread.data.quotedText;
  return isUnplacedThread(artifactType, thread) ? "Whole canvas" : "";
}
