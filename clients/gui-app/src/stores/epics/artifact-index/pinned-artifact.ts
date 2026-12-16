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
import type { IndexPin, IndexPinContentWithRefs } from "./artifact-index-store";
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
 * A pinned file's viewer, from whatever the pin holds: an object's media type
 * while it has one to draw (an open tile's content answer, or the last such
 * answer it retains), so a glyph is never worse than the tile's, else its
 * name. `null` for another kind, or before the pin has a row to draw.
 */
export function pinnedFileViewer(
  pin: IndexPin | null,
): ArtifactFileViewer | null {
  const artifact = drawableIndexArtifact(artifactPinView(pin, "row"));
  if (artifact === null) return null;
  return indexArtifactFileViewer(
    artifact,
    drawableIndexContent(artifactPinView(pin, "content")),
  );
}

/**
 * Content references a glyph may draw, as the content-grade view allows: the
 * answer's own, or while it waits the last answer's, else what the pin
 * retains. Reads only what holders already asked for; asks for nothing.
 */
function drawableIndexContent(
  view: ArtifactPinView,
): IndexPinContentWithRefs | null {
  if (view.state === "live") {
    return withRefs(view.content) ?? view.retained?.content ?? null;
  }
  if (view.state !== "pending") return null;
  const previous =
    view.previous?.state === "live" ? withRefs(view.previous.content) : null;
  return previous ?? view.retained?.content ?? null;
}

function withRefs(
  content: EpicIndexContent | null,
): IndexPinContentWithRefs | null {
  return content === null || content.coverage === "unavailable"
    ? null
    : content;
}
