import { artifactFileName } from "@/lib/artifacts/artifact-object-paths";
import { artifactFileViewer } from "@/lib/files/artifact-file-viewer";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import type { MarkdownArtifactKind } from "@traycer/protocol/common/registry";
import type { EpicNodeKind } from "@/lib/artifacts/node-display";

export type CommentArtifactKind =
  | MarkdownArtifactKind
  | "html"
  | "canvas"
  | "file";

export function isCommentArtifactKind(
  type: unknown,
): type is Exclude<CommentArtifactKind, "file"> {
  return (
    type === "spec" ||
    type === "ticket" ||
    type === "story" ||
    type === "review" ||
    type === "html" ||
    type === "canvas"
  );
}

export function commentArtifactKindFor(
  type: EpicNodeKind,
): CommentArtifactKind | null {
  return isCommentArtifactKind(type) ? type : null;
}

export function supportsArtifactComments(
  artifact: ArtifactProjection,
): boolean {
  if (artifact.kind !== "file") return isCommentArtifactKind(artifact.kind);
  if (artifact.object === undefined) return false;
  const viewer = artifactFileViewer(
    artifactFileName(artifact),
    artifact.object.mediaType,
  );
  return viewer === "pptx" || viewer === "pdf";
}
