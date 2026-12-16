/**
 * What a reader of one pinned artifact draws, read off its pin's answer: the
 * row's title, kind, status and file name, and the viewer a file opens in.
 *
 * A reader that is not live (`pending`, `deleted`, `unknownId`) gets `null`
 * from {@link liveIndexArtifact} and draws its own waiting, deleted or plain
 * state; nothing here reads an absent row as gone.
 */
import type {
  EpicIndexArtifact,
  EpicIndexContent,
} from "@traycer/protocol/host/epic/index-subscribe";
import {
  artifactFileViewer,
  artifactFileViewerFromName,
  type ArtifactFileViewer,
} from "@/lib/files/artifact-file-viewer";
import { artifactFileName } from "@/lib/artifacts/artifact-object-paths";
import type { IndexPin } from "./artifact-index-store";
import { artifactPinView, type ArtifactPinView } from "./use-artifact-pin";

/** The live row's artifact, `null` for any other answer or none. */
export function liveIndexArtifact(
  view: ArtifactPinView | null,
): EpicIndexArtifact | null {
  return view?.state === "live" ? view.row.artifact : null;
}

/**
 * The artifact to draw: the live row, or while the pin waits, the live row
 * this device last heard for it. For a title or a glyph only, never for a
 * decision: a waiting pin's previous answer is not an answer.
 */
export function drawableIndexArtifact(
  view: ArtifactPinView | null,
): EpicIndexArtifact | null {
  if (view === null) return null;
  if (view.state === "live") return view.row.artifact;
  if (view.state === "pending" && view.previous?.state === "live") {
    return view.previous.row.artifact;
  }
  return null;
}

/** A ticket's or story's status code; `null` for every other kind. */
export function indexArtifactStatus(
  artifact: EpicIndexArtifact,
): number | null {
  return artifact.kind === "ticket" || artifact.kind === "story"
    ? artifact.status
    : null;
}

/** The file's leaf name, as {@link artifactFileName} reads a projection. */
export function indexArtifactFileName(
  artifact: Pick<EpicIndexArtifact, "relativePath" | "folderName">,
): string {
  return artifactFileName({
    relativePath: artifact.relativePath ?? undefined,
    folderName: artifact.folderName,
  });
}

/**
 * The viewer a file artifact opens in. With content references in hand (a
 * content-grade pin, `confirmed` or `local`) it reads the object's media
 * type, as the tile does; with the row alone, or content `unavailable`, it
 * reads the name, and never asks for content to draw a glyph. `null` for
 * every other kind.
 */
export function indexArtifactFileViewer(
  artifact: EpicIndexArtifact,
  content: EpicIndexContent | null,
): ArtifactFileViewer | null {
  if (artifact.kind !== "file") return null;
  const name = indexArtifactFileName(artifact);
  if (
    content !== null &&
    content.coverage !== "unavailable" &&
    content.refs.refs === "object"
  ) {
    return artifactFileViewer(name, content.refs.object.mediaType);
  }
  return artifactFileViewerFromName(name);
}

/**
 * A pinned file's viewer, from whatever the pin holds: its object's media
 * type while any holder keeps it at the content grade (an open tile), so a
 * glyph is never worse than the tile's, else its name. `null` for another
 * kind, or before the pin has a row to draw.
 */
export function pinnedFileViewer(
  pin: IndexPin | null,
): ArtifactFileViewer | null {
  const withContent = artifactPinView(pin, "content");
  if (withContent.state === "live") {
    return indexArtifactFileViewer(
      withContent.row.artifact,
      withContent.content,
    );
  }
  const artifact = drawableIndexArtifact(artifactPinView(pin, "row"));
  return artifact === null ? null : indexArtifactFileViewer(artifact, null);
}
