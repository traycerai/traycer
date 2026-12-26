import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import { isEpicArtifactKind } from "@/lib/artifacts/node-display";
import {
  isCommentArtifactKind,
  supportsArtifactComments,
} from "@/lib/comments/artifact-comment-kind";
import { useEpicArtifact } from "@/lib/epic-selectors";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import {
  artifactPinView,
  useHeldIndexPin,
} from "@/stores/epics/artifact-index/use-artifact-pin";
import {
  drawableIndexArtifact,
  pinnedFileViewer,
} from "@/stores/epics/artifact-index/pinned-artifact";

/** The artifact a comments surface lists threads for. */
export interface ArtifactCommentTarget {
  readonly kind: EpicArtifactKind;
  readonly title: string;
  /** Markdown, a page, a canvas, or a file that opens as a presentation or a PDF. */
  readonly commentable: boolean;
}

/**
 * The open task's artifact `artifactId`, as a comments surface needs it, or
 * `null` for a chat, another tile, or an artifact not known here. `nodeType`
 * is the tile ref's type: only an artifact's id is pinned, never a chat's. Read from the artifact's pin where the task is read through
 * the index lane, else from the task's projection.
 */
export function useArtifactCommentTarget(
  artifactId: string | null,
  nodeType: string | null,
): ArtifactCommentTarget | null {
  const indexSession = useArtifactIndexSession();
  const pin = useHeldIndexPin(
    indexSession,
    isEpicArtifactKind(nodeType) ? artifactId : null,
    "row",
  );
  const projected = useEpicArtifact(indexSession === null ? artifactId : null);
  if (indexSession === null) {
    if (projected === null || !("kind" in projected)) return null;
    return {
      kind: projected.kind,
      title: projected.title,
      commentable: supportsArtifactComments(projected),
    };
  }
  const pinned = drawableIndexArtifact(artifactPinView(pin, "row"));
  if (pinned === null) return null;
  const viewer = pinned.kind === "file" ? pinnedFileViewer(pin) : null;
  return {
    kind: pinned.kind,
    title: pinned.title,
    commentable:
      pinned.kind === "file"
        ? viewer === "pptx" || viewer === "pdf"
        : isCommentArtifactKind(pinned.kind),
  };
}
