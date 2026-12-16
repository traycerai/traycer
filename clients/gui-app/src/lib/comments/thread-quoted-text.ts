import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import type { CommentArtifactKind } from "./artifact-comment-kind";

/** What the card quotes: canvas-wide anchors carry a label, not page text. */
export function threadQuotedText(
  artifactType: CommentArtifactKind,
  thread: CommentThreadWire,
): string {
  if (artifactType !== "canvas") return thread.data.quotedText ?? "";
  if (thread.data.anchorKind === "artifact") return "Whole canvas";
  if (thread.data.anchorKind === "canvas-point")
    return thread.data.label ?? "Pinned on canvas";
  return thread.data.quotedText ?? "";
}
