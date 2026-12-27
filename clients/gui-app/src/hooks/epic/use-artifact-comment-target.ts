import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import {
  isEpicArtifactKind,
  isMarkdownArtifactKind,
} from "@/lib/artifacts/node-display";
import {
  isCommentArtifactKind,
  supportsArtifactComments,
} from "@/lib/comments/artifact-comment-kind";
import { useEpicArtifact } from "@/lib/epic-selectors";
import { artifactFileName } from "@/lib/artifacts/artifact-object-paths";
import { artifactFileViewerFromName } from "@/lib/files/artifact-file-viewer";
import { useArtifactIndexDisplaySession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import {
  artifactPinView,
  useHeldIndexPin,
} from "@/stores/epics/artifact-index/use-artifact-pin";
import {
  drawableIndexArtifact,
  indexArtifactFileName,
  pinnedFileViewer,
} from "@/stores/epics/artifact-index/pinned-artifact";

/** The artifact a comments surface lists threads for. */
export interface ArtifactCommentTarget {
  readonly kind: EpicArtifactKind;
  readonly title: string;
  /** Markdown, a page, a canvas, or a file that opens as a presentation or a PDF. */
  readonly commentable: boolean;
  /**
   * Whether readers of its shared page can comment on it: Markdown, or a
   * presentation or a PDF. The server goes by a file's name alone, so one known
   * only by its media type takes none.
   */
  readonly takesReaderComments: boolean;
}

function takesReaderComments(
  kind: EpicArtifactKind,
  fileName: string,
): boolean {
  if (kind !== "file") return isMarkdownArtifactKind(kind);
  const viewer = artifactFileViewerFromName(fileName);
  return viewer === "pptx" || viewer === "pdf";
}

/**
 * The open task's artifact `artifactId`, as a comments surface needs it, or
 * `null` for a chat, another tile, or an artifact not known here. `nodeType`
 * is the tile ref's type: only an artifact's id is pinned, never a chat's.
 * Read from the artifact's pin where the task is read through the index lane,
 * else from the task's projection. For drawing the surface: while the index is
 * withheld it is the artifact as last answered, and permits nothing.
 */
export function useArtifactCommentTarget(
  artifactId: string | null,
  nodeType: string | null,
): ArtifactCommentTarget | null {
  const indexSession = useArtifactIndexDisplaySession();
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
      takesReaderComments: takesReaderComments(
        projected.kind,
        artifactFileName(projected),
      ),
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
    takesReaderComments: takesReaderComments(
      pinned.kind,
      indexArtifactFileName(pinned),
    ),
  };
}
